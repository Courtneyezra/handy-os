/**
 * What the customer is told by customer picks (@handy-os/orchestration `picks.ts`), in the
 * business's "we" voice, through the one outbound gate as `system.notification` on WhatsApp:
 *
 *   booked_instant  they booked Handy's price as the first available handyman and paid: booked, and
 *                   we tell them who is coming once one of our handymen takes it. No name, no figure.
 *   prices_coming   an unclear job had no offer in its first ten minutes: prices from our handymen
 *                   are on their way. No figure, no date.
 *
 * The handyman's name, once one holds the job, is `customer.handyman_assigned`'s message. Neither of
 * these has an approved template: once their 24-hour window has shut, the notice is held for Ben
 * (`message_unsent`), who tells them himself. Run twice, it sends once.
 */
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { raiseMessageUnsent } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { customerInputSequence } from './inbound-currentness';
import { ENDED_JOB_STAGES } from './live-jobs';

export type PicksCustomerNoticeKind = 'booked_instant' | 'prices_coming';

export const PICKS_CUSTOMER_WORDS: Record<PicksCustomerNoticeKind, string> = {
  booked_instant:
    "You're booked and paid. We'll tell you who's coming as soon as one of our handymen takes the job.",
  prices_coming:
    "Prices are on their way from our handymen. We'll message you as soon as the first one comes in.",
};

const NOTIFIER = systemActor('notification');
const QUIET_REFUSALS = new Set(['person_in_control', 'opted_out', 'no_address']);
const ENDED: readonly string[] = ENDED_JOB_STAGES;

export type PicksCustomerNoticeResult =
  | SendResult
  | { outcome: 'skipped'; reason: 'not_current' | 'providers_unconfigured' };

export async function sendPicksCustomerNotice(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null },
): Promise<PicksCustomerNoticeResult> {
  const key = `customer.picks.${input.kind}:${input.subjectId}`;
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ customerPartyId: schema.jobs.customerPartyId, stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job || ENDED.includes(job.stage)) return null;
    return {
      customerPartyId: job.customerPartyId,
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    };
  });
  if (!prepared) return { outcome: 'skipped', reason: 'not_current' };
  const hold = (refusal: string) =>
    withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: input.jobId,
        key,
        refusal: `picks_${input.kind}_${refusal}`,
        by: NOTIFIER,
        ...(deps.now ? { at: deps.now() } : {}),
      }),
    );
  if (!deps.providers) {
    await hold('providers_unconfigured');
    return { outcome: 'skipped', reason: 'providers_unconfigured' };
  }
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.notification',
      preparedThrough: prepared.preparedThrough,
      approver: NOTIFIER,
      toPartyId: prepared.customerPartyId,
      channel: 'whatsapp',
      body: PICKS_CUSTOMER_WORDS[input.kind],
      jobId: input.jobId,
      idempotencyKey: key,
    },
    { ...deps, providers: deps.providers },
  );
  if (result.outcome === 'refused' && !QUIET_REFUSALS.has(result.reason)) await hold(result.reason);
  return result;
}
