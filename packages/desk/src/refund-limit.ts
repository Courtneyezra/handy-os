/**
 * The business's refund limit: Ben decides the refunds he chooses to give on a job up to it, all of
 * them together, and the founder decides past it. A refund the Handy Guarantee owes because the desk
 * cancelled the job is outside it. One typed row, `policy.refund_limit_pence`; with none, or one that
 * is not a whole number of pence from nothing to £1,000, the limit is £250.
 */
import {
  BEN_REFUND_LIMIT_PENCE,
  MAX_REFUND_LIMIT_PENCE,
  REFUND_LIMIT_SETTING,
  type Actor,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

const valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_REFUND_LIMIT_PENCE;

export async function readRefundLimit(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, REFUND_LIMIT_SETTING)),
    );
  return valid(row?.value) ? row.value : BEN_REFUND_LIMIT_PENCE;
}

export class RefundLimitError extends Error {
  constructor(value: unknown) {
    super(
      `a refund limit is a whole number of pence from 0 to ${MAX_REFUND_LIMIT_PENCE}, not ${JSON.stringify(value)}`,
    );
    this.name = 'RefundLimitError';
  }
}

/** Set the business's refund limit. Setting the limit it already has records nothing. */
export async function setRefundLimit(
  scope: BusinessScope,
  input: { pence: number; by: Actor; reason?: string | null },
): Promise<{ changed: boolean }> {
  if (!valid(input.pence)) throw new RefundLimitError(input.pence);
  const { changed } = await writeSetting(scope, {
    key: REFUND_LIMIT_SETTING,
    value: input.pence,
    by: input.by,
    reason: input.reason,
  });
  return { changed };
}
