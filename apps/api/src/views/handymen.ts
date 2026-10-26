/**
 * The handymen Ben can offer work to. A profile is what makes him onboarded. Identity documents and
 * insurance are not on this record, so the read never says they are on file. What the weekly run
 * needs to pay him is: his tax profile, HMRC's latest answer about him, and the banks that know him.
 * His masked number is the business's number his customers see for him (PRD requirement 18), and
 * the spare ones are the pool numbers Ben can still give a handyman.
 */
import { ROLES, roleGrants, type DeskHandymenView } from '@handy-os/contracts';
import { businessLines } from '@handy-os/comms';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

const {
  cisVerifications,
  contractorProfiles,
  contractorTaxProfiles,
  parties,
  payoutRecipients,
  roleAssignments,
} = schema;

/** Everyone who may be offered work, onboarded people first. */
export async function deskHandymen(scope: BusinessScope): Promise<DeskHandymenView> {
  const rows = await scope.tx
    .select({
      partyId: parties.id,
      name: parties.displayName,
      profileId: contractorProfiles.id,
      maskedNumber: contractorProfiles.maskedNumber,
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

  const partyIds = [...new Set(rows.map((row) => row.partyId))];
  const taxProfiles = partyIds.length
    ? await scope.tx
        .select({ partyId: contractorTaxProfiles.partyId })
        .from(contractorTaxProfiles)
        .where(
          and(
            eq(contractorTaxProfiles.businessId, scope.businessId),
            inArray(contractorTaxProfiles.partyId, partyIds),
          ),
        )
    : [];
  const withProfile = new Set(taxProfiles.map((row) => row.partyId));
  // Newest first, so the first seen for each person is HMRC's latest answer.
  const verifications = partyIds.length
    ? await scope.tx
        .select({
          partyId: cisVerifications.partyId,
          cisStatus: cisVerifications.cisStatus,
          rateBps: cisVerifications.rateBps,
          verifiedOn: cisVerifications.verifiedOn,
          source: cisVerifications.source,
        })
        .from(cisVerifications)
        .where(
          and(eq(cisVerifications.businessId, scope.businessId), inArray(cisVerifications.partyId, partyIds)),
        )
        .orderBy(desc(cisVerifications.verifiedOn), desc(cisVerifications.createdAt))
    : [];
  const latest = new Map<string, (typeof verifications)[number]>();
  for (const row of verifications) if (!latest.has(row.partyId)) latest.set(row.partyId, row);
  const recipients = partyIds.length
    ? await scope.tx
        .select({
          partyId: payoutRecipients.partyId,
          provider: payoutRecipients.provider,
          createdAt: payoutRecipients.createdAt,
        })
        .from(payoutRecipients)
        .where(
          and(
            eq(payoutRecipients.businessId, scope.businessId),
            inArray(payoutRecipients.partyId, partyIds),
            isNull(payoutRecipients.endedAt),
          ),
        )
        .orderBy(payoutRecipients.provider)
    : [];

  const people = rows.map((row) => {
    const cis = latest.get(row.partyId);
    return {
      partyId: row.partyId,
      name: row.name,
      stage: row.profileId ? ('onboarded' as const) : ('applied' as const),
      identityOnFile: false,
      insuranceOnFile: false,
      insuranceExpiresOn: null,
      taxProfileOnFile: withProfile.has(row.partyId),
      cis: cis
        ? { cisStatus: cis.cisStatus, rateBps: cis.rateBps, verifiedOn: cis.verifiedOn, source: cis.source }
        : null,
      payoutRecipients: recipients
        .filter((recipient) => recipient.partyId === row.partyId)
        .map((recipient) => ({ provider: recipient.provider, since: recipient.createdAt.toISOString() })),
      maskedNumber: row.maskedNumber,
    };
  });
  people.sort(
    (a, b) =>
      Number(b.stage === 'onboarded') - Number(a.stage === 'onboarded') ||
      a.name.localeCompare(b.name) ||
      a.partyId.localeCompare(b.partyId),
  );
  return { people, spareMaskedNumbers: await businessLines(scope) };
}
