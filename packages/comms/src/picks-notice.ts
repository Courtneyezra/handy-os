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
 *   booked_flexible they paid for a flexible booking: booked, the day it will be done by, and that
 *                   we tell them the day before it. Read when it goes: once the job has its day, the
 *                   booking's own confirmation names it and this says booked and paid.
 *
 * On a tenant's repair the customer is the landlord, who is told the visit is arranged with the
 * tenant, and the tenant is told the landlord approved it, with no price and no link.
 *
 * A notice about handymen's own prices (`prices_coming`, `offer_arrived`, `offers_roundup`), queued
 * before those were retired, sends nothing. Once their window has shut the gate holds the notice for
 * Ben (`message_unsent`), who tells them themselves. Run twice, it sends once.
 *
 * The handyman's name, once one holds the job, is `customer.handyman_assigned`'s message.
 */
import {
  FLEXIBLE_DAY_NOTICE_HOURS,
  LANDLORD_BOOKED_PAID_WORDS,
  systemActor,
  TREE_WORK_SCOPE_KEY,
  type PicksCustomerNoticeKind,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { raiseMessageUnsent } from '@handy-os/desk';
import { and, eq, isNull } from 'drizzle-orm';
import { carriesCustomerWords } from './approved-templates';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { dayWords } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';
import { ENDED_JOB_STAGES } from './live-jobs';

export type { PicksCustomerNoticeKind };

/** `booked_instant`, while no handyman holds the job yet. */
export const PICKS_CUSTOMER_WORDS = {
  booked_instant:
    "You're booked and paid. We'll tell you who's coming as soon as one of our handymen takes the job.",
} as const satisfies Partial<Record<PicksCustomerNoticeKind, string>>;

/** `booked_flexible`, while the job waits for its day; `through` is the last day it will be done. */
export const bookedFlexibleWords = (through: string): string =>
  `You're booked and paid. We'll get your job done by ${dayWords(through)}, and tell you the day at least ${FLEXIBLE_DAY_NOTICE_HOURS} hours before.`;

/** Either, once a handyman holds the job: who is coming, and when, is no longer ours to promise. */
export const BOOKED_WITH_A_HANDYMAN_WORDS = "You're booked and paid.";

/** `booked_instant` on a tenant's repair, while no handyman holds the job: the landlord, then the tenant. */
export const LANDLORD_BOOKED_WORDS = LANDLORD_BOOKED_PAID_WORDS;
export const TENANT_APPROVED_WORDS =
  "Your landlord has approved the repair. We'll tell you who's coming as soon as one of our handymen takes the job.";

/** Paid tree work no team holds yet: Ben places a qualified tree team, so no handyman "takes" it and no day is promised. */
export const TREE_BOOKED_WORDS =
  "You're booked and paid. Our qualified tree team will confirm who is coming and the day.";
export const TREE_LANDLORD_BOOKED_WORDS =
  "You're booked and paid. Our qualified tree team will confirm who is coming and the day with your tenant.";
export const TREE_TENANT_APPROVED_WORDS =
  'Your landlord has approved the repair. Our qualified tree team will confirm who is coming and the day.';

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

/** What she is told, read as it goes. */
async function noticeWords(
  scope: BusinessScope,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
): Promise<string> {
  if (await heldByAHandyman(scope, input.jobId)) return BOOKED_WITH_A_HANDYMAN_WORDS;
  if (await isTreeWorkJob(scope, input.jobId)) return TREE_BOOKED_WORDS;
  if (input.kind !== 'booked_flexible') return PICKS_CUSTOMER_WORDS.booked_instant;
  const [claim] = await scope.tx
    .select({ through: schema.jobClaims.flexThrough })
    .from(schema.jobClaims)
    .where(and(eq(schema.jobClaims.businessId, scope.businessId), eq(schema.jobClaims.id, input.subjectId)));
  return claim?.through ? bookedFlexibleWords(claim.through) : BOOKED_WITH_A_HANDYMAN_WORDS;
}

async function isTreeWorkJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ scope: schema.jobs.scope })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  return (job?.scope as Record<string, unknown> | undefined)?.[TREE_WORK_SCOPE_KEY] === true;
}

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
  if (input.kind !== 'booked_instant' && input.kind !== 'booked_flexible')
    return { outcome: 'skipped', reason: 'not_current' };
  const key = picksNoticeKey(input);
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        customerPartyId: schema.jobs.customerPartyId,
        tenantPartyId: schema.jobs.tenantPartyId,
        stage: schema.jobs.stage,
      })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job || ENDED.includes(job.stage)) return null;
    return {
      partyId: job.customerPartyId,
      body: await noticeWords(scope, input),
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
      tenant: job.tenantPartyId && {
        partyId: job.tenantPartyId,
        preparedThrough: await customerInputSequence(scope, job.tenantPartyId),
      },
    };
  });
  if (!prepared) return { outcome: 'skipped', reason: 'not_current' };
  const hold = (sendKey: string, refusal: string) =>
    withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: input.jobId,
        key: sendKey,
        refusal: `picks_${input.kind}_${refusal}`,
        by: NOTIFIER,
        ...(deps.now ? { at: deps.now() } : {}),
      }),
    );
  if (!deps.providers) {
    await hold(key, 'providers_unconfigured');
    return { outcome: 'skipped', reason: 'providers_unconfigured' };
  }
  const providers = deps.providers;
  const tell = async (to: { partyId: string; preparedThrough: number }, body: string, sendKey: string) => {
    const result = await sendMessage(
      db,
      context,
      {
        sender: 'system.notification',
        preparedThrough: to.preparedThrough,
        approver: NOTIFIER,
        toPartyId: to.partyId,
        channel: 'whatsapp',
        body,
        jobId: input.jobId,
        idempotencyKey: sendKey,
      },
      { ...deps, providers },
    );
    if (result.outcome === 'refused' && !QUIET_REFUSALS.has(result.reason))
      await hold(sendKey, result.reason);
    return result;
  };
  // With a handyman holding the job, the booking's own confirmation is the tenant's news.
  const forTree = prepared.body === TREE_BOOKED_WORDS;
  if (prepared.tenant && (forTree || prepared.body === PICKS_CUSTOMER_WORDS.booked_instant)) {
    await tell(
      prepared.tenant,
      forTree ? TREE_TENANT_APPROVED_WORDS : TENANT_APPROVED_WORDS,
      `${key}:tenant`,
    );
    return tell(prepared, forTree ? TREE_LANDLORD_BOOKED_WORDS : LANDLORD_BOOKED_WORDS, key);
  }
  return tell(prepared, prepared.body, key);
}
