import {
  CIS_STATUSES,
  CIS_VERIFICATION_SOURCES,
  isUuid,
  type Actor,
  type CisStatus,
  type CisVerificationSource,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { isoDate } from './dates';
import { InvalidTaxProfileError, setContractorTaxProfile, getContractorTaxProfile } from './contractors';
import { cisRateBps, insertVerification, latestCisVerification } from './cis-verification-store';
import { NotFoundError, TaxProfileRequiredError } from './errors';

export {
  cisRateBps,
  cisVerificationsFor,
  latestCisVerification,
  type CisVerificationRecord,
} from './cis-verification-store';

/**
 * The verification record (PRD requirement 24). Before a contractor first pays a subcontractor
 * under the Construction Industry Scheme it verifies him with HMRC, which answers with his status
 * and a verification number: registered for payment under deduction (20%), registered for gross
 * payment (nothing withheld), or not matched (30%, with a verification number ending in letters).
 * That answer is what is recorded here, as history: every verification is kept, and the tax
 * profile holds the standing the latest one sets. Nothing is paid to a handyman without one:
 * `approvePayout` refuses, and the weekly run does not pick him up.
 *
 * Proved by: packages/money/src/payout-run.test.ts "no payout without a verification record" and
 * the V1 journey weekly-payout-run-reconciles-to-ledger.
 */
export interface CisVerification {
  partyId: string;
  /** His Unique Taxpayer Reference, as given to HMRC: ten digits. */
  utr: string;
  cisStatus: CisStatus;
  /** HMRC's verification number. */
  verificationReference: string;
  /** The UK date HMRC answered. */
  verifiedOn: string;
  source: CisVerificationSource;
  by: Actor;
}

const UTR = /^[0-9]{10}$/;

/**
 * Record HMRC's answer to a verification. The handyman's tax profile (his name and address for
 * paperwork) must already be on record; this sets his standing on it to the answer, so the next
 * payout is worked at the rate HMRC gave. Recording the same answer twice adds nothing.
 */
export async function recordCisVerification(
  scope: BusinessScope,
  input: CisVerification,
): Promise<{ verificationId: string; rateBps: number; recorded: boolean }> {
  if (!isUuid(input.partyId)) throw new NotFoundError('party', String(input.partyId));
  if (!(CIS_STATUSES as readonly string[]).includes(input.cisStatus))
    throw new InvalidTaxProfileError(`${JSON.stringify(input.cisStatus)} is not a scheme status`);
  if (!(CIS_VERIFICATION_SOURCES as readonly string[]).includes(input.source))
    throw new InvalidTaxProfileError(`${JSON.stringify(input.source)} is not how a verification is made`);
  const utr = input.utr.trim();
  if (!UTR.test(utr))
    throw new InvalidTaxProfileError('a verification needs his ten-digit Unique Taxpayer Reference');
  const verificationReference = input.verificationReference.trim();
  if (!verificationReference)
    throw new InvalidTaxProfileError("a verification needs HMRC's verification number");
  const verifiedOn = isoDate(input.verifiedOn);
  const profile = await getContractorTaxProfile(scope, input.partyId);
  if (!profile) throw new TaxProfileRequiredError(input.partyId);

  const latest = await latestCisVerification(scope, input.partyId);
  const rateBps = cisRateBps(input.cisStatus);
  if (
    latest &&
    latest.utr === utr &&
    latest.cisStatus === input.cisStatus &&
    latest.verificationReference === verificationReference &&
    latest.verifiedOn === verifiedOn
  )
    return { verificationId: latest.id, rateBps, recorded: false };

  const verificationId = await insertVerification(scope, {
    partyId: input.partyId,
    utr,
    cisStatus: input.cisStatus,
    verificationReference,
    verifiedOn,
    source: input.source,
    by: input.by,
  });
  // His standing follows HMRC's answer. The profile's own writer records the change and its event.
  await setContractorTaxProfile(scope, {
    partyId: input.partyId,
    legalName: profile.legalName,
    address: profile.address,
    utr,
    cisStatus: input.cisStatus,
    cisVerificationReference: verificationReference,
    cisVerifiedAt: new Date(`${verifiedOn}T12:00:00Z`),
    vatNumber: profile.vatNumber,
    by: input.by,
    verificationRecorded: true,
  });
  return { verificationId, rateBps, recorded: true };
}
