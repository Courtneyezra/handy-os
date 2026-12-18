/**
 * "Running late": one tap, and each of today's customers and tenants it reaches is told once.
 *
 * The tap records how late and queues one notice per visit (`booking.late_notice`, or
 * `home_visit.late_notice` for a landlord's home visit); the same tap again adds nothing, and a
 * different one replaces what an earlier one has not yet sent. A visit that still fits his day is
 * told its new arrival time. One that does not is asked for another day with no
 * fee (`askForAnotherDayAutomatically`); where no date picker can be offered, the customer is still
 * told and Ben has a card. A home visit has no picker: its tenants are told, and where it does not
 * fit Ben has a card. Which visits fit is scheduling's `lateDay`.
 */
import { nudgeHandyman, sendInSlots, slotKey, type GateDeps, type SendResult } from '@handy-os/comms';
import {
  greetingFirstName,
  partyActor,
  queueMaxAttempts,
  systemActor,
  type QueueJobPayload,
  type RunningLateMinutes,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type Database,
} from '@handy-os/db';
import { raiseLateNoDay, raiseLateVisit, raiseMessageUnsent } from '@handy-os/desk';
import {
  bookedVisit,
  homeVisitById,
  HomeVisitNotFoundError,
  HomeVisitRefused,
  lastLateReport,
  lateDay,
  lateMoveWords,
  lateNoDayWords,
  lockDiary,
  lockHomeVisit,
  sendHomeVisitLate,
  sendRunningLateNotice,
  sendVisitWords,
  ukDay,
  type LateFrom,
  type Visit,
} from '@handy-os/scheduling';
import { lockJobQuoteLinks } from '@handy-os/quoting';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { isJobOpen, lockJobRow } from './assignments';
import { pickerUrl } from './day-move';
import { askForAnotherDayAutomatically, JobMoveRefusedError } from './job-move';
import { assignedJob, JobCommandError, lockJob, requireBooked } from './job-progress';

const RUNNING_LATE = systemActor('running_late');

const { parties, tenancies } = schema;

/** How many keyed tries one customer's notice can take: one for each try of its job. */
const SLOTS = queueMaxAttempts('booking.late_notice');
/** How many keyed tries one tenant's notice of a late home visit can take: one for each try of its job. */
const HOME_VISIT_LATE_SLOTS = queueMaxAttempts('home_visit.late_notice');

export async function reportRunningLate(
  db: Database,
  context: BusinessContext,
  input: { byPartyId: string; minutes: RunningLateMinutes } & LateFrom,
  now: Date = new Date(),
): Promise<{ told: number; toMove: number }> {
  const { byPartyId, minutes, jobId, visitId } = input;
  return withBusiness(db, context, async (scope) => {
    if (visitId !== undefined) {
      const home = await lockHomeVisit(scope, visitId);
      if (home.contractorPartyId !== byPartyId) throw new HomeVisitNotFoundError();
      if (home.status !== 'booked') throw new HomeVisitRefused('not_open');
      if (home.day !== ukDay(now)) throw new HomeVisitRefused('not_the_day');
    } else {
      await lockJob(scope, jobId);
      requireBooked(await assignedJob(scope, byPartyId, jobId, 'jobs.report_progress'));
    }
    // Held until the commit, so two taps cannot take the same round.
    await lockDiary(scope, byPartyId);
    const day = ukDay(now);
    const from: LateFrom = visitId !== undefined ? { visitId } : { jobId };
    const visits = await lateDay(scope, { contractorPartyId: byPartyId, ...from, lateMinutes: minutes }, now);
    if (visits.length === 0) throw new JobCommandError('not_booked');
    const last = await lastLateReport(scope, byPartyId, day);
    const repeat = last?.fromId === (visitId ?? jobId) && last.minutes === minutes;
    const round = repeat ? last.round : (last?.round ?? 0) + 1;
    if (!repeat) {
      const said = {
        actor: partyActor(byPartyId),
        payload: { day, minutes, round, later: visits.length - 1 },
        occurredAt: now,
        partyId: byPartyId,
      };
      const key = `${byPartyId}:${day}:${round}`;
      if (visitId !== undefined)
        await appendEvent(scope, {
          ...said,
          type: 'home_visit.running_late',
          subjectId: visitId,
          idempotencyKey: `home_visit.running_late:${key}`,
        });
      else
        await appendEvent(scope, {
          ...said,
          type: 'job.running_late',
          subjectId: jobId,
          jobId,
          idempotencyKey: `job.running_late:${key}`,
        });
    }
    const waiting = visits.filter((visit) => !visit.arrived);
    for (const visit of waiting) {
      const late = {
        handymanPartyId: byPartyId,
        day,
        round,
        lateMinutes: minutes,
        shiftMinutes: visit.shiftMinutes,
        fits: visit.fits,
      };
      if (visit.visitId !== undefined)
        await enqueueJob(
          scope,
          {
            type: 'home_visit.late_notice',
            payload: { visitId: visit.visitId, ...late },
            dedupeKey: `home_visit.late_notice:${visit.visitId}:${day}:${round}`,
          },
          now,
        );
      else
        await enqueueJob(
          scope,
          {
            type: 'booking.late_notice',
            payload: { jobId: visit.jobId, bookingId: visit.bookingId, ...late },
            dedupeKey: `booking.late_notice:${visit.jobId}:${day}:${round}`,
          },
          now,
        );
    }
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
    // The repair record and links come before the job, the order a date move and the gate take them:
    // the picker below issues a link, which another send may be holding while it waits for this job.
    await lockJobQuoteLinks(scope, work.jobId);
    // The job next, as the desk's cancel locks it: a cancel that lands first has released the visit,
    // and nobody is told of a visit that is off or asked to pick another day for it.
    if (!isJobOpen(await lockJobRow(scope, work.jobId))) return null;
    const [standing] = await lateDay(
      scope,
      { contractorPartyId: work.handymanPartyId, jobId: work.jobId, lateMinutes: work.lateMinutes },
      now,
    );
    if (!standing?.jobId || standing.arrived || standing.bookingId !== work.bookingId) return null;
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
  const outcome = await sendInSlots(
    SLOTS,
    async (slot) => {
      const send = words
        ? await sendVisitWords(db, context, visit, words.body, slotKey(key, slot), gate)
        : await sendRunningLateNotice(db, context, visit, work, slotKey(key, slot), gate);
      last = send;
      return send;
    },
    { everyTry: true },
  );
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

/**
 * Text each tenant of a home visit that he is running late. Where it no longer fits, Ben has a card
 * whether or not anyone lives there.
 */
export async function sendHomeVisitLateNotice(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'home_visit.late_notice'>,
  deps: { gate: GateDeps; now: Date },
): Promise<LateNoticeOutcome> {
  const { now } = deps;
  const prepared = await withBusiness(db, context, async (scope) => {
    if (work.day !== ukDay(now)) return null;
    if ((await lastLateReport(scope, work.handymanPartyId, work.day))?.round !== work.round) return null;
    const [standing] = await lateDay(
      scope,
      { contractorPartyId: work.handymanPartyId, visitId: work.visitId, lateMinutes: work.lateMinutes },
      now,
    );
    if (!standing?.visitId || standing.arrived) return null;
    const home = await homeVisitById(scope, work.visitId);
    if (!home) return null;
    const [handyman] = await scope.tx
      .select({ name: parties.displayName, erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, work.handymanPartyId)));
    const living = await scope.tx
      .select({ tenancyId: tenancies.id, partyId: tenancies.tenantPartyId, givenName: tenancies.givenName })
      .from(tenancies)
      .where(
        and(
          eq(tenancies.businessId, scope.businessId),
          eq(tenancies.propertyId, home.propertyId),
          isNull(tenancies.endedAt),
          isNull(tenancies.redactedAt),
        ),
      )
      .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
    if (!work.fits)
      await raiseLateVisit(scope, {
        visitId: work.visitId,
        day: work.day,
        why: 'no_fit',
        by: RUNNING_LATE,
        at: now,
      });
    return {
      slot: standing.slot,
      handymanName: (handyman && !handyman.erasedAt && greetingFirstName(handyman.name)) || 'our handyman',
      living,
    };
  });
  if (!prepared) return 'skipped';

  const gate = { ...deps.gate, now: () => now };
  const outcomes: LateNoticeOutcome[] = [];
  for (const tenancy of prepared.living) {
    const key = `home_visit.late_notice:${work.visitId}:${work.day}:${work.round}:${tenancy.tenancyId}`;
    let last: SendResult | null = null;
    const outcome = await sendInSlots(
      HOME_VISIT_LATE_SLOTS,
      async (slot) => {
        last = await sendHomeVisitLate(
          db,
          context,
          {
            ...work,
            slot: prepared.slot,
            handymanName: prepared.handymanName,
            toPartyId: tenancy.partyId,
            givenName: tenancy.givenName,
            key: slotKey(key, slot),
          },
          gate,
        );
        return last;
      },
      { everyTry: true },
    );
    const refusal = last as SendResult | null;
    if (outcome === 'refused' && refusal?.outcome === 'refused' && refusal.reason !== 'opted_out')
      await withBusiness(db, context, (scope) =>
        raiseLateVisit(scope, {
          visitId: work.visitId,
          day: work.day,
          why: 'untold',
          by: RUNNING_LATE,
          at: now,
        }),
      );
    outcomes.push(outcome);
  }
  // One tenant still owed brings the whole notice round again; those told answer from the record.
  return (
    (['retry', 'exhausted', 'refused', 'sent'] as const).find((outcome) => outcomes.includes(outcome)) ??
    'skipped'
  );
}
