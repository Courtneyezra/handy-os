/**
 * HandyCam's Amend job list: the jobs booked to one handyman, today's first. It carries where and
 * when and never a price, so the button and its list cannot show what the customer pays. The setting
 * `handyman.handycam` gates it: off, the list is empty and the app draws no button.
 */
import type { HandycamJob, HandycamView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { serviceAddressOf } from '@handy-os/desk';
import { readHandycamEnabled } from '@handy-os/orchestration';
import { loadCurrentQuoteVersions } from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { loadJobs } from './jobs';

const { assignments, bookings, jobs } = schema;

/** A line's words as the handyman reads them: no currency amount, which is the customer's. */
export const withoutPrices = (words: string): string =>
  words
    .replace(/£\s?\d[\d,]*(?:\.\d+)?/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

/** Stages where a job is booked to him and still to do or being done; verifying and later have nothing to amend. */
const BOOKED = ['accepted', 'scheduled', 'in_progress'] as const;

export async function handymanHandycam(
  scope: BusinessScope,
  partyId: string,
  now: Date = new Date(),
): Promise<HandycamView> {
  if (!(await readHandycamEnabled(scope))) return { enabled: false, jobs: [] };
  const today = ukDay(now);
  const rows = await scope.tx
    .select({
      jobId: bookings.jobId,
      days: bookings.days,
      slot: bookings.slot,
      progressStep: jobs.progressStep,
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
  // A read every thirty seconds: the bulk reader takes no job or customer lock.
  const current = await loadCurrentQuoteVersions(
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
    const standing = current.get(row.jobId);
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
      scopeVersion: standing?.status === 'approved' ? standing.versionNo : null,
      scopeLines:
        standing?.status === 'approved'
          ? standing.lines
              .filter((line) => line.status !== 'declined')
              .map((line) => withoutPrices(line.description))
              .filter(Boolean)
          : [],
    });
  }
  list.sort((a, b) => a.day.localeCompare(b.day) || a.slot.localeCompare(b.slot));
  return { enabled: true, jobs: list };
}
