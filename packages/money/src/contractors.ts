import { randomUUID } from 'node:crypto';
import {
  CIS_STATUSES,
  PostalAddress,
  isUuid,
  partyActor,
  type Actor,
  type AgreementClause,
  type CisStatus,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { agreementVersion, CURRENT_AGREEMENT_VERSION } from './agreement';
import { insertVerification, latestCisVerification } from './cis-verification-store';
import { addMonths, isoDate, ukDate } from './dates';
import { MoneyRuleError, NotFoundError, TaxProfileRequiredError } from './errors';

const { contractorAgreements, contractorTaxProfiles, parties, selfBillingAgreements } = schema;

/** How long an agreement runs before it is looked at again. */
const REVIEW_AFTER_MONTHS = 12;

export class InvalidTaxProfileError extends MoneyRuleError {}
export class InvalidAgreementError extends MoneyRuleError {}

export interface TaxProfile {
  partyId: string;
  /** The name his paperwork is made out to. */
  legalName: string;
  address: PostalAddress;
  utr?: string | null;
  cisStatus: CisStatus;
  /** The number HMRC gave when he was verified. Needed for anything but `unverified`. */
  cisVerificationReference?: string | null;
  cisVerifiedAt?: Date | null;
  vatNumber?: string | null;
  by: Actor;
  /**
   * Set by `recordCisVerification`, which has written the verification record itself. Otherwise a
   * profile set with a verification number on it is a verification being recorded, and the record
   * is written here: a verification is never on the profile without being in the record.
   */
  verificationRecorded?: boolean;
}

export type ContractorTaxProfile = typeof contractorTaxProfiles.$inferSelect;

/**
 * Record a handyman's standing for tax: his name and address for paperwork, his standing under the
 * Construction Industry Scheme (which sets what is withheld from his labour), and whether he is VAT
 * registered. Recorded once at onboarding and again whenever HMRC or he says it has changed.
 */
export async function setContractorTaxProfile(
  scope: BusinessScope,
  profile: TaxProfile,
): Promise<{ profileId: string }> {
  if (!isUuid(profile.partyId)) throw new NotFoundError('party', String(profile.partyId));
  if (!(CIS_STATUSES as readonly string[]).includes(profile.cisStatus))
    throw new InvalidTaxProfileError(`${JSON.stringify(profile.cisStatus)} is not a scheme status`);
  if (!profile.legalName.trim()) throw new InvalidTaxProfileError('a tax profile needs his legal name');
  const address = PostalAddress.safeParse(profile.address);
  if (!address.success)
    throw new InvalidTaxProfileError('a tax profile needs his address: line1, town, postcode');
  if (profile.cisStatus !== 'unverified' && !(profile.cisVerificationReference && profile.cisVerifiedAt))
    throw new InvalidTaxProfileError(
      'only a verification on record takes a handyman off the 30% rate: give the reference and its date',
    );
  const [party] = await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, profile.partyId)));
  if (!party) throw new NotFoundError('party', profile.partyId);

  const vatNumber = profile.vatNumber?.trim() || null;
  const verificationReference = profile.cisVerificationReference?.trim() || null;
  const utr = profile.utr?.trim() || null;
  if (verificationReference && !profile.verificationRecorded) {
    // A verification number on his profile is HMRC's answer: it is kept as a verification record,
    // which needs his UTR (nothing is verified without one) and the date HMRC answered.
    if (!utr || !/^[0-9]{10}$/.test(utr))
      throw new InvalidTaxProfileError(
        'a verification on record needs his ten-digit Unique Taxpayer Reference',
      );
    const verifiedOn = ukDate(profile.cisVerifiedAt ?? new Date());
    const latest = await latestCisVerification(scope, profile.partyId);
    if (
      !latest ||
      latest.verificationReference !== verificationReference ||
      latest.cisStatus !== profile.cisStatus ||
      latest.utr !== utr ||
      latest.verifiedOn !== verifiedOn
    )
      await insertVerification(scope, {
        partyId: profile.partyId,
        utr,
        cisStatus: profile.cisStatus,
        verificationReference,
        verifiedOn,
        source: 'recorded',
        by: profile.by,
      });
  }
  const standing = await latestCisVerification(scope, profile.partyId);
  const values = {
    legalName: profile.legalName.trim(),
    address: address.data,
    utr: standing?.utr ?? utr,
    cisStatus: standing?.cisStatus ?? profile.cisStatus,
    cisVerificationReference: standing?.verificationReference ?? verificationReference,
    cisVerifiedAt: standing ? new Date(`${standing.verifiedOn}T12:00:00Z`) : (profile.cisVerifiedAt ?? null),
    vatRegistered: vatNumber !== null,
    vatNumber,
    updatedBy: profile.by,
    updatedAt: new Date(),
  };
  const [held] = await scope.tx
    .select({ id: contractorTaxProfiles.id })
    .from(contractorTaxProfiles)
    .where(
      and(
        eq(contractorTaxProfiles.businessId, scope.businessId),
        eq(contractorTaxProfiles.partyId, profile.partyId),
      ),
    );
  const profileId = held?.id ?? randomUUID();
  if (held) {
    await scope.tx
      .update(contractorTaxProfiles)
      .set(values)
      .where(
        and(eq(contractorTaxProfiles.businessId, scope.businessId), eq(contractorTaxProfiles.id, profileId)),
      );
  } else {
    await scope.tx
      .insert(contractorTaxProfiles)
      .values({ id: profileId, businessId: scope.businessId, partyId: profile.partyId, ...values });
  }
  await appendEvent(scope, {
    type: 'contractor.tax_profile_set',
    actor: profile.by,
    subjectId: profileId,
    payload: { partyId: profile.partyId, cisStatus: values.cisStatus, vatRegistered: values.vatRegistered },
    idempotencyKey: `contractor.tax_profile_set:${profileId}:${randomUUID()}`,
    partyId: profile.partyId,
  });
  return { profileId };
}

export async function getContractorTaxProfile(
  scope: BusinessScope,
  partyId: string,
): Promise<ContractorTaxProfile | null> {
  if (!isUuid(partyId)) return null;
  const [profile] = await scope.tx
    .select()
    .from(contractorTaxProfiles)
    .where(
      and(eq(contractorTaxProfiles.businessId, scope.businessId), eq(contractorTaxProfiles.partyId, partyId)),
    );
  return profile ?? null;
}

// ---------------------------------------------------------------- the contractor agreement

export interface AgreementAcceptance {
  partyId: string;
  /** The version he is accepting; the current one unless said. */
  version?: number;
  acceptedAt: Date;
  /** Who accepted. It is his agreement, so it must be him. */
  by: Actor;
}

export type AcceptedAgreement = typeof contractorAgreements.$inferSelect;

/**
 * Record a handyman's acceptance of a version of the contractor agreement, with the clauses that
 * version carries: that the business produces his statements, that it self-bills if he is VAT
 * registered, and that he may send a vetted substitute or bring a helper, whom he pays. Accepting a
 * version he has already accepted changes nothing.
 */
export async function acceptContractorAgreement(
  scope: BusinessScope,
  acceptance: AgreementAcceptance,
): Promise<{ agreementId: string; accepted: boolean }> {
  const version = agreementVersion(acceptance.version ?? CURRENT_AGREEMENT_VERSION.version);
  if (!version) throw new InvalidAgreementError(`there is no version ${acceptance.version} of the agreement`);
  if (!isUuid(acceptance.partyId)) throw new NotFoundError('party', String(acceptance.partyId));
  if (acceptance.by !== partyActor(acceptance.partyId))
    throw new InvalidAgreementError('an agreement is accepted by the handyman himself, not on his behalf');
  const [held] = await scope.tx
    .select({ id: contractorAgreements.id })
    .from(contractorAgreements)
    .where(
      and(
        eq(contractorAgreements.businessId, scope.businessId),
        eq(contractorAgreements.partyId, acceptance.partyId),
        eq(contractorAgreements.version, version.version),
      ),
    );
  if (held) return { agreementId: held.id, accepted: false };

  const clauses = Object.keys(version.clauses) as AgreementClause[];
  const agreementId = randomUUID();
  await scope.tx.insert(contractorAgreements).values({
    id: agreementId,
    businessId: scope.businessId,
    partyId: acceptance.partyId,
    version: version.version,
    clauses,
    acceptedAt: acceptance.acceptedAt,
    reviewDueOn: addMonths(ukDate(acceptance.acceptedAt), REVIEW_AFTER_MONTHS),
  });
  await appendEvent(scope, {
    type: 'contractor.agreement_accepted',
    actor: acceptance.by,
    subjectId: agreementId,
    payload: { partyId: acceptance.partyId, version: version.version, clauses },
    idempotencyKey: `contractor.agreement_accepted:${acceptance.partyId}:${version.version}`,
    occurredAt: acceptance.acceptedAt,
    partyId: acceptance.partyId,
  });
  return { agreementId, accepted: true };
}

/** The latest version of the agreement a handyman has accepted. Null when he has accepted none. */
export async function latestAcceptedAgreement(
  scope: BusinessScope,
  partyId: string,
): Promise<AcceptedAgreement | null> {
  const [latest] = await scope.tx
    .select()
    .from(contractorAgreements)
    .where(
      and(eq(contractorAgreements.businessId, scope.businessId), eq(contractorAgreements.partyId, partyId)),
    )
    .orderBy(desc(contractorAgreements.version))
    .limit(1);
  return latest ?? null;
}

// ---------------------------------------------------------------- self-billing agreements

export type SelfBillingAgreement = typeof selfBillingAgreements.$inferSelect;

const openAgreement = (scope: BusinessScope, partyId: string) =>
  and(
    eq(selfBillingAgreements.businessId, scope.businessId),
    eq(selfBillingAgreements.partyId, partyId),
    isNull(selfBillingAgreements.endsOn),
  );

/**
 * Record a VAT-registered handyman's agreement that the business raises his VAT invoices. It runs
 * from `startsOn` for the life of his contract and is due a review every twelve months. Only a
 * handyman on record as VAT registered can make one; one already running is returned as it is.
 */
export async function agreeSelfBilling(
  scope: BusinessScope,
  input: { partyId: string; startsOn: string; agreedAt: Date; by: Actor },
): Promise<{ agreementId: string; agreed: boolean }> {
  const startsOn = isoDate(input.startsOn);
  const profile = await getContractorTaxProfile(scope, input.partyId);
  if (!profile) throw new TaxProfileRequiredError(input.partyId);
  if (!profile.vatRegistered)
    throw new InvalidAgreementError(
      'self-billing is for a handyman who is VAT registered: record his VAT number first',
    );
  if (input.by !== partyActor(input.partyId))
    throw new InvalidAgreementError('a self-billing agreement is made by the handyman himself');
  const [running] = await scope.tx
    .select({ id: selfBillingAgreements.id })
    .from(selfBillingAgreements)
    .where(openAgreement(scope, input.partyId));
  if (running) return { agreementId: running.id, agreed: false };

  const agreementId = randomUUID();
  const reviewDueOn = addMonths(startsOn, REVIEW_AFTER_MONTHS);
  await scope.tx.insert(selfBillingAgreements).values({
    id: agreementId,
    businessId: scope.businessId,
    partyId: input.partyId,
    startsOn,
    reviewDueOn,
    agreedAt: input.agreedAt,
  });
  await appendEvent(scope, {
    type: 'contractor.self_billing_agreed',
    actor: input.by,
    subjectId: agreementId,
    payload: { partyId: input.partyId, startsOn, reviewDueOn },
    idempotencyKey: `contractor.self_billing_agreed:${agreementId}`,
    occurredAt: input.agreedAt,
    partyId: input.partyId,
  });
  return { agreementId, agreed: true };
}

const agreementById = async (scope: BusinessScope, agreementId: string): Promise<SelfBillingAgreement> => {
  const [agreement] = isUuid(agreementId)
    ? await scope.tx
        .select()
        .from(selfBillingAgreements)
        .where(
          and(
            eq(selfBillingAgreements.businessId, scope.businessId),
            eq(selfBillingAgreements.id, agreementId),
          ),
        )
    : [];
  if (!agreement) throw new NotFoundError('self-billing agreement', agreementId);
  return agreement;
};

/** Record that a self-billing agreement was reviewed and stands: the next review is twelve months on. */
export async function reviewSelfBilling(
  scope: BusinessScope,
  input: { agreementId: string; reviewedOn: string; by: Actor },
): Promise<{ reviewDueOn: string }> {
  const agreement = await agreementById(scope, input.agreementId);
  if (agreement.endsOn) throw new InvalidAgreementError('the agreement has ended: make a new one');
  const reviewDueOn = addMonths(isoDate(input.reviewedOn), REVIEW_AFTER_MONTHS);
  await scope.tx
    .update(selfBillingAgreements)
    .set({ reviewDueOn })
    .where(
      and(eq(selfBillingAgreements.businessId, scope.businessId), eq(selfBillingAgreements.id, agreement.id)),
    );
  await appendEvent(scope, {
    type: 'contractor.self_billing_reviewed',
    actor: input.by,
    subjectId: agreement.id,
    payload: { reviewDueOn },
    idempotencyKey: `contractor.self_billing_reviewed:${agreement.id}:${input.reviewedOn}`,
    partyId: agreement.partyId,
  });
  return { reviewDueOn };
}

/** End a self-billing agreement on a date: he has deregistered for VAT, or either side has withdrawn. */
export async function endSelfBilling(
  scope: BusinessScope,
  input: { agreementId: string; endsOn: string; by: Actor },
): Promise<{ ended: boolean }> {
  const agreement = await agreementById(scope, input.agreementId);
  if (agreement.endsOn) return { ended: false };
  const endsOn = isoDate(input.endsOn);
  if (endsOn < agreement.startsOn)
    throw new InvalidAgreementError('an agreement cannot end before it starts');
  await scope.tx
    .update(selfBillingAgreements)
    .set({ endsOn })
    .where(
      and(eq(selfBillingAgreements.businessId, scope.businessId), eq(selfBillingAgreements.id, agreement.id)),
    );
  await appendEvent(scope, {
    type: 'contractor.self_billing_ended',
    actor: input.by,
    subjectId: agreement.id,
    payload: { endsOn },
    idempotencyKey: `contractor.self_billing_ended:${agreement.id}`,
    partyId: agreement.partyId,
  });
  return { ended: true };
}

/** The self-billing agreement that covers a date, if he has one. */
export async function selfBillingInForce(
  scope: BusinessScope,
  partyId: string,
  on: string,
): Promise<SelfBillingAgreement | null> {
  const agreements = await scope.tx
    .select()
    .from(selfBillingAgreements)
    .where(
      and(eq(selfBillingAgreements.businessId, scope.businessId), eq(selfBillingAgreements.partyId, partyId)),
    );
  return agreements.find((a) => a.startsOn <= on && (a.endsOn === null || a.endsOn >= on)) ?? null;
}
