/**
 * HandyCam's Amend job list (HAO-2059 part handycam-button, acceptance 2, 4 and 5): his booked jobs,
 * today's first, with no price anywhere, and nothing at all while `handyman.handycam` is off.
 * An embedded Postgres; everyone here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HandycamView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignLead, setHandycamEnabled } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { handymanHandycam } from './views/handycam';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const NOW = new Date('2026-10-07T08:30:00Z');
const TODAY = '2026-10-07';
const FRIDAY = '2026-10-09';
const LAST_WEEK = '2026-09-30';

let t: TestDatabase;
let seeded: SeededBusinesses;
let later: string;
let today: string;
let past: string;

async function booked(title: string, day: string, slot: 'am' | 'pm', postcode: string): Promise<string> {
  const { first } = seeded;
  const jobId = await addTestJob(t.db, first, {
    customerPartyId: first.parties.customer,
    skills: [],
    postcode,
    title,
  });
  await withBusiness(t.db, first, async (scope) => {
    await recordImportedBooking(
      scope,
      { jobId, contractorPartyId: first.parties.contractor, days: [day], slot, minutes: 120, by: TEST },
      NOW,
    );
    await assignLead(scope, { jobId, contractorPartyId: first.parties.contractor, by: TEST }, NOW);
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: 'scoping', to: 'scheduled' },
      idempotencyKey: `test:scheduled:${jobId}`,
      jobId,
    });
  });
  return jobId;
}

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  later = await booked('Fit a shelf', FRIDAY, 'am', 'NG1 1AA');
  today = await booked('Fix a tap', TODAY, 'pm', 'NG1 2BB');
  past = await booked('Hang a door', LAST_WEEK, 'am', 'NG1 3CC');
});
afterAll(async () => {
  await t.close();
});

const read = () =>
  withBusiness(t.db, seeded.first, (scope) => handymanHandycam(scope, seeded.first.parties.contractor, NOW));

describe('HandyCam list with the setting off', () => {
  it('is off by default: no button and no jobs, though jobs are booked to him', async () => {
    expect(await read()).toEqual({ enabled: false, jobs: [], customers: [] });
  });
});

describe('HandyCam list with the setting on', () => {
  beforeAll(async () => {
    await withBusiness(t.db, seeded.first, (scope) => setHandycamEnabled(scope, true, TEST));
  });

  it("lists today's job first, then the later one, and leaves out a day already gone", async () => {
    const view = HandycamView.parse(await read());
    expect(view.enabled).toBe(true);
    expect(view.jobs.map((job) => [job.title, job.day, job.today])).toEqual([
      ['Fix a tap', TODAY, true],
      ['Fit a shelf', FRIDAY, false],
    ]);
    expect(view.jobs.map((job) => job.jobId)).toEqual([today, later]);
    expect(view.jobs.map((job) => job.jobId)).not.toContain(past);
  });

  it('gives the address for "I\'m at" and no step before he has tapped', async () => {
    const [first, second] = (await read()).jobs;
    expect(first).toMatchObject({ address: '2 Test Street, Nottingham, NG1 2BB', step: null });
    expect(second).toMatchObject({ address: '2 Test Street, Nottingham, NG1 1AA', step: null });
  });

  it('carries his last tap for today only', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ progressStep: 'arrived' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, today)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: TEST,
        subjectId: today,
        payload: { step: 'arrived' },
        idempotencyKey: `test:arrived:${today}`,
        jobId: today,
      });
    });
    expect((await read()).jobs.map((job) => job.step)).toEqual(['arrived', null]);
  });

  it('lists the customers of his jobs this week, once each, at a home on record (New quote, acceptance 1)', async () => {
    const { customers } = HandycamView.parse(await read());
    expect(customers.map((c) => [c.fromJobId, c.address, c.today])).toEqual([
      [today, '2 Test Street, Nottingham, NG1 2BB', true],
      [later, '2 Test Street, Nottingham, NG1 1AA', false],
    ]);
    expect(customers.map((c) => c.fromJobId)).not.toContain(past);
  });

  it('shows no customer price: the view holds no money field at all', async () => {
    const text = JSON.stringify(await read());
    expect(text).not.toMatch(/pence|price|pay|£/i);
  });

  it("never lists another business's handyman's jobs", async () => {
    const other = await withBusiness(t.db, seeded.second, (scope) =>
      handymanHandycam(scope, seeded.second.parties.contractor, NOW),
    );
    expect(other).toEqual({ enabled: false, jobs: [], customers: [] });
  });
});
