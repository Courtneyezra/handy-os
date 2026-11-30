/**
 * Who Ben has cleared to take work: approved, insured on the day, and still working with the
 * business. Customer picks matches jobs from this list, and whoever would promise a customer a
 * handyman (a price going out, the morning brief) asks it first.
 */
import { ROLES, roleGrants } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { ukDay } from './uk-time';

const { contractorProfiles, parties, roleAssignments } = schema;

export interface VettedHandyman {
  partyId: string;
  name: string;
  skills: string[];
  accreditations: string[];
  baseLatitude: number | null;
  baseLongitude: number | null;
  radiusMiles: number;
  rating: number | null;
  /** The last UK day his insurance covers, 'YYYY-MM-DD'. */
  insuredUntil: string;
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
  return rows.flatMap(({ erasedAt, approvedAt, insuredUntil, ...row }) =>
    !erasedAt && approvedAt && approvedAt <= now && insuredUntil && insuredUntil >= today
      ? [{ ...row, insuredUntil }]
      : [],
  );
}
