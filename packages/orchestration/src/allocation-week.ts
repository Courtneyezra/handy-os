/**
 * The founder's week of allocation (HAO-876, Part 1): the approved measures of the days worked in a
 * week, each with the jobs counted so a number can be opened, and the strategy that stood at the end of
 * that week, because a week under one strategy is not comparable with a week under another.
 *
 * Pay comes from the payout statements of the jobs. A handyman day counts toward a pay measure only
 * when every job of it has a statement; a measure with no such day is null, never an estimate.
 * Drive minutes need a priced route that is not recorded after the visit, so that measure is always null.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, inArray, isNotNull, lt, lte } from 'drizzle-orm';
import { readDayPlanSettings } from './settings';
import { jobsNobodyCouldTake } from './nobody-could-take';

const { bookings, jobClaims, payouts, settingVersions } = schema;
const DAY_MS = 24 * 3_600_000;
/** A lone visit this short or shorter is the small visit the plan's floor guards against: three hours. */
export const LONE_VISIT_MINUTES = 180;

export interface AllocationMeasure {
  key:
    | 'pay_per_handyman_day'
    | 'small_lone_visits'
    | 'drive_minutes'
    | 'days_to_first_date'
    | 'lowest_weekly_pay'
    | 'nobody_could_take'
    | 'handed_back';
  label: string;
  value: number | null;
  unit: 'pence' | 'days' | 'jobs' | 'minutes';
  jobIds: string[];
  /** Why the value is null or partial, in the founder's words. */
  note: string | null;
}

export interface AllocationWeek {
  /** The strategy standing at the end of the week; as_built when none was ever saved. */
  strategy: string;
  /** The £200 aim a full day's pay is read against, in pence. */
  aimPence: number;
  measures: AllocationMeasure[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const unique = (ids: string[]) => [...new Set(ids)];

async function strategyAt(scope: BusinessScope, end: Date): Promise<string> {
  const rows = await scope.tx
    .select({ value: settingVersions.value })
    .from(settingVersions)
    .where(
      and(
        eq(settingVersions.businessId, scope.businessId),
        eq(settingVersions.key, 'allocation.strategy'),
        lte(settingVersions.changedAt, end),
      ),
    )
    .orderBy(settingVersions.changedAt);
  const last = rows[rows.length - 1]?.value;
  return typeof last === 'string' ? last : 'as_built';
}

export async function allocationWeek(
  scope: BusinessScope,
  week: { start: Date; end: Date },
  now: Date,
): Promise<AllocationWeek> {
  const strategy = await strategyAt(scope, week.end);
  const { dayAimPence } = await readDayPlanSettings(scope);
  const startDay = week.start.toISOString().slice(0, 10);
  const endDay = week.end.toISOString().slice(0, 10);
  const worked = await scope.tx
    .select({
      jobId: bookings.jobId,
      partyId: bookings.contractorPartyId,
      firstDay: bookings.firstDay,
      minutes: bookings.minutes,
      confirmedAt: bookings.confirmedAt,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.status, 'confirmed'),
        gte(bookings.firstDay, startDay),
        lt(bookings.firstDay, endDay),
      ),
    );
  const statements = worked.length
    ? await scope.tx
        .select({ jobId: payouts.jobId, netPence: payouts.netPence })
        .from(payouts)
        .where(
          and(
            eq(payouts.businessId, scope.businessId),
            inArray(
              payouts.jobId,
              worked.map((b) => b.jobId),
            ),
          ),
        )
    : [];
  const payOf = new Map<string, number>();
  for (const s of statements)
    if (s.jobId && s.netPence !== null) payOf.set(s.jobId, (payOf.get(s.jobId) ?? 0) + s.netPence);

  // A handyman day: one handyman on one date, with every job booked to start on it.
  const dayRows = new Map<string, typeof worked>();
  for (const b of worked) {
    const key = `${b.partyId}:${b.firstDay}`;
    dayRows.set(key, [...(dayRows.get(key) ?? []), b]);
  }
  const days = [...dayRows.entries()].map(([key, rows]) => ({
    partyId: key.split(':')[0]!,
    rows,
    measured: rows.every((r) => payOf.has(r.jobId)),
    pay: rows.reduce((sum, r) => sum + (payOf.get(r.jobId) ?? 0), 0),
  }));
  const measuredDays = days.filter((d) => d.measured);
  const unmeasured = days.length - measuredDays.length;
  const partial = unmeasured ? `${unmeasured} of ${days.length} days have no payout statement yet.` : null;

  const lone = days.filter((d) => d.rows.length === 1 && d.rows[0]!.minutes <= LONE_VISIT_MINUTES);
  const lag = worked
    .filter((b) => b.confirmedAt)
    .map((b) => (Date.parse(b.firstDay) - Date.parse(b.confirmedAt!.toISOString().slice(0, 10))) / DAY_MS);
  const weekly = new Map<string, number>();
  for (const d of measuredDays) weekly.set(d.partyId, (weekly.get(d.partyId) ?? 0) + d.pay);
  const lowest = weekly.size ? Math.min(...weekly.values()) : null;
  const lowestParty = lowest === null ? null : [...weekly].find(([, pay]) => pay === lowest)![0];

  const stuck = await jobsNobodyCouldTake(scope, now);
  const stuckIds = unique(stuck.flatMap((row) => row.jobIds));
  const handedBack = await scope.tx
    .select({ jobId: jobClaims.jobId })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        isNotNull(jobClaims.droppedAt),
        gte(jobClaims.droppedAt, week.start),
        lt(jobClaims.droppedAt, week.end),
      ),
    );
  const handedIds = unique(handedBack.map((c) => c.jobId));
  return {
    strategy,
    aimPence: dayAimPence,
    measures: [
      {
        key: 'pay_per_handyman_day',
        label: 'Pay per handyman day, against the aim',
        value: measuredDays.length
          ? Math.round(measuredDays.reduce((s, d) => s + d.pay, 0) / measuredDays.length)
          : null,
        unit: 'pence',
        jobIds: unique(measuredDays.flatMap((d) => d.rows.map((r) => r.jobId))),
        note: measuredDays.length ? partial : (partial ?? 'No handyman day worked this week.'),
      },
      {
        key: 'small_lone_visits',
        label: 'Small visits that were a handyman’s only job of the day',
        value: lone.length,
        unit: 'jobs',
        jobIds: unique(lone.map((d) => d.rows[0]!.jobId)),
        note: null,
      },
      {
        key: 'drive_minutes',
        label: 'Drive minutes per handyman day',
        value: null,
        unit: 'minutes',
        jobIds: [],
        note: 'Not measured: the route a day was priced on is not kept after the visit.',
      },
      {
        key: 'days_to_first_date',
        label: 'Days from payment to the visit',
        value: lag.length ? round1(lag.reduce((a, b) => a + b, 0) / lag.length) : null,
        unit: 'days',
        jobIds: unique(worked.filter((b) => b.confirmedAt).map((b) => b.jobId)),
        note: null,
      },
      {
        key: 'lowest_weekly_pay',
        label: 'Lowest weekly pay of a handyman who worked',
        value: lowest,
        unit: 'pence',
        jobIds: lowestParty
          ? unique(
              measuredDays
                .filter((d) => d.partyId === lowestParty)
                .flatMap((d) => d.rows.map((r) => r.jobId)),
            )
          : [],
        note: partial,
      },
      {
        key: 'nobody_could_take',
        label: 'Jobs nobody could take, waiting now',
        value: stuckIds.length,
        unit: 'jobs',
        jobIds: stuckIds,
        note: null,
      },
      {
        key: 'handed_back',
        label: 'Jobs handed back',
        value: handedIds.length,
        unit: 'jobs',
        jobIds: handedIds,
        note: null,
      },
    ],
  };
}
