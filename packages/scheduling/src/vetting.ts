/**
 * Who Ben has cleared to take work: approved, insured on the day, and still working with the
 * business. The morning brief reads this list. Who is eligible for one job is the same list narrowed
 * by what the job needs (`eligibleForJob`): customer picks matches jobs by it, and the price writer
 * asks it before a customer is sent a price, since her page's days are those handymen's.
 */
import { ROLES, roleGrants, type GasWorkKind } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { distanceMiles } from './distance';
import { coversNeeds, loadAbilities } from './abilities';
import { accreditationsOf, currentGasCards, gasWorkOn } from './gas-card';
import {
  jobNeeds,
  normaliseSkill,
  soldLines,
  type JobNeeds,
  type NeededLine,
  type SoldWork,
} from './job-needs';
import { ukDay } from './uk-time';

const { contractorProfiles, parties, roleAssignments } = schema;

export interface VettedHandyman {
  partyId: string;
  name: string;
  skills: string[];
  accreditations: string[];
  /** The gas work his checked Gas Safe card gives him today. */
  gasKinds: GasWorkKind[];
  baseLatitude: number | null;
  baseLongitude: number | null;
  radiusMiles: number;
  rating: number | null;
  /** The last UK day his insurance covers, 'YYYY-MM-DD'. */
  insuredUntil: string;
}

/**
 * Every handyman who is, or by the clock alone can become, vetted: a working role, an approval and an insurance
 * date on file, not erased. The clock only moves between these and `vettedHandymen`, so with the business lock
 * held this holds every diary a later read can admit.
 */
export async function possibleHandymen(scope: BusinessScope): Promise<string[]> {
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
    .where(
      and(
        eq(contractorProfiles.businessId, scope.businessId),
        isNull(parties.erasedAt),
        isNotNull(contractorProfiles.approvedAt),
        isNotNull(contractorProfiles.insuredUntil),
      ),
    );
  return [...new Set(rows.map((row) => row.partyId))].sort();
}

export async function vettedHandymen(scope: BusinessScope, now: Date): Promise<VettedHandyman[]> {
  const today = ukDay(now);
  // Stopping his work revokes the role and leaves his approval and insurance dates standing.
  const working = scope.tx
    .select({ partyId: roleAssignments.partyId })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        inArray(
          roleAssignments.role,
          ROLES.filter((role) => roleGrants(role, 'offers.respond')),
        ),
        isNull(roleAssignments.revokedAt),
      ),
    );
  const rows = await scope.tx
    .select({
      partyId: contractorProfiles.partyId,
      name: parties.displayName,
      erasedAt: parties.erasedAt,
      skills: contractorProfiles.skills,
      accreditations: contractorProfiles.accreditations,
      baseLatitude: contractorProfiles.baseLatitude,
      baseLongitude: contractorProfiles.baseLongitude,
      radiusMiles: contractorProfiles.radiusMiles,
      rating: contractorProfiles.rating,
      approvedAt: contractorProfiles.approvedAt,
      insuredUntil: contractorProfiles.insuredUntil,
    })
    .from(contractorProfiles)
    .innerJoin(
      parties,
      and(eq(parties.businessId, contractorProfiles.businessId), eq(parties.id, contractorProfiles.partyId)),
    )
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), inArray(contractorProfiles.partyId, working)),
    );
  const gas = await currentGasCards(scope);
  return rows.flatMap(({ erasedAt, approvedAt, insuredUntil, ...row }) => {
    if (erasedAt || !approvedAt || approvedAt > now || !insuredUntil || insuredUntil < today) return [];
    const gasKinds = gasWorkOn(gas.get(row.partyId), today);
    return [
      { ...row, insuredUntil, accreditations: accreditationsOf(row.accreditations, gasKinds), gasKinds },
    ];
  });
}

export interface EligibleHandyman extends VettedHandyman {
  /** How far the job is from his base, in miles; null for a job with no place yet. */
  miles: number | null;
}

/**
 * The vetted handymen who may take this job: covering every skill and accreditation it needs
 * (`jobNeeds`), with it inside the radius he works from his base. A job with no place yet is matched
 * on skills alone; a handyman with no base is never inside a radius.
 */
export async function eligibleForJob(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<EligibleHandyman[]> {
  const needs = await jobNeeds(scope, jobId);
  const out: EligibleHandyman[] = [];
  const answers = await loadAbilities(scope);
  for (const handyman of await vettedHandymen(scope, now)) {
    const has = new Set(handyman.skills.map(normaliseSkill));
    if (!coversNeeds(needs, [...has], answers.get(handyman.partyId))) continue;
    const reach = withinReach(needs, handyman);
    if (reach) out.push({ ...handyman, miles: reach.miles });
  }
  return out;
}

/**
 * Whether a handyman holds every accreditation the job needs and has it inside his radius, and how far
 * it is. Null when either fails. A job with no place yet is inside every handyman's reach that has a base.
 */
function withinReach(needs: JobNeeds, handyman: VettedHandyman): { miles: number | null } | null {
  const accredited = new Set(handyman.accreditations.map(normaliseSkill));
  if (!needs.accreditations.every((a) => accredited.has(a))) return null;
  if (!needs.location) return { miles: null };
  if (handyman.baseLatitude === null || handyman.baseLongitude === null) return null;
  const miles = distanceMiles(
    { latitude: handyman.baseLatitude, longitude: handyman.baseLongitude },
    needs.location,
  );
  return miles > handyman.radiusMiles ? null : { miles };
}

export interface TeamCandidate extends EligibleHandyman {
  /** The sold lines he has a yes for, each judged on its own skills and sub-categories. */
  coveredLineIds: string[];
}

/**
 * The vetted handymen inside the job's reach, holding its accreditations, who cover at least one of
 * the lines sold, with the lines each covers. A team day splits exactly the work the customer buys
 * (`soldLines`), never a line she took off or the option of a pair she did not pick (HAO-876).
 */
export async function teamCandidates(
  scope: BusinessScope,
  jobId: string,
  sold: SoldWork,
  now: Date,
): Promise<{ lines: NeededLine[]; candidates: TeamCandidate[] }> {
  const lines = await soldLines(scope, jobId, sold);
  const candidates: TeamCandidate[] = [];
  if (!lines.length) return { lines, candidates };
  const needs = await jobNeeds(scope, jobId);
  const answers = await loadAbilities(scope);
  for (const handyman of await vettedHandymen(scope, now)) {
    const reach = withinReach(needs, handyman);
    if (!reach) continue;
    const has = handyman.skills.map(normaliseSkill);
    const coveredLineIds = lines
      .filter((line) =>
        coversNeeds(
          {
            skills: [line.skill],
            quoteSkills: [line.skill],
            subcategories: line.subcategories,
            // As `jobNeeds` counts it: a line with no sub-category to answer is matched on the tick alone.
            subcategorySkills: line.subcategories.length ? [line.skill] : [],
          },
          has,
          answers.get(handyman.partyId),
        ),
      )
      .map((line) => line.id);
    if (coveredLineIds.length) candidates.push({ ...handyman, miles: reach.miles, coveredLineIds });
  }
  return { lines, candidates };
}
