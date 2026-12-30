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
import { jobNeeds, normaliseSkill } from './job-needs';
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
    const accredited = new Set(handyman.accreditations.map(normaliseSkill));
    if (!needs.accreditations.every((a) => accredited.has(a))) continue;
    let miles: number | null = null;
    if (needs.location) {
      if (handyman.baseLatitude === null || handyman.baseLongitude === null) continue;
      miles = distanceMiles(
        { latitude: handyman.baseLatitude, longitude: handyman.baseLongitude },
        needs.location,
      );
      if (miles > handyman.radiusMiles) continue;
    }
    out.push({ ...handyman, miles });
  }
  return out;
}
