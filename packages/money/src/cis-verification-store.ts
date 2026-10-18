import { randomUUID } from 'node:crypto';
import {
  CIS_DEDUCTION_BPS,
  isUuid,
  type Actor,
  type CisStatus,
  type CisVerificationSource,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';

const { cisVerifications } = schema;

/**
 * The verification rows themselves: written here and read here, by `cis-verification.ts` (the
 * command) and by `contractors.ts` (a tax profile set with a verification on it records one).
 */
export type CisVerificationRecord = typeof cisVerifications.$inferSelect;

/** The deduction rate HMRC's answer sets. */
export const cisRateBps = (status: CisStatus): number => CIS_DEDUCTION_BPS[status];

export interface NewCisVerification {
  partyId: string;
  utr: string;
  cisStatus: CisStatus;
  verificationReference: string;
  verifiedOn: string;
  source: CisVerificationSource;
  by: Actor;
}

/** The row and its event. The event carries the status, rate and date; the UTR and number stay on the row. */
export async function insertVerification(scope: BusinessScope, input: NewCisVerification): Promise<string> {
  const verificationId = randomUUID();
  const rateBps = cisRateBps(input.cisStatus);
  await scope.tx.insert(cisVerifications).values({
    id: verificationId,
    businessId: scope.businessId,
    partyId: input.partyId,
    utr: input.utr,
    cisStatus: input.cisStatus,
    rateBps,
    verificationReference: input.verificationReference,
    verifiedOn: input.verifiedOn,
    source: input.source,
    recordedBy: input.by,
  });
  await appendEvent(scope, {
    type: 'contractor.cis_verified',
    actor: input.by,
    subjectId: verificationId,
    payload: {
      partyId: input.partyId,
      cisStatus: input.cisStatus,
      rateBps,
      verifiedOn: input.verifiedOn,
      source: input.source,
    },
    idempotencyKey: `contractor.cis_verified:${verificationId}`,
    partyId: input.partyId,
  });
  return verificationId;
}

/** HMRC's latest answer about him. Null when he has never been verified: he cannot be paid. */
export async function latestCisVerification(
  scope: BusinessScope,
  partyId: string,
): Promise<CisVerificationRecord | null> {
  const [latest] = await cisVerificationsFor(scope, partyId, 1);
  return latest ?? null;
}

/** Every verification of him, newest first. */
export async function cisVerificationsFor(
  scope: BusinessScope,
  partyId: string,
  limit?: number,
): Promise<CisVerificationRecord[]> {
  if (!isUuid(partyId)) return [];
  const query = scope.tx
    .select()
    .from(cisVerifications)
    .where(and(eq(cisVerifications.businessId, scope.businessId), eq(cisVerifications.partyId, partyId)))
    .orderBy(desc(cisVerifications.verifiedOn), desc(cisVerifications.createdAt));
  return limit ? query.limit(limit) : query;
}
