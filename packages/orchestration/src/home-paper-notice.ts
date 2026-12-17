/**
 * What a landlord on the plan is told about a paper kept for one of their homes: that it runs out
 * soon, that a new one was kept and their rental-database entry needs updating, and the same again on
 * day 21 of the 28 days the regulations give. Fixed words, WhatsApp inside their window and otherwise
 * a text or an email. Each is told once for its paper, and only while the home is on the plan.
 */
import type { GateDeps } from '@handy-os/comms';
import {
  greetingFirstName,
  HOME_PAPER_DUE_DAYS,
  HOME_PAPER_WORDS,
  type HomePaperKind,
  type HomePaperNotice,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { rentalDate } from '@handy-os/domain';
import { addressLine } from '@handy-os/identity';
import { activePlanHomeIds } from '@handy-os/money';
import { publicSiteOriginOf } from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { and, eq, gte, lte } from 'drizzle-orm';
import { entriesUpdated } from './home-papers';
import { sendToLandlord, toLandlord } from './landlord-notice';

const { homePapers, landlords, parties, properties } = schema;

const PAPER_SENTENCE: Readonly<Record<HomePaperKind, string>> = {
  gas_safety: 'gas safety record',
  electrical: 'electrical safety report',
  energy: 'energy certificate',
  licence: 'council licence',
};

const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Whether a newer paper of the same kind has been kept for the home since this one. */
async function supersededBy(scope: BusinessScope, paper: typeof homePapers.$inferSelect) {
  const kept = await scope.tx
    .select({ id: homePapers.id, dueOn: homePapers.dueOn, createdAt: homePapers.createdAt })
    .from(homePapers)
    .where(
      and(
        eq(homePapers.businessId, scope.businessId),
        eq(homePapers.propertyId, paper.propertyId),
        eq(homePapers.kind, paper.kind),
      ),
    );
  return kept.some(
    (other) =>
      other.id !== paper.id &&
      (other.dueOn > paper.dueOn || (other.dueOn === paper.dueOn && other.createdAt > paper.createdAt)),
  );
}

/**
 * Queue the expiry message for each plan home's current paper that runs out within
 * `HOME_PAPER_DUE_DAYS`. A paper already past its date is on the landlord's page, not messaged.
 */
export async function queueExpiringPapers(scope: BusinessScope, now: Date): Promise<string[]> {
  const today = ukDay(now);
  const near = await scope.tx
    .select()
    .from(homePapers)
    .where(
      and(
        eq(homePapers.businessId, scope.businessId),
        gte(homePapers.dueOn, today),
        lte(homePapers.dueOn, daysAfter(today, HOME_PAPER_DUE_DAYS)),
      ),
    );
  const queued: string[] = [];
  const planHomes = new Map<string, string[]>();
  for (const paper of near) {
    if (!planHomes.has(paper.landlordId))
      planHomes.set(paper.landlordId, await activePlanHomeIds(scope, paper.landlordId));
    if (!planHomes.get(paper.landlordId)!.includes(paper.propertyId)) continue;
    if (await supersededBy(scope, paper)) continue;
    await enqueueJob(
      scope,
      {
        type: 'home_paper.notice',
        payload: { paperId: paper.id, notice: 'expiring' },
        dedupeKey: `home_paper.expiring:${paper.id}`,
        runAt: now,
      },
      now,
    );
    queued.push(paper.id);
  }
  return queued;
}

export async function sendHomePaperNotice(
  db: Database,
  context: BusinessContext,
  input: { paperId: string; notice: HomePaperNotice },
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const message = await withBusiness(db, context, async (scope) => {
    const [paper] = await scope.tx
      .select()
      .from(homePapers)
      .where(and(eq(homePapers.businessId, scope.businessId), eq(homePapers.id, input.paperId)));
    if (!paper) return null;
    if (!(await activePlanHomeIds(scope, paper.landlordId)).includes(paper.propertyId)) return null;
    if (input.notice !== 'filed' && (await supersededBy(scope, paper))) return null;
    if (input.notice === 'expiring' && paper.dueOn < ukDay(now)) return null;
    if (input.notice === 'update_due' && (await entriesUpdated(scope, [paper.id])).has(paper.id)) return null;
    const [who] = await scope.tx
      .select({ partyId: landlords.partyId, name: parties.displayName, erasedAt: parties.erasedAt })
      .from(landlords)
      .innerJoin(
        parties,
        and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)),
      )
      .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.id, paper.landlordId)));
    if (!who || who.erasedAt) return null;
    const [home] = await scope.tx
      .select({
        address: properties.address,
        postcode: properties.postcode,
        redactedAt: properties.redactedAt,
      })
      .from(properties)
      .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, paper.propertyId)));
    if (!home || home.redactedAt) return null;
    const origin = await publicSiteOriginOf(scope, deps.publicSiteOrigin);
    if (!origin) throw new Error('there is no address for the landlord to open their page at');
    return toLandlord(
      scope,
      {
        landlordPartyId: who.partyId,
        words: HOME_PAPER_WORDS[input.notice],
        subject: 'A paper for your home',
        slots: [
          greetingFirstName(who.name ?? '') ?? 'there',
          `${origin.replace(/\/+$/, '')}/my-homes/homes/${paper.propertyId}`,
          PAPER_SENTENCE[paper.kind],
          addressLine(home.address, home.postcode),
          rentalDate(paper.dueOn),
        ],
      },
      now,
    );
  });
  if (!message) return 'not_due';
  return sendToLandlord(
    db,
    context,
    message,
    `home_paper.${input.notice}:${input.paperId}`,
    'home_paper.notice',
    deps,
  );
}
