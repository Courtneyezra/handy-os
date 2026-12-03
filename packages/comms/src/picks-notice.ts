/**
 * What the customer is told by customer picks (@handy-os/orchestration `picks.ts`), in the
 * business's "we" voice, through the one outbound gate as `system.notification` on WhatsApp:
 *
 *   booked_instant  they booked Handy's price as the first available handyman, paid, and the job
 *                   went up to claim: booked, and we tell them who is coming once one of our
 *                   handymen takes it. No name, no figure. Read when it goes: with a handyman
 *                   holding the job by then, it says booked and paid and promises nothing more. A
 *                   payment that books a handyman queues none: the booking's dated confirmation
 *                   tells them.
 *
 * A notice about handymen's own prices (`prices_coming`, `offer_arrived`, `offers_roundup`), queued
 * before those were retired, sends nothing. Once their window has shut the gate holds the notice for
 * Ben (`message_unsent`), who tells them themselves. Run twice, it sends once.
 *
 * The handyman's name, once one holds the job, is `customer.handyman_assigned`'s message.
 */
import { systemActor, type PicksCustomerNoticeKind } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { raiseMessageUnsent } from '@handy-os/desk';
import { and, eq, isNull } from 'drizzle-orm';
import { carriesCustomerWords } from './approved-templates';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { customerInputSequence } from './inbound-currentness';
import { ENDED_JOB_STAGES } from './live-jobs';

export type { PicksCustomerNoticeKind };

/** `booked_instant`, while no handyman holds the job yet. */
export const PICKS_CUSTOMER_WORDS = {
  booked_instant:
    "You're booked and paid. We'll tell you who's coming as soon as one of our handymen takes the job.",
} as const satisfies Partial<Record<PicksCustomerNoticeKind, string>>;

/** `booked_instant` once a handyman holds the job: who is coming is no longer ours to promise. */
export const BOOKED_WITH_A_HANDYMAN_WORDS = "You're booked and paid.";

/** How the customer's messages around the quote are signed. */
export const CUSTOMER_SIGN_OFF = 'Handy Services';

/**
 * A job's title as a customer message names it ("your *boiler service*"), or null when it has none
 * or it reads as a message rather than a title. Its first letter is lower case, unless the first
 * word is an abbreviation ("TV bracket").
 */
export function jobTopic(title: string | null | undefined): string | null {
  const trimmed = (title ?? '').trim().replace(/\s+/g, ' ');
  if (!trimmed || carriesCustomerWords(trimmed, new Set())) return null;
  const first = trimmed.split(' ')[0]!;
  return first.length > 1 && first === first.toUpperCase()
    ? trimmed
    : trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

const NOTIFIER = systemActor('notification');
const QUIET_REFUSALS = new Set(['person_in_control', 'opted_out', 'no_address']);
const ENDED: readonly string[] = ENDED_JOB_STAGES;

/** The gate's key: one a claim. */
export const picksNoticeKey = (input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string }) =>
  `customer.picks.${input.kind}:${input.subjectId}`;

export type PicksCustomerNoticeResult =
  SendResult | { outcome: 'skipped'; reason: 'not_current' | 'providers_unconfigured' };

/** Whether a handyman already holds the job. */
async function heldByAHandyman(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [lead] = await scope.tx
    .select({ id: schema.assignments.id })
    .from(schema.assignments)
    .where(
      and(
        eq(schema.assignments.businessId, scope.businessId),
        eq(schema.assignments.jobId, jobId),
        eq(schema.assignments.role, 'lead'),
        isNull(schema.assignments.releasedAt),
      ),
    );
  return Boolean(lead);
}

export async function sendPicksCustomerNotice(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null },
): Promise<PicksCustomerNoticeResult> {
  if (input.kind !== 'booked_instant') return { outcome: 'skipped', reason: 'not_current' };
  const key = picksNoticeKey(input);
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ customerPartyId: schema.jobs.customerPartyId, stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job || ENDED.includes(job.stage)) return null;
    return {
      customerPartyId: job.customerPartyId,
      body: (await heldByAHandyman(scope, input.jobId))
        ? BOOKED_WITH_A_HANDYMAN_WORDS
        : PICKS_CUSTOMER_WORDS.booked_instant,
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
      body: prepared.body,
      jobId: input.jobId,
      idempotencyKey: key,
    },
    { ...deps, providers: deps.providers },
  );
  if (result.outcome === 'refused' && !QUIET_REFUSALS.has(result.reason)) await hold(result.reason);
  return result;
}
