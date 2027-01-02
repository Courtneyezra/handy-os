/**
 * HandyCam's Amend job list: the jobs booked to one handyman, today's first. It carries where and
 * when and never a price, so the button and its list cannot show what the customer pays. The setting
 * `handyman.handycam` gates it: off, the list is empty and the app draws no button.
 */
import { type HandycamCustomer, type HandycamJob, type HandycamView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { serviceAddressOf } from '@handy-os/desk';
import { bookedCustomerJobs, readHandycamEnabled } from '@handy-os/orchestration';
import { ukDay } from '@handy-os/scheduling';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { loadJobs } from './jobs';

const { assignments, bookings, jobs } = schema;

/** Stages where a job is booked to him and still to do or being done; verifying and later have nothing to amend. */
const BOOKED = ['accepted', 'scheduled', 'in_progress'] as const;

export async function handymanHandycam(
  scope: BusinessScope,
  partyId: string,
  now: Date = new Date(),
): Promise<HandycamView> {
  if (!(await readHandycamEnabled(scope))) return { enabled: false, jobs: [], customers: [] };
  const today = ukDay(now);
  const rows = await scope.tx
    .select({
      jobId: bookings.jobId,
      days: bookings.days,
      slot: bookings.slot,
      progressStep: jobs.progressStep,
      propertyId: jobs.propertyId,
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
    })
    .from(bookings)
    .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, bookings.businessId),
        eq(assignments.jobId, bookings.jobId),
        eq(assignments.contractorPartyId, partyId),
        isNull(assignments.releasedAt),
      ),
    )
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, partyId),
        eq(bookings.status, 'confirmed'),
        inArray(jobs.stage, [...BOOKED]),
      ),
    );
  const records = await loadJobs(
    scope,
    rows.map((row) => row.jobId),
  );
  const list: HandycamJob[] = [];
  for (const row of rows) {
    const record = records.get(row.jobId);
    const day = [...row.days].sort().find((booked) => booked >= today);
    if (!record || !day) continue;
    const isToday = day === today;
    const address = await serviceAddressOf(scope, row.jobId);
    list.push({
      jobId: row.jobId,
      title: record.card.title,
      customerName: record.customerName,
      address: address
        ? [address.line1, address.line2, address.town, address.postcode].filter(Boolean).join(', ')
        : null,
      day,
      today: isToday,
      slot: row.slot,
      step: isToday ? row.progressStep : null,
    });
  }
  list.sort((a, b) => a.day.localeCompare(b.day) || a.slot.localeCompare(b.slot));

  // Whose quote New quote can be is the one policy the write that opens it reads too.
  const customers: HandycamCustomer[] = [];
  for (const booked of await bookedCustomerJobs(scope, partyId, now)) {
    const job = list.find((candidate) => candidate.jobId === booked.jobId);
    if (!job?.address) continue;
    customers.push({
      fromJobId: job.jobId,
      customerName: job.customerName,
      address: job.address,
      day: booked.day,
      today: booked.day === today,
    });
  }
  return { enabled: true, jobs: list, customers };
}
