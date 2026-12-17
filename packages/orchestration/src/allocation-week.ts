/**
 * The founder's week of allocation (HAO-876, Part 1): five counts of what the strategy in force did,
 * each with the jobs counted so a number can be opened. The strategy is named beside them because a
 * week under one strategy is not comparable with a week under another. Pay per handyman day and
 * drive minutes need a priced route and are measured on the bench, not here.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, isNotNull, lt } from 'drizzle-orm';
import { readAllocationSettings } from './settings';
import { jobsNobodyCouldTake } from './nobody-could-take';

const { bookings, jobClaims } = schema;
const DAY_MS = 24 * 3_600_000;

export interface AllocationMeasure {
  key:
    | 'booked_hours_per_day'
    | 'days_to_first_date'
    | 'longest_without_a_job'
    | 'nobody_could_take'
    | 'handed_back';
  label: string;
  value: number | null;
  unit: 'hours' | 'days' | 'jobs';
  jobIds: string[];
}

export interface AllocationWeek {
  strategy: string;
  measures: AllocationMeasure[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export async function allocationWeek(
  scope: BusinessScope,
  week: { start: Date; end: Date },
  now: Date,
): Promise<AllocationWeek> {
  const { strategy } = await readAllocationSettings(scope);
  const confirmed = await scope.tx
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
        gte(bookings.confirmedAt, new Date(week.start.getTime() - 28 * DAY_MS)),
        lt(bookings.confirmedAt, week.end),
      ),
    );
  const inWeek = confirmed.filter((b) => b.confirmedAt && b.confirmedAt >= week.start);
  const days = new Set(inWeek.map((b) => `${b.partyId}:${b.firstDay}`));
  const lead = inWeek.map((b) => {
    const confirmedDay = Date.parse(b.confirmedAt!.toISOString().slice(0, 10));
    return (Date.parse(b.firstDay) - confirmedDay) / DAY_MS;
  });
  // Longest without a job: among handymen given a job in the last 28 days, the days since each one's newest.
  const newest = new Map<string, Date>();
  for (const b of confirmed)
    if (b.confirmedAt && b.confirmedAt > (newest.get(b.partyId) ?? new Date(0)))
      newest.set(b.partyId, b.confirmedAt);
  const idle = [...newest.values()].map((at) => (week.end.getTime() - at.getTime()) / DAY_MS);

  const stuck = await jobsNobodyCouldTake(scope, now);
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
  const unique = (ids: string[]) => [...new Set(ids)];
  return {
    strategy,
    measures: [
      {
        key: 'booked_hours_per_day',
        label: 'Booked hours on each handyman day',
        value: days.size ? round1(inWeek.reduce((sum, b) => sum + b.minutes, 0) / 60 / days.size) : null,
        unit: 'hours',
        jobIds: unique(inWeek.map((b) => b.jobId)),
      },
      {
        key: 'days_to_first_date',
        label: 'Days from booking to the visit',
        value: lead.length ? round1(lead.reduce((a, b) => a + b, 0) / lead.length) : null,
        unit: 'days',
        jobIds: unique(inWeek.map((b) => b.jobId)),
      },
      {
        key: 'longest_without_a_job',
        label: 'Longest a handyman has gone without a new job',
        value: idle.length ? round1(Math.max(...idle)) : null,
        unit: 'days',
        jobIds: [],
      },
      {
        key: 'nobody_could_take',
        label: 'Jobs nobody could take, waiting now',
        value: unique(stuck.flatMap((row) => row.jobIds)).length,
        unit: 'jobs',
        jobIds: unique(stuck.flatMap((row) => row.jobIds)),
      },
      {
        key: 'handed_back',
        label: 'Jobs handed back',
        value: unique(handedBack.map((c) => c.jobId)).length,
        unit: 'jobs',
        jobIds: unique(handedBack.map((c) => c.jobId)),
      },
    ],
  };
}
