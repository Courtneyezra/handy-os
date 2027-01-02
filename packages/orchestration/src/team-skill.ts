/**
 * The team skill's readers (HAO-1113 piece 6): each working handyman's paperwork facts and quality
 * facts, and what the skill last did for him. Nothing is stored a second time: a status and a score
 * are the last `team.*` event, and the facts are read from the profile, the gas card, the tax and CIS
 * records, the completions and the complaints passed to him. Judged by `nextPaperworkStep` and
 * `nextQualityStep` (@handy-os/contracts); the clock and the sending are the worker's `team.ts`.
 */
import {
  EVENT_REGISTRY,
  ROLES,
  roleGrants,
  systemActor,
  partyActor,
  TEAM_TIMING,
  type PaperworkFacts,
  type PaperworkHistory,
  type PaperworkItem,
  type PaperworkState,
  type QualityBand,
  type QualityFacts,
  type QualityHistory,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { currentGasCards } from '@handy-os/scheduling';
import { and, asc, desc, eq, gt, gte, inArray, isNull, sql } from 'drizzle-orm';

const {
  cisVerifications,
  contractorProfiles,
  contractorTaxProfiles,
  events,
  jobCompletions,
  parties,
  roleAssignments,
} = schema;

export const TEAM_ACTOR = systemActor('team');

const DAY_MS = 24 * 60 * 60_000;

/** The handymen the skill keeps a file for: a working role, a profile, not erased. */
export async function teamMembers(scope: BusinessScope): Promise<{ partyId: string }[]> {
  const rows = await scope.tx
    .select({ partyId: contractorProfiles.partyId })
    .from(contractorProfiles)
    .innerJoin(
      parties,
      and(eq(parties.businessId, contractorProfiles.businessId), eq(parties.id, contractorProfiles.partyId)),
    )
    .innerJoin(
      roleAssignments,
      and(
        eq(roleAssignments.businessId, contractorProfiles.businessId),
        eq(roleAssignments.partyId, contractorProfiles.partyId),
        inArray(
          roleAssignments.role,
          ROLES.filter((role) => roleGrants(role, 'offers.respond')),
        ),
        isNull(roleAssignments.revokedAt),
      ),
    )
    .where(and(eq(contractorProfiles.businessId, scope.businessId), isNull(parties.erasedAt)))
    .orderBy(asc(contractorProfiles.partyId));
  return [...new Map(rows.map((row) => [row.partyId, row])).values()];
}

export async function readPaperworkFacts(scope: BusinessScope, partyId: string): Promise<PaperworkFacts> {
  const [profile] = await scope.tx
    .select({ insuredUntil: contractorProfiles.insuredUntil })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  const card = (await currentGasCards(scope)).get(partyId);
  const [tax] = await scope.tx
    .select({ id: contractorTaxProfiles.partyId })
    .from(contractorTaxProfiles)
    .where(
      and(eq(contractorTaxProfiles.businessId, scope.businessId), eq(contractorTaxProfiles.partyId, partyId)),
    )
    .limit(1);
  const [cis] = await scope.tx
    .select({ id: cisVerifications.id })
    .from(cisVerifications)
    .where(and(eq(cisVerifications.businessId, scope.businessId), eq(cisVerifications.partyId, partyId)))
    .limit(1);
  return {
    insuredUntil: profile?.insuredUntil ?? null,
    gasCard: card
      ? { registrationEndsOn: card.registrationEndsOn, checked: card.status === 'checked' }
      : null,
    taxProfile: !!tax,
    cis: !!cis,
  };
}

/** The last `team.*` event of each type for one handyman, newest first by type. */
async function lastTeamEvents(scope: BusinessScope, partyId: string) {
  const rows = await scope.tx
    .select({ type: events.type, at: events.occurredAt, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, partyId),
        eq(events.actor, TEAM_ACTOR),
      ),
    )
    .orderBy(desc(events.seq));
  const last = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (!last.has(row.type)) last.set(row.type, row);
  return last;
}

export async function readPaperworkHistory(scope: BusinessScope, partyId: string): Promise<PaperworkHistory> {
  const last = await lastTeamEvents(scope, partyId);
  const kept = last.get('team.paperwork_status');
  const asked = last.get('team.paperwork_asked');
  return {
    keptStatus: kept ? (kept.payload as { status: PaperworkState }).status : null,
    askedAt: asked?.at ?? null,
    askedFor: asked ? (asked.payload as { items: PaperworkItem[] }).items : [],
  };
}

export async function readQualityFacts(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<QualityFacts> {
  const since = new Date(now.getTime() - TEAM_TIMING.scoreWindowDays * DAY_MS);
  const completions = await scope.tx
    .select({
      verdict: jobCompletions.verdict,
      signedAt: jobCompletions.customerSignedAt,
      validationStatus: jobCompletions.validationStatus,
    })
    .from(jobCompletions)
    .where(
      and(
        eq(jobCompletions.businessId, scope.businessId),
        eq(jobCompletions.completedBy, partyActor(partyId)),
        gte(jobCompletions.completedAt, since),
      ),
    );
  const [complaints] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.complaint_passed'),
        sql`${events.payload}->>'contractorPartyId' = ${partyId}`,
        gte(events.occurredAt, since),
      ),
    );
  return {
    jobs: completions.length,
    // Only the customer's own sign-off is feedback: a verdict the handyman reported is his own word.
    happy: completions.filter((one) => one.signedAt && one.verdict === 'happy').length,
    notHappy: completions.filter((one) => one.signedAt && one.verdict === 'not_happy').length,
    complaints: complaints?.n ?? 0,
    failedChecks: completions.filter((one) => one.validationStatus === 'failed').length,
  };
}

export async function readQualityHistory(scope: BusinessScope, partyId: string): Promise<QualityHistory> {
  const last = await lastTeamEvents(scope, partyId);
  const scored = last.get('team.quality_scored');
  const feedback = last.get('team.feedback_given');
  const after = feedback?.at ?? new Date(0);
  const [signed] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(jobCompletions)
    .where(
      and(
        eq(jobCompletions.businessId, scope.businessId),
        eq(jobCompletions.completedBy, partyActor(partyId)),
        gt(jobCompletions.customerSignedAt, after),
      ),
    );
  const [complaints] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.complaint_passed'),
        sql`${events.payload}->>'contractorPartyId' = ${partyId}`,
        gt(events.occurredAt, after),
      ),
    );
  return {
    scoredAt: scored?.at ?? null,
    scoredWith: scored ? (scored.payload as { score: number }).score : null,
    feedbackAt: feedback?.at ?? null,
    newSinceFeedback: (signed?.n ?? 0) + (complaints?.n ?? 0),
  };
}

/** A handyman's first name for a fixed line, or null when the file holds none. */
export async function teamFirstName(scope: BusinessScope, partyId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return row?.name.trim().split(/\s+/)[0] || null;
}

/** What the skill last kept for one working handyman: his status and his score, each with when. */
export interface KeptTeamRecord {
  partyId: string;
  name: string;
  paperwork: {
    status: PaperworkState;
    items: { item: PaperworkItem; state: PaperworkState }[];
    keptAt: Date;
  } | null;
  quality: { score: number; band: QualityBand; jobs: number; scoredAt: Date } | null;
}

/**
 * Each working handyman, by name, with the paperwork status and the quality score the skill last
 * kept for him: what Oversee and the 8am brief show. The newest event of each kind per handyman is
 * read in one query, so the read does not grow with the weekly scores he has had.
 */
export async function keptTeamRecords(scope: BusinessScope): Promise<KeptTeamRecord[]> {
  const ids = (await teamMembers(scope)).map((member) => member.partyId);
  if (!ids.length) return [];
  const people = await scope.tx
    .select({ partyId: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)));
  const kept = await scope.tx
    .selectDistinctOn([events.subjectId, events.type], {
      partyId: events.subjectId,
      type: events.type,
      at: events.occurredAt,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.actor, TEAM_ACTOR),
        inArray(events.type, ['team.paperwork_status', 'team.quality_scored']),
        inArray(events.subjectId, ids),
      ),
    )
    .orderBy(events.subjectId, events.type, desc(events.seq));
  const newest = (partyId: string, type: string) =>
    kept.find((row) => row.partyId === partyId && row.type === type);
  return people
    .map(({ partyId, name }) => {
      const status = newest(partyId, 'team.paperwork_status');
      const score = newest(partyId, 'team.quality_scored');
      return {
        partyId,
        name: name.trim() || 'A handyman with no name on file',
        paperwork: status
          ? {
              ...EVENT_REGISTRY['team.paperwork_status'].payload.parse(status.payload),
              keptAt: status.at,
            }
          : null,
        quality: score
          ? { ...EVENT_REGISTRY['team.quality_scored'].payload.parse(score.payload), scoredAt: score.at }
          : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
