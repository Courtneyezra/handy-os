/**
 * The handymen Ben can offer work to. A profile is what makes him onboarded. Identity documents and
 * insurance are not on this record, so the read never says they are on file.
 */
import { ROLES, roleGrants, type DeskHandymenView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

const { contractorProfiles, parties, roleAssignments } = schema;

/** Everyone who may be offered work, onboarded people first. */
export async function deskHandymen(scope: BusinessScope): Promise<DeskHandymenView> {
  const rows = await scope.tx
    .select({
      partyId: parties.id,
      name: parties.displayName,
      profileId: contractorProfiles.id,
    })
    .from(roleAssignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, roleAssignments.businessId), eq(parties.id, roleAssignments.partyId)),
    )
    .leftJoin(
      contractorProfiles,
      and(
        eq(contractorProfiles.businessId, roleAssignments.businessId),
        eq(contractorProfiles.partyId, roleAssignments.partyId),
      ),
    )
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        isNull(roleAssignments.revokedAt),
        inArray(
          roleAssignments.role,
          ROLES.filter((role) => roleGrants(role, 'offers.respond')),
        ),
        isNull(parties.mergedIntoPartyId),
      ),
    );

  const people = rows.map((row) => ({
    partyId: row.partyId,
    name: row.name,
    stage: row.profileId ? ('onboarded' as const) : ('applied' as const),
    identityOnFile: false,
    insuranceOnFile: false,
    insuranceExpiresOn: null,
  }));
  people.sort(
    (a, b) =>
      Number(b.stage === 'onboarded') - Number(a.stage === 'onboarded') ||
      a.name.localeCompare(b.name) ||
      a.partyId.localeCompare(b.partyId),
  );
  return { people };
}
