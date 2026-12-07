/**
 * The customer hears the handyman's name when he takes her job (ruling 276): one short message in
 * the business's "we" voice (ruling 269), once for each assignment, whether he accepted the offer or
 * Ben placed the job with him.
 *
 * It leaves through the one outbound gate as `system.notification`, on WhatsApp only: he "will be
 * in touch shortly", with his texts and calls coming from the job's masked number. Inside her 24-hour window
 * it goes as free text; once the window has shut it goes as the proposed utility template
 * `handyman_assigned_v1`, which sends only once it is approved and configured.
 *
 * A BOOKED JOB THE DESK MOVED. When the handyman before him was taken off a booked job by the desk
 * (released as `moved`), she is told plainly that her handyman has changed: "Your handyman is now
 * {name}." The day and the price are the same, so nothing else is said. That sentence has no approved
 * template, so once her window has shut it is not sent as anything else: it is held for Ben
 * (`handyman_changed_window_shut`), who tells her himself.
 *
 *   Nothing is sent     the assignment was released or the job has ended; Ben has taken her over
 *                       (he is speaking for us); she has opted out; she has no phone number. The
 *                       gate records its own refusals.
 *   No name, no notice  a handyman with no first name on record, or whose personal data was erased,
 *                       is never stood in for ("there", "the handyman"): the skip is recorded on
 *                       the assignment.
 *   Unapproved template a shut window is a quiet recorded skip shown on the ops console, never a card.
 *   Held for Ben        no channel provider or another refusal raises a message-unsent card. A delivery the provider did not
 *                       take is raised by the gate itself.
 */
import { systemActor } from '@handy-os/contracts';
import {
  jobContactPartyId,
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { firstNameOf, raiseMessageUnsent } from '@handy-os/desk';
import { and, eq, ne } from 'drizzle-orm';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { customerInputSequence } from './inbound-currentness';
import { ENDED_JOB_STAGES } from './live-jobs';

export const HANDYMAN_ASSIGNED_TEMPLATE = 'handyman_assigned_v1';

/** The words, with his first name in them. The template's copy is the same sentence. */
export const handymanAssignedWords = (firstName: string): string =>
  `Good news, ${firstName}'s taking your job and will be in touch shortly.`;

/** The words when the desk moved her booked job to him: the captain's own, with his first name. */
export const handymanChangedWords = (firstName: string): string => `Your handyman is now ${firstName}.`;

const NOTIFIER = systemActor('notification');

/** Refusals that mean the notice should not go, rather than that it failed to. */
const QUIET_REFUSALS = new Set(['person_in_control', 'opted_out', 'no_address']);

export type HandymanAssignedResult =
  | SendResult
  | {
      outcome: 'skipped';
      reason: 'not_current' | 'no_first_name' | 'handyman_erased' | 'providers_unconfigured';
    };

const { assignments, jobs, parties } = schema;

const ENDED: readonly string[] = ENDED_JOB_STAGES;

/** The assignment while it still stands: lead, not released, on a job that has not ended. */
async function standingAssignment(scope: BusinessScope, assignmentId: string) {
  const [row] = await scope.tx
    .select({
      jobId: assignments.jobId,
      contractorPartyId: assignments.contractorPartyId,
      customerPartyId: jobContactPartyId,
      stage: jobs.stage,
      role: assignments.role,
      releasedAt: assignments.releasedAt,
    })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(and(eq(assignments.businessId, scope.businessId), eq(assignments.id, assignmentId)));
  if (!row || row.role !== 'lead' || row.releasedAt || ENDED.includes(row.stage)) return null;
  // The desk took another handyman off this booked job before him: she is hearing of a change.
  const [moved] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, row.jobId),
        eq(assignments.role, 'lead'),
        eq(assignments.releasedReason, 'moved'),
        ne(assignments.id, assignmentId),
      ),
    )
    .limit(1);
  return { ...row, changed: !!moved };
}

class AssignmentNoLongerStandsError extends Error {
  override name = 'AssignmentNoLongerStandsError';
}

/**
 * Tell the customer who is taking her job. The read happens first; each send is the gate's own
 * transaction, so this is never nested inside a caller's `withBusiness`. Run twice, it sends once.
 */
export async function notifyCustomerOfHandyman(
  db: Database,
  context: BusinessContext,
  assignmentId: string,
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null },
): Promise<HandymanAssignedResult> {
  const key = `customer.handyman_assigned:${assignmentId}`;
  type Prepared =
    | { skip: 'not_current' | 'no_first_name' | 'handyman_erased' }
    | {
        jobId: string;
        customerPartyId: string;
        firstName: string;
        preparedThrough: number;
        /** The desk moved her booked job to him: she is told her handyman has changed. */
        changed: boolean;
      };
  const prepared = await withBusiness(db, context, async (scope): Promise<Prepared> => {
    const standing = await standingAssignment(scope, assignmentId);
    if (!standing) return { skip: 'not_current' };
    const [handyman] = await scope.tx
      .select({ name: parties.displayName, erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, standing.contractorPartyId)));
    const firstName = handyman && !handyman.erasedAt ? firstNameOf(handyman.name) : null;
    if (!firstName) {
      const reason = handyman?.erasedAt ? 'handyman_erased' : 'no_first_name';
      await appendEvent(scope, {
        type: 'assignment.customer_notice_skipped',
        actor: NOTIFIER,
        subjectId: assignmentId,
        payload: { jobId: standing.jobId, reason },
        idempotencyKey: `assignment.customer_notice_skipped:${assignmentId}`,
        ...(deps.now ? { occurredAt: deps.now() } : {}),
        jobId: standing.jobId,
        partyId: standing.contractorPartyId,
      });
      return { skip: reason };
    }
    return {
      jobId: standing.jobId,
      customerPartyId: standing.customerPartyId,
      firstName,
      preparedThrough: await customerInputSequence(scope, standing.customerPartyId),
      changed: standing.changed,
    };
  });
  if ('skip' in prepared) return { outcome: 'skipped', reason: prepared.skip };

  const hold = (refusal: string) =>
    withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: prepared.jobId,
        key,
        refusal: `${prepared.changed ? 'handyman_changed' : 'handyman_assigned'}_${refusal}`,
        by: NOTIFIER,
        ...(deps.now ? { at: deps.now() } : {}),
      }),
    );
  if (!deps.providers) {
    await hold('providers_unconfigured');
    return { outcome: 'skipped', reason: 'providers_unconfigured' };
  }
  const gate: GateDeps = {
    ...deps,
    providers: deps.providers,
    // Released or ended between the read and the wire: nothing goes.
    assertCurrent: async (scope) => {
      await deps.assertCurrent?.(scope);
      if (!(await standingAssignment(scope, assignmentId))) throw new AssignmentNoLongerStandsError();
    },
  };
  const message = {
    sender: 'system.notification' as const,
    preparedThrough: prepared.preparedThrough,
    approver: NOTIFIER,
    toPartyId: prepared.customerPartyId,
    channel: 'whatsapp' as const,
    body: prepared.changed
      ? handymanChangedWords(prepared.firstName)
      : handymanAssignedWords(prepared.firstName),
    jobId: prepared.jobId,
  };
  let result: SendResult;
  try {
    result = await sendMessage(db, context, { ...message, idempotencyKey: key }, gate);
    // The change of handyman has no approved template: nothing stands in for it.
    if (result.outcome === 'refused' && result.reason === 'window_shut' && !prepared.changed)
      result = await sendMessage(
        db,
        context,
        {
          ...message,
          template: { id: HANDYMAN_ASSIGNED_TEMPLATE, variables: { '1': prepared.firstName } },
          idempotencyKey: `${key}:template`,
        },
        gate,
      );
  } catch (error) {
    if (error instanceof AssignmentNoLongerStandsError) return { outcome: 'skipped', reason: 'not_current' };
    throw error;
  }
  // The window is shut and the template not yet approved in Twilio: nothing can go, and that is
  // no card for Ben on each assignment (firstmate's call, 26 Oct 2026): a quiet decision, with the
  // template shown as awaiting approval on the ops console.
  // Her handyman changed on a booked job and she could not be told: that is Ben's to tell her.
  if (result.outcome === 'refused' && result.reason === 'window_shut' && prepared.changed) {
    await hold('window_shut');
    return result;
  }
  if (result.outcome === 'refused' && result.reason === 'window_shut') {
    await withBusiness(db, context, (scope) =>
      appendEvent(scope, {
        type: 'assignment.customer_notice_skipped',
        actor: NOTIFIER,
        subjectId: assignmentId,
        payload: { jobId: prepared.jobId, reason: 'template_not_approved' },
        idempotencyKey: `assignment.customer_notice_skipped:${assignmentId}`,
        ...(deps.now ? { occurredAt: deps.now() } : {}),
        jobId: prepared.jobId,
        partyId: prepared.customerPartyId,
      }),
    );
    return result;
  }
  if (result.outcome === 'refused' && !QUIET_REFUSALS.has(result.reason)) await hold(result.reason);
  return result;
}
