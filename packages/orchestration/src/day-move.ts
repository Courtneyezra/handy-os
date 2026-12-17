/**
 * `booking.day_move`: a booked date that cannot stand, or a customer asking to move it, sends her
 * the date picker by itself (ruling 252, the founder's decision of 18 Nov 2026), not a card for Ben.
 *
 *   date_clash       his diary shut a booked day: the system asks her to choose another day, as Ben's
 *                    "Move this job" does, with no fee (`askForAnotherDayAutomatically`), and sends the
 *                    link (`sendDayMoveLink`)
 *   booking_change   she asked to move it: she is sent her quote page's own picker, where the late fee
 *                    applies inside the free hours (`sendDateChangeLink`)
 *
 * Either way the handyman is told the link has gone (`day_move_sent`); he hears the new day when she
 * picks it. Ben has the card only when no link can be made (the job is not booked ahead, was not paid
 * online, or is being passed to another handyman; no public origin or no channel), raised as before
 * (`date_clash`, `booking_change`), or when the link was refused, as the send's own `message_unsent`.
 * A booking still held while she pays is left: its payment books it and finds the shut day itself. A
 * day held for a paid job nobody has claimed moves to another diary that can take it
 * (`rehomeClaimHold`), and she hears nothing; where none can, the job is Ben's as paid with no date.
 */
import {
  handymanOf,
  nudgeHandyman,
  originOf,
  sendDateChangeLink,
  sendDayMoveLink,
  type GateDeps,
  type SendResult,
} from '@handy-os/comms';
import { quoteLinkPath, systemActor, type QueueJobPayload } from '@handy-os/contracts';
import {
  isTenantsRepair,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseBookingChange, raiseDateClash } from '@handy-os/desk';
import { loadPaidCheckout } from '@handy-os/money';
import { isJobOpen } from './assignments';
import { askForAnotherDayAutomatically, JobMoveRefusedError } from './job-move';
import { handOnShutDay, lockJob, rehomeClaimHold } from './picks';
import { createQuoteLink, loadQuoteForJob } from '@handy-os/quoting';
import { BookingNotConfirmedError, dateChangePicker, loadJobBooking } from '@handy-os/scheduling';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';

const DAY_MOVE = systemActor('day_move');

export type DayMoveOutcome =
  | { outcome: 'sent'; send: SendResult }
  | { outcome: 'not_sent'; send: SendResult }
  | { outcome: 'carded'; reason: string }
  | {
      outcome: 'skipped';
      reason: 'not_this_booking' | 'awaiting_payment' | 'hold_moved' | 'handed_on' | 'no_job' | 'job_over';
    };

type Prepared =
  | { skip: 'not_this_booking' | 'awaiting_payment' | 'hold_moved' | 'handed_on' | 'no_job' | 'job_over' }
  | { carded: string }
  | { customerPartyId: string; url: string; bookingId: string; round: number | null };

const { conversations, jobs, turns } = schema;

/** The link to the quote page's date picker: the public origin, or the app's own. */
export async function pickerUrl(
  scope: BusinessScope,
  token: string,
  webBaseUrl?: string,
): Promise<string | null> {
  const origin = webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
  return origin ? `${origin}${quoteLinkPath(token)}#change-date` : null;
}

export async function runDayMove(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.day_move'>,
  deps: { gate: GateDeps | null; webBaseUrl?: string; now: Date },
): Promise<DayMoveOutcome> {
  const { now } = deps;
  const prepared: Prepared = await withBusiness(db, context, async (scope) => {
    // Locked as the desk's cancel locks it (`lockJobRow`), so a move is prepared either before the
    // cancel, which then clears it, or after it, when the job is over.
    const [job] = await scope.tx
      .select({
        customerPartyId: jobs.customerPartyId,
        tenantPicksAt: jobs.tenantPicksAt,
        stage: jobs.stage,
        closedAt: jobs.closedAt,
      })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, work.jobId)))
      .for('no key update');
    if (!job) return { skip: 'no_job' };
    // A job cancelled or finished since this was queued has no day to move, and nobody to ask.
    if (!isJobOpen(job)) return { skip: 'job_over' };
    const booking = await loadJobBooking(scope, work.jobId);
    if (work.reason === 'date_clash') {
      if (booking && booking.id === work.subjectId && booking.status === 'held') {
        const held = await rehomeClaimHold(scope, work.jobId, now);
        if (held === 'undated') return { carded: 'paid_without_date' };
        return { skip: held === 'moved' ? 'hold_moved' : 'awaiting_payment' };
      }
      if (!booking || booking.id !== work.subjectId) return { skip: 'not_this_booking' };
    }
    const card = async (why: string): Promise<Prepared> => {
      if (work.reason === 'date_clash')
        await raiseDateClash(scope, { jobId: work.jobId, bookingId: work.subjectId, by: DAY_MOVE, at: now });
      else {
        const [turn] = await scope.tx
          .select({ conversationId: turns.conversationId })
          .from(turns)
          .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, work.subjectId)));
        if (turn)
          await raiseBookingChange(scope, {
            conversationId: turn.conversationId,
            jobId: work.jobId,
            by: DAY_MOVE,
            at: now,
          });
      }
      return { carded: why };
    };
    // The packer first tries to keep her day with another handyman, a tenant's repair included: only
    // if nobody can does she get the picker, or Ben the tenant's day.
    if (work.reason === 'date_clash') {
      await lockJob(scope, work.jobId);
      const cover = await handOnShutDay(scope, work.jobId, now);
      if (cover.kind !== 'none') return { skip: 'handed_on' };
    }
    // The date picker is on the landlord's quote page: where the day is the tenant's, Ben arranges it.
    // A landlord's own job whose day they picked stays theirs to move, though its tenant is noted.
    const [asker] =
      work.reason === 'date_clash'
        ? []
        : await scope.tx
            .select({ partyId: conversations.partyId })
            .from(turns)
            .innerJoin(
              conversations,
              and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
            )
            .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, work.subjectId)));
    if (job.tenantPicksAt || (await isTenantsRepair(scope, work.jobId, asker?.partyId)))
      return card('tenants_repair');
    if (!deps.gate) return card('notices_not_configured');
    if (work.reason === 'date_clash') {
      try {
        const asked = await askForAnotherDayAutomatically(
          scope,
          { jobId: work.jobId, reason: 'handyman_notice', by: DAY_MOVE },
          now,
        );
        const url = await pickerUrl(scope, asked.token, deps.webBaseUrl);
        if (!url) return card('no_public_origin');
        return {
          customerPartyId: asked.customerPartyId,
          url,
          bookingId: asked.bookingId,
          round: asked.round,
        };
      } catch (error) {
        if (error instanceof JobMoveRefusedError) return card(error.reason);
        throw error;
      }
    }
    // Her own move: the page's picker, which stands only for a booking ahead that was paid online.
    if (!booking || !(await loadPaidCheckout(scope, work.jobId))) return card('not_paid_online');
    try {
      await dateChangePicker(scope, work.jobId, now);
    } catch (error) {
      if (error instanceof BookingNotConfirmedError) return card('not_booked');
      throw error;
    }
    const quote = await loadQuoteForJob(scope, work.jobId);
    if (!quote) return card('not_paid_online');
    const link = await createQuoteLink(scope, { quoteId: quote.quoteId, by: DAY_MOVE });
    const url = await pickerUrl(scope, link.token, deps.webBaseUrl);
    if (!url) return card('no_public_origin');
    return { customerPartyId: job.customerPartyId, url, bookingId: booking.id, round: null };
  });
  if ('skip' in prepared) return { outcome: 'skipped', reason: prepared.skip };
  if ('carded' in prepared) return { outcome: 'carded', reason: prepared.carded };

  const gate = { ...deps.gate!, now: () => now };
  const send =
    prepared.round === null
      ? await sendDateChangeLink(
          db,
          context,
          {
            jobId: work.jobId,
            customerPartyId: prepared.customerPartyId,
            url: prepared.url,
            turnId: work.subjectId,
          },
          gate,
        )
      : await sendDayMoveLink(
          db,
          context,
          {
            jobId: work.jobId,
            bookingId: prepared.bookingId,
            customerPartyId: prepared.customerPartyId,
            url: prepared.url,
            round: prepared.round,
          },
          gate,
        );
  if (send.outcome !== 'sent') return { outcome: 'not_sent', send };
  // He hears the link has gone, once for this ask.
  await withBusiness(db, context, async (scope) => {
    const handyman = await handymanOf(scope, work.jobId);
    if (handyman)
      await nudgeHandyman(
        scope,
        {
          jobId: work.jobId,
          contractorPartyId: handyman,
          kind: 'day_move_sent',
          subjectId: randomUUID(),
          key: `day_move:${work.reason}:${work.subjectId}:${prepared.round ?? 0}`,
        },
        now,
      );
  });
  return { outcome: 'sent', send };
}
