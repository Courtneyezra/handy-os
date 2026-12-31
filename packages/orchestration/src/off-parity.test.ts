/**
 * Switched off (allocation.strategy as_built), a named or instant hold, a confirmed paid transfer and the
 * Desk's dates for short and long jobs end as they did before the one placer, as its plan asks (switched
 * off, merging it changes nothing). The expected values were read from the code before the placer, on
 * the same input. Invented people and fixture data only.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { partyActor, systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  queueSchema,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
} from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { credit, debit, issueInvoice, openCheckout, paymentTermsOf, postEntry } from '@handy-os/money';
import { pay, REPAIR_LINES } from '@handy-os/money/testing';
import {
  confirmBooking,
  holdSlot,
  loadJobBooking,
  setStandingDay,
  setTypedDay,
  type LatLng,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lastAtProperty, packedOrder, pricedForOf } from './allocation';
import { memoryObjectStore } from './storage';
import { readFeed } from './feed';
import { feedPicksOf, handBackUntilOf, jobOfPost, jobsToHandBack, orderPlacesByStrategy } from './picks';
import { allocationWeek } from './allocation-week';
import { runDayMove } from './day-move';
import { suggestedDates } from './day';
import { flexDaysOf, loadFlexConfig, overrideInstantPrice } from '@handy-os/quoting';
import { draftTestQuote, setTestFlexOptions } from '@handy-os/quoting/testing';
import { readHandBackMinutes, setAllocationSetting } from './settings';
import { bookPaidDay } from './assignments';
import {
  barredUntil,
  choosePicksAlerts,
  attachClaimCheckout,
  dropClaim,
  handOnShutDay,
  bookUnpickedFlexible,
  holdClaimDay,
  instantBookingPaid,
  leadOf,
  rehomeClaimHold,
  repackHeldPlaces,
  startInstantBooking,
  vetHandyman,
} from './picks';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';

/** Monday 9 November 2026, 09:00 in the UK (GMT). */
const NOW = new Date('2026-11-09T09:00:00Z');
const THURSDAY = '2026-11-12';
const BY = systemActor('allocation-test');

let t: TestDatabase;
let business: SeededBusiness;
const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

const SHERWOOD: LatLng = { latitude: 52.9867, longitude: -1.1462 };
const NEW_JOB: LatLng = { latitude: 52.99, longitude: -1.14 };
/** Ann: based in the city centre, nothing booked on Thursday. Bea: based farther out, works Sherwood on Thursday. */
const people = { ann: '', bea: '' };

const strategy = (value: string) =>
  inBusiness((scope) => setAllocationSetting(scope, 'allocation.strategy', value, BY));
const setting = (key: 'allocation.head_start_minutes' | 'allocation.late_handback', value: unknown) =>
  inBusiness((scope) => setAllocationSetting(scope, key, value, BY));

async function jobAt(place: LatLng, postcode: string, minutes = 60): Promise<string> {
  return addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['carpentry'],
    minutes,
    location: place,
    postcode,
  });
}

async function lead(
  jobId: string,
  partyId: string,
  booking: { day: string; slot: 'am' | 'pm' | 'full_day'; minutes?: number } | null,
) {
  await inBusiness(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: partyId,
      offerId: null,
      role: 'lead',
      assignedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: id,
      payload: { jobId, contractorPartyId: partyId, role: 'lead' },
      idempotencyKey: `allocation-test:assignment:${id}`,
      occurredAt: NOW,
      jobId,
      partyId,
    });
    if (booking) {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: partyId, minutes: 60, ...booking, by: BY },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
    }
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const add = async (name: string, base: LatLng) => {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['carpentry'],
      base,
      radiusMiles: 20,
      now: NOW,
      displayName: name,
    });
    await inBusiness((scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    return partyId;
  };
  people.ann = await add('Ann', TEST_CENTRE);
  people.bea = await add('Bea', milesNorth(6));
  // Bea already works Sherwood on Thursday morning, a few hundred metres from the new job.
  await lead(await jobAt(SHERWOOD, 'NG5 1AA', 90), people.bea, { day: THURSDAY, slot: 'am' });
}, 300_000);
afterAll(() => t?.close());

const holder = async (jobId: string) =>
  (await inBusiness((scope) => loadJobBooking(scope, jobId)))?.contractorPartyId ?? null;
const hold = (jobId: string, only?: string, day = THURSDAY) =>
  inBusiness((scope) =>
    holdClaimDay(
      scope,
      { jobId, day, slot: 'pm', minutes: 60, earlyStartRequest: null },
      BY,
      new Date(NOW.getTime() + 3_600_000),
      NOW,
      false,
      only,
    ),
  );

const trace: Record<string, unknown> = {};
const who = (id: string | null | undefined) =>
  id === people.ann ? 'ann' : id === people.bea ? 'bea' : (id ?? null);
async function state(jobId: string) {
  return inBusiness(async (scope) => {
    const b = await loadJobBooking(scope, jobId);
    const ev = await scope.tx
      .select({ type: schema.events.type })
      .from(schema.events)
      .where(eq(schema.events.jobId, jobId));
    return {
      booking: b
        ? {
            who: who(b.contractorPartyId),
            status: b.status,
            day: b.firstDay,
            slot: b.slot,
            minutes: b.minutes,
            starts: b.startsAt?.toISOString() ?? null,
          }
        : null,
      events: ev.map((e) => e.type).sort(),
    };
  });
}
const attempt = async (work: () => Promise<unknown>) => {
  try {
    const r = await work();
    return { ok: true, result: typeof r === 'string' ? '(id)' : r === null ? null : '(set)' };
  } catch (e) {
    return { threw: (e as Error).constructor.name };
  }
};

describe('as_built outcomes', () => {
  it('match what the code gave before the placer', async () => {
    await strategy('as_built');
    const until = new Date(NOW.getTime() + 3_600_000);
    // 1. named hold, several shapes
    for (const [name, day, slot, minutes, paid, only] of [
      ['named-bea-thu-pm', THURSDAY, 'pm', 60, false, people.bea],
      ['named-ann-thu-pm', THURSDAY, 'pm', 60, false, people.ann],
      ['named-bea-fri-full', '2026-11-13', 'full_day', 300, false, people.bea],
      ['named-paid-ann', '2026-11-16', 'am', 60, true, people.ann],
      ['instant-nobody-held', '2026-11-17', 'pm', 60, true, undefined],
      ['unnamed-thu-pm', THURSDAY, 'pm', 60, false, undefined],
      ['named-long-bea', '2026-11-18', 'full_day', 1200, false, people.bea],
    ] as const) {
      const jobId = await jobAt(NEW_JOB, 'NG5 2AB', minutes);
      const r = await attempt(() =>
        inBusiness((scope) =>
          holdClaimDay(
            scope,
            { jobId, day, slot, minutes, earlyStartRequest: null } as never,
            BY,
            until,
            NOW,
            paid,
            only,
          ),
        ),
      );
      trace[name] = { r, ...(await state(jobId)) };
    }
    // 2. a confirmed paid booking handed to another
    for (const [name, to, day, slot] of [
      ['transfer-to-bea', people.bea, '2026-11-19', 'am'],
      ['transfer-to-bea-busy-day', people.bea, THURSDAY, 'am'],
      ['transfer-to-ann', people.ann, '2026-11-20', 'pm'],
    ] as const) {
      const jobId = await jobAt(NEW_JOB, 'NG5 2AB', 60);
      const setup = await attempt(() =>
        lead(jobId, name === 'transfer-to-ann' ? people.bea : people.ann, { day, slot }),
      );
      if ('threw' in setup) {
        trace[name] = { setup };
        continue;
      }
      const r = await attempt(() =>
        inBusiness((scope) =>
          bookPaidDay(
            scope,
            {
              claim: { jobId, day, slot, minutes: 60, earlyStartRequest: null, checkoutId: null } as never,
              contractorPartyId: to,
              by: BY,
            },
            NOW,
          ),
        ),
      );
      trace[name] = { r, ...(await state(jobId)) };
    }
    // 3. the Desk's dates for a long job, unassigned and held
    for (const [name, minutes] of [
      ['dates-1h', 60],
      ['dates-long-20h', 1200],
      ['dates-2-days', 960],
    ] as const) {
      const jobId = await jobAt(NEW_JOB, 'NG5 2AB', minutes);
      trace[name] = await attempt(async () => {
        const dates = await inBusiness((scope) =>
          suggestedDates(scope, jobId, NOW, { deadline: new Date(NOW.getTime() + 600_000) } as never),
        );
        return dates;
      });
      trace[name + '-dates'] = await inBusiness((scope) =>
        suggestedDates(scope, jobId, NOW, {} as never),
      ).catch((e) => String(e));
    }
    expect(JSON.parse(JSON.stringify(trace))).toEqual(EXPECTED);
  }, 600_000);
});

const EXPECTED: unknown = {
  'named-bea-thu-pm': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'bea',
      status: 'held',
      day: '2026-11-12',
      slot: 'pm',
      minutes: 60,
      starts: '2026-11-12T14:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'named-ann-thu-pm': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'ann',
      status: 'held',
      day: '2026-11-12',
      slot: 'pm',
      minutes: 60,
      starts: '2026-11-12T14:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'named-bea-fri-full': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'bea',
      status: 'held',
      day: '2026-11-13',
      slot: 'full_day',
      minutes: 300,
      starts: '2026-11-13T09:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'named-paid-ann': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'ann',
      status: 'held',
      day: '2026-11-16',
      slot: 'am',
      minutes: 60,
      starts: '2026-11-16T09:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'instant-nobody-held': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'ann',
      status: 'held',
      day: '2026-11-17',
      slot: 'pm',
      minutes: 60,
      starts: '2026-11-17T14:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'unnamed-thu-pm': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'ann',
      status: 'held',
      day: '2026-11-12',
      slot: 'pm',
      minutes: 60,
      starts: '2026-11-12T14:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'named-long-bea': {
    r: {
      ok: true,
      result: '(set)',
    },
    booking: {
      who: 'bea',
      status: 'held',
      day: '2026-11-18',
      slot: 'full_day',
      minutes: 1200,
      starts: '2026-11-18T09:00:00.000Z',
    },
    events: ['booking.held', 'job.created', 'task.created'],
  },
  'transfer-to-bea': {
    r: {
      threw: 'SlotUnavailableError',
    },
    booking: {
      who: 'ann',
      status: 'confirmed',
      day: '2026-11-19',
      slot: 'am',
      minutes: 60,
      starts: '2026-11-19T09:00:00.000Z',
    },
    events: ['assignment.made', 'booking.confirmed', 'booking.held', 'job.created', 'task.created'],
  },
  'transfer-to-bea-busy-day': {
    r: {
      ok: true,
      result: '(id)',
    },
    booking: {
      who: 'bea',
      status: 'confirmed',
      day: '2026-11-12',
      slot: 'am',
      minutes: 60,
      starts: '2026-11-12T09:00:00.000Z',
    },
    events: [
      'assignment.made',
      'booking.confirmed',
      'booking.handyman_changed',
      'booking.held',
      'job.created',
      'task.created',
    ],
  },
  'transfer-to-ann': {
    setup: {
      threw: 'SlotUnavailableError',
    },
  },
  'dates-1h': {
    ok: true,
    result: '(set)',
  },
  'dates-1h-dates': [
    {
      day: '2026-11-19',
      grouped: true,
      aimGapPence: 12500,
      payPence: 7500,
    },
    {
      day: '2026-11-09',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-10',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-11',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-12',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-13',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-16',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-17',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-18',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-20',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-23',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-24',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-25',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-26',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-27',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-11-30',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-12-01',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-12-02',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-12-03',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-12-04',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-12-07',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
    {
      day: '2026-12-08',
      grouped: false,
      aimGapPence: 17500,
      payPence: 2500,
    },
  ],
  'dates-long-20h': {
    ok: true,
    result: '(set)',
  },
  'dates-long-20h-dates': [],
  'dates-2-days': {
    ok: true,
    result: '(set)',
  },
  'dates-2-days-dates': [],
};
