/**
 * The handymen Ben can offer work to, and the ones whose work he has stopped. A profile is what makes
 * him onboarded. Identity documents and insurance are not on this record, so the read never says they
 * are on file. What the weekly run needs to pay him is: his tax profile, HMRC's latest answer about
 * him, and the banks that know him. His masked number is the business's number his customers see for
 * him (PRD requirement 18), and the spare ones are the pool numbers Ben can still give a handyman.
 * His mobile, email, trades, base, radius, rates and sign-in are what Ben keeps for him here.
 *
 * Ben's vetting for customer picks is here: when he approved him and the last day his insurance
 * covers (`vetHandyman` writes both). Without both he is shown no jobs.
 *
 * His quote-page photo and introduction are here too, and what his profile still lacks
 * (`HANDYMAN_PROFILE_GAPS`): one fixed rule over the same rows, so Ben sees who is not set up yet.
 */
import {
  ROLES,
  roleGrants,
  type DeskHandymenView,
  type HandymanLoginState,
  type HandymanProfileGap,
  type JobSubcategory,
} from '@handy-os/contracts';
import { profilePhotoUrls, sceneUrls, type ObjectStore } from '@handy-os/orchestration';
import { answeredAll, loadAbilities, standingWeek, type StandingWeek } from '@handy-os/scheduling';
import { absoluteObjectUrl } from '../object-url';
import { businessLines } from '@handy-os/comms';
import { schema, type BusinessScope } from '@handy-os/db';
import { addressesOfParty, loginStates, type PartyIdentifier } from '@handy-os/identity';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

const {
  cisVerifications,
  contractorProfiles,
  contractorRateCards,
  contractorTaxProfiles,
  parties,
  payoutRecipients,
  roleAssignments,
} = schema;

/** Everyone who may be offered work, onboarded people first, then those whose work is stopped. */
export async function deskHandymen(
  scope: BusinessScope,
  now: Date = new Date(),
  media: { photos?: ObjectStore; requestUrl?: string } = {},
): Promise<DeskHandymenView> {
  const assigned = await scope.tx
    .select({
      partyId: parties.id,
      name: parties.displayName,
      revokedAt: roleAssignments.revokedAt,
      profileId: contractorProfiles.id,
      maskedNumber: contractorProfiles.maskedNumber,
      photoDocumentId: contractorProfiles.photoDocumentId,
      intro: contractorProfiles.intro,
      skills: contractorProfiles.skills,
      basePostcode: contractorProfiles.basePostcode,
      baseLatitude: contractorProfiles.baseLatitude,
      baseLongitude: contractorProfiles.baseLongitude,
      radiusMiles: contractorProfiles.radiusMiles,
      approvedAt: contractorProfiles.approvedAt,
      insuredUntil: contractorProfiles.insuredUntil,
      hourlyPence: contractorRateCards.hourlyPence,
      minimumChargePence: contractorRateCards.minimumChargePence,
      materialsMarkupBps: contractorRateCards.materialsMarkupBps,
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
    .leftJoin(
      contractorRateCards,
      and(
        eq(contractorRateCards.businessId, roleAssignments.businessId),
        eq(contractorRateCards.partyId, roleAssignments.partyId),
      ),
    )
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        inArray(
          roleAssignments.role,
          ROLES.filter((role) => roleGrants(role, 'offers.respond')),
        ),
        isNull(parties.mergedIntoPartyId),
      ),
    );
  // One row a person: active while any of his assignments is live; a revoked one is history.
  const byParty = new Map<string, (typeof assigned)[number] & { active: boolean }>();
  for (const row of assigned) {
    const held = byParty.get(row.partyId);
    byParty.set(row.partyId, { ...row, active: (held?.active ?? false) || row.revokedAt === null });
  }
  const rows = [...byParty.values()];

  const partyIds = rows.map((row) => row.partyId);
  const logins = await loginStates(scope, partyIds, now);
  const addresses = new Map<string, PartyIdentifier[]>();
  for (const partyId of partyIds) addresses.set(partyId, await addressesOfParty(scope, partyId));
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

  const photoUrls = await profilePhotoUrls(scope, partyIds, media.photos);
  const scenes = await sceneUrls(scope, partyIds, media.photos);
  const weeks = new Map<string, StandingWeek['state']>();
  for (const partyId of partyIds) weeks.set(partyId, (await standingWeek(scope, partyId, now)).state);

  const answers = await loadAbilities(scope);
  const people = rows.map((row) => {
    const cis = latest.get(row.partyId);
    const login = logins.get(row.partyId)!;
    const held = addresses.get(row.partyId) ?? [];
    return {
      partyId: row.partyId,
      name: row.name,
      stage: row.profileId ? ('onboarded' as const) : ('applied' as const),
      active: row.active,
      mobile: held.find((address) => address.kind === 'phone_e164')?.value ?? null,
      email: held.find((address) => address.kind === 'email')?.value ?? null,
      skills: row.skills ?? [],
      basePostcode: row.basePostcode,
      basePoint:
        row.baseLatitude !== null && row.baseLongitude !== null
          ? { latitude: row.baseLatitude, longitude: row.baseLongitude }
          : null,
      radiusMiles: row.radiusMiles,
      rates:
        row.hourlyPence !== null && row.minimumChargePence !== null && row.materialsMarkupBps !== null
          ? {
              hourlyPence: row.hourlyPence,
              minimumChargePence: row.minimumChargePence,
              materialsMarkupBps: row.materialsMarkupBps,
            }
          : null,
      login: { state: login.state, expiresAt: login.expiresAt?.toISOString() ?? null },
      identityOnFile: false,
      insuranceOnFile: false,
      insuranceExpiresOn: null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      insuredUntil: row.insuredUntil ?? null,
      taxProfileOnFile: withProfile.has(row.partyId),
      cis: cis
        ? { cisStatus: cis.cisStatus, rateBps: cis.rateBps, verifiedOn: cis.verifiedOn, source: cis.source }
        : null,
      payoutRecipients: recipients
        .filter((recipient) => recipient.partyId === row.partyId)
        .map((recipient) => ({ provider: recipient.provider, since: recipient.createdAt.toISOString() })),
      maskedNumber: row.maskedNumber,
      photoUrl: photoOf(photoUrls.get(row.partyId), media.requestUrl),
      sceneUrls: Object.fromEntries(
        Object.entries(scenes.get(row.partyId) ?? {}).map(([slot, url]) => [
          slot,
          photoOf(url, media.requestUrl)!,
        ]),
      ),
      intro: row.intro,
      profileGaps: profileGaps({
        photo: row.photoDocumentId !== null,
        intro: row.intro !== null,
        weekPublished: weeks.get(row.partyId) === 'published',
        login: login.state,
        maskedNumber: row.maskedNumber !== null,
        taxProfile: withProfile.has(row.partyId),
        cis: !!cis,
        payoutRecipient: recipients.some((recipient) => recipient.partyId === row.partyId),
        abilities: answeredAll(answers.get(row.partyId)),
      }),
      abilityYes: [...(answers.get(row.partyId) ?? [])]
        .filter(([, answer]) => answer === 'yes')
        .map(([key]) => key as JobSubcategory),
    };
  });
  people.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      Number(b.stage === 'onboarded') - Number(a.stage === 'onboarded') ||
      a.name.localeCompare(b.name) ||
      a.partyId.localeCompare(b.partyId),
  );
  return { people, spareMaskedNumbers: await businessLines(scope) };
}

const photoOf = (signed: string | undefined, requestUrl: string | undefined): string | null =>
  signed ? (requestUrl ? absoluteObjectUrl(requestUrl, signed) : signed) : null;

/** What a handyman's profile still lacks, in `HANDYMAN_PROFILE_GAPS` order. */
export function profileGaps(held: {
  photo: boolean;
  intro: boolean;
  weekPublished: boolean;
  login: HandymanLoginState;
  maskedNumber: boolean;
  taxProfile: boolean;
  cis: boolean;
  payoutRecipient: boolean;
  abilities: boolean;
}): HandymanProfileGap[] {
  const gaps: HandymanProfileGap[] = [];
  if (!held.photo) gaps.push('photo');
  if (!held.intro) gaps.push('intro');
  if (!held.weekPublished) gaps.push('working_week');
  if (held.login !== 'signed_in') gaps.push('sign_in');
  if (!held.maskedNumber) gaps.push('masked_number');
  if (!held.taxProfile) gaps.push('tax_profile');
  if (!held.cis) gaps.push('cis');
  if (!held.payoutRecipient) gaps.push('payout_recipient');
  if (!held.abilities) gaps.push('abilities');
  return gaps;
}
