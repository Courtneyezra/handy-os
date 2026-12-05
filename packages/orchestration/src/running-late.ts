/**
 * "Running late": one tap, and each of today's customers it reaches is told once.
 *
 * The tap records how late and queues one notice per customer (`booking.late_notice`); the same tap
 * again adds nothing, and a different one replaces what an earlier one has not yet sent. A visit that
 * still fits his day is told its new arrival time. One that does not is asked for another day with no
 * fee (`askForAnotherDayAutomatically`); where no date picker can be offered, the customer is still
 * told and Ben has a card. Which visits fit is scheduling's `lateDay`.
 */
import { nudgeHandyman, sendInSlots, slotKey, type GateDeps, type SendResult } from '@handy-os/comms';
import { partyActor, systemActor, type QueueJobPayload, type RunningLateMinutes } from '@handy-os/contracts';
import { appendEvent, enqueueJob, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { raiseLateNoDay, raiseMessageUnsent } from '@handy-os/desk';
import {
  bookedVisit,
  lastLateReport,
  lateDay,
  lateMoveWords,
  lateNoDayWords,
  lockDiary,
  sendRunningLateNotice,
  sendVisitWords,
  ukDay,
  type Visit,
} from '@handy-os/scheduling';
import { randomUUID } from 'node:crypto';
import { pickerUrl } from './day-move';
import { askForAnotherDayAutomatically, JobMoveRefusedError } from './job-move';
import { assignedJob, JobCommandError, lockJob, requireBooked } from './job-progress';

const RUNNING_LATE = systemActor('running_late');

/** How many keyed tries one customer's notice can take; more than its queue job is given. */
const SLOTS = 4;

export async function reportRunningLate(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; minutes: RunningLateMinutes },
  now: Date = new Date(),
): Promise<{ told: number; toMove: number }> {
  const { jobId, byPartyId, minutes } = input;
  return withBusiness(db, context, async (scope) => {
    await lockJob(scope, jobId);
    const job = await assignedJob(scope, byPartyId, jobId, 'jobs.report_progress');
    requireBooked(job);
    // Held until the commit, so two taps cannot take the same round.
    await lockDiary(scope, byPartyId);
    const day = ukDay(now);
    const visits = await lateDay(scope, { contractorPartyId: byPartyId, jobId, lateMinutes: minutes }, now);
    if (visits.length === 0) throw new JobCommandError('not_booked');
    const last = await lastLateReport(scope, byPartyId, day);
    const repeat = last?.jobId === jobId && last.minutes === minutes;
    const round = repeat ? last.round : (last?.round ?? 0) + 1;
    if (!repeat)
      await appendEvent(scope, {
        type: 'job.running_late',
        actor: partyActor(byPartyId),
        subjectId: jobId,
        payload: { day, minutes, round, later: visits.length - 1 },
        idempotencyKey: `job.running_late:${byPartyId}:${day}:${round}`,
        occurredAt: now,
        jobId,
        partyId: byPartyId,
      });
    const waiting = visits.filter((visit) => !visit.arrived);
    for (const visit of waiting)
      await enqueueJob(
        scope,
        {
          type: 'booking.late_notice',
          payload: {
            jobId: visit.jobId,
            bookingId: visit.bookingId,
            handymanPartyId: byPartyId,
            day,
            round,
            lateMinutes: minutes,
            shiftMinutes: visit.shiftMinutes,
            fits: visit.fits,
          },
          dedupeKey: `booking.late_notice:${visit.jobId}:${day}:${round}`,
        },
        now,
      );
    return {
      told: waiting.filter((visit) => visit.fits).length,
      toMove: waiting.filter((visit) => !visit.fits).length,
    };
  });
}

export type LateNoticeOutcome = 'sent' | 'skipped' | 'refused' | 'retry' | 'exhausted';

interface Prepared {
  visit: Visit;
  /** Null when the new arrival time is what is sent. */
  words: { body: string; picker: boolean } | null;
  key: string;
}

export async function sendLateNotice(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.late_notice'>,
  deps: { gate: GateDeps; webBaseUrl?: string; now: Date },
): Promise<LateNoticeOutcome> {
  const { now } = deps;
  const base = `booking.late_notice:${work.jobId}:${work.day}:${work.round}`;
  const prepared = await withBusiness(db, context, async (scope): Promise<Prepared | null> => {
    if (work.day !== ukDay(now)) return null;
    if ((await lastLateReport(scope, work.handymanPartyId, work.day))?.round !== work.round) return null;
    const [standing] = await lateDay(
      scope,
      { contractorPartyId: work.handymanPartyId, jobId: work.jobId, lateMinutes: work.lateMinutes },
      now,
    );
    if (!standing || standing.arrived || standing.bookingId !== work.bookingId) return null;
    const visit = await bookedVisit(scope, work.bookingId, work.day);
    if (!visit) return null;
    if (work.fits) return { visit, words: null, key: base };
    // A later visit for extra work has no picker of its own.
    // The date picker is on the quote page, which is the landlord's: a tenant's repair is Ben's to move.
    if (standing.booked && !visit.tenantsRepair) {
      try {
        const asked = await askForAnotherDayAutomatically(
          scope,
          { jobId: work.jobId, reason: 'running_late', by: RUNNING_LATE },
          now,
        );
        const url = await pickerUrl(scope, asked.token, deps.webBaseUrl);
        if (url)
          return {
            visit,
            words: { body: lateMoveWords(visit.handymanName, work.lateMinutes, url), picker: true },
            key: base,
          };
      } catch (error) {
        if (!(error instanceof JobMoveRefusedError)) throw error;
      }
    }
    await raiseLateNoDay(scope, {
      jobId: work.jobId,
      bookingId: work.bookingId,
      day: work.day,
      by: RUNNING_LATE,
      at: now,
    });
    return {
      visit,
      words: { body: lateNoDayWords(visit.handymanName, work.lateMinutes), picker: false },
      key: `${base}:no_day`,
    };
  });
  if (!prepared) return 'skipped';

  const { visit, words, key } = prepared;
  const gate = { ...deps.gate, now: () => now };
  let last: SendResult | null = null;
  const outcome = await sendInSlots(SLOTS, async (slot) => {
    const send = words
      ? await sendVisitWords(db, context, visit, words.body, slotKey(key, slot), gate)
      : await sendRunningLateNotice(db, context, visit, work, slotKey(key, slot), gate);
    last = send;
    return send;
  });
  const refusal = last as SendResult | null;
  if (outcome === 'refused' && refusal?.outcome === 'refused' && refusal.reason !== 'opted_out')
    await withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: work.jobId,
        key,
        refusal: `running_late_${refusal.reason}`,
        by: RUNNING_LATE,
        at: now,
      }),
    );
  if (outcome === 'sent' && words?.picker)
    await withBusiness(db, context, (scope) =>
      nudgeHandyman(
        scope,
        {
          jobId: work.jobId,
          contractorPartyId: work.handymanPartyId,
          kind: 'day_move_sent',
          subjectId: randomUUID(),
          key: `day_move:running_late:${key}`,
        },
        now,
      ),
    );
  return outcome;
}
