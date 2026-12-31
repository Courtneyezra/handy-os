/**
 * Switched off (allocation.strategy as_built), a named handyman's checkout hold gives the same
 * booking, checkout, price and events it gave before the one placer, as its plan asks (switched off,
 * merging it changes nothing). The expected values were read from the code before the placer, on the
 * same input. Invented people and fixture data only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { QUOTE_PAGE_ROUTES } from '@handy-os/contracts';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { createQuotePageRoutes } from './quote-page';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';

const NOW = new Date('2026-10-06T10:00:00Z');
let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
}, 120_000);
afterAll(() => t.close());

const CASES = [
  { day: '2026-10-07', slot: 'am' },
  { day: '2026-10-07', slot: 'pm' },
  { day: '2026-10-08', slot: 'am' },
  { day: '2026-10-10', slot: 'am' },
  { day: '2026-10-05', slot: 'am' },
] as const;

it('writes the same hold, checkout and events for a named handyman while as_built', async () => {
  const seeded = await seedTestBusinesses(t.db);
  const seen: unknown[] = [];
  for (const place of CASES) {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const quote = await seedQuoteFixture(t.db, seeded.first, { handyman });
    const routes = createQuotePageRoutes({
      db: t.db,
      payments: createFakePaymentProvider({ now: () => NOW }),
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'test-secret',
      publicBaseUrl: 'https://api.example.invalid',
      webBaseUrl: 'https://web.example.invalid',
      now: () => NOW,
    });
    const response = await routes(
      new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', quote.token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...place, paymentOption: 'deposit_then_balance' }),
      }),
    );
    const body = (await response.json()) as Record<string, unknown>;
    const bookings = await t.admin(
      'select status, slot, first_day, days, minutes from bookings where job_id = $1 order by first_day',
      [quote.jobId],
    );
    const checkouts = await t.admin(
      'select status, amount_pence, payment_option, lines, terms, welcome_gift from checkouts where job_id = $1',
      [quote.jobId],
    );
    const books = await t.admin(
      `select (select count(*)::int from payments) as payments,
              (select count(*)::int from invoices) as invoices,
              (select count(*)::int from ledger_entries) as ledger,
              (select count(*)::int from turns where direction = 'outbound') as notices_sent,
              (select count(*)::int from queue.jobs) as queued`,
    );
    const events = await t.admin<{ type: string }>(
      'select type from events where job_id = $1 order by type',
      [quote.jobId],
    );
    seen.push({
      place,
      status: response.status,
      keys: Object.keys(body).sort(),
      bookings,
      checkouts,
      books,
      events: events.map((e) => e.type),
    });
  }
  expect(JSON.parse(JSON.stringify(seen))).toEqual(EXPECTED);
}, 300_000);

const EXPECTED: unknown = [
  {
    place: {
      day: '2026-10-07',
      slot: 'am',
    },
    status: 200,
    keys: ['amountPence', 'holdExpiresAt', 'payUrl'],
    bookings: [
      {
        status: 'held',
        slot: 'am',
        first_day: '2026-10-07T00:00:00.000Z',
        days: ['2026-10-07T00:00:00.000Z'],
        minutes: 210,
      },
    ],
    checkouts: [
      {
        status: 'open',
        amount_pence: 6700,
        payment_option: 'deposit_then_balance',
        lines: [
          {
            kind: 'labour',
            vatRate: 'standard',
            category: 'system_small_addition',
            grossPence: 7988,
            vatRateBps: 2000,
          },
          {
            kind: 'materials',
            vatRate: 'standard',
            category: 'system_small_addition',
            grossPence: 1100,
            vatRateBps: 2000,
          },
          {
            kind: 'labour',
            vatRate: 'standard',
            category: 'general_repairs',
            grossPence: 10812,
            vatRateBps: 2000,
          },
        ],
        terms: {
          tier: null,
          price: {
            tier: null,
            stepPence: 500,
            discountPence: 0,
          },
          depositLabourBps: 3000,
          depositMaterialsBps: 10000,
          payInFullDiscountBps: 300,
        },
        welcome_gift: null,
      },
    ],
    books: [
      {
        payments: 4,
        invoices: 2,
        ledger: 6,
        notices_sent: 2,
        queued: 3,
      },
    ],
    events: [
      'assignment.made',
      'booking.held',
      'checkout.opened',
      'checkout.payment_requested',
      'job.created',
      'pay.agreed',
      'quote.date_route_chosen',
      'quote.economics_checked',
      'quote.line_material_priced',
      'quote.line_priced',
      'quote.line_priced',
      'quote.line_status_set',
      'quote.line_status_set',
      'quote.link_created',
      'quote.opened',
      'quote.price_locked',
      'quote.version_approved',
      'quote.version_drafted',
    ],
  },
  {
    place: {
      day: '2026-10-07',
      slot: 'pm',
    },
    status: 200,
    keys: ['amountPence', 'holdExpiresAt', 'payUrl'],
    bookings: [
      {
        status: 'held',
        slot: 'pm',
        first_day: '2026-10-07T00:00:00.000Z',
        days: ['2026-10-07T00:00:00.000Z'],
        minutes: 210,
      },
    ],
    checkouts: [
      {
        status: 'open',
        amount_pence: 6700,
        payment_option: 'deposit_then_balance',
        lines: [
          {
            kind: 'labour',
            vatRate: 'standard',
            category: 'system_small_addition',
            grossPence: 7988,
            vatRateBps: 2000,
          },
          {
            kind: 'materials',
            vatRate: 'standard',
            category: 'system_small_addition',
            grossPence: 1100,
            vatRateBps: 2000,
          },
          {
            kind: 'labour',
            vatRate: 'standard',
            category: 'general_repairs',
            grossPence: 10812,
            vatRateBps: 2000,
          },
        ],
        terms: {
          tier: null,
          price: {
            tier: null,
            stepPence: 500,
            discountPence: 0,
          },
          depositLabourBps: 3000,
          depositMaterialsBps: 10000,
          payInFullDiscountBps: 300,
        },
        welcome_gift: null,
      },
    ],
    books: [
      {
        payments: 4,
        invoices: 2,
        ledger: 6,
        notices_sent: 2,
        queued: 6,
      },
    ],
    events: [
      'assignment.made',
      'booking.held',
      'checkout.opened',
      'checkout.payment_requested',
      'job.created',
      'pay.agreed',
      'quote.date_route_chosen',
      'quote.economics_checked',
      'quote.line_material_priced',
      'quote.line_priced',
      'quote.line_priced',
      'quote.line_status_set',
      'quote.line_status_set',
      'quote.link_created',
      'quote.opened',
      'quote.price_locked',
      'quote.version_approved',
      'quote.version_drafted',
    ],
  },
  {
    place: {
      day: '2026-10-08',
      slot: 'am',
    },
    status: 200,
    keys: ['amountPence', 'holdExpiresAt', 'payUrl'],
    bookings: [
      {
        status: 'held',
        slot: 'am',
        first_day: '2026-10-08T00:00:00.000Z',
        days: ['2026-10-08T00:00:00.000Z'],
        minutes: 210,
      },
    ],
    checkouts: [
      {
        status: 'open',
        amount_pence: 6700,
        payment_option: 'deposit_then_balance',
        lines: [
          {
            kind: 'labour',
            vatRate: 'standard',
            category: 'system_small_addition',
            grossPence: 7988,
            vatRateBps: 2000,
          },
          {
            kind: 'materials',
            vatRate: 'standard',
            category: 'system_small_addition',
            grossPence: 1100,
            vatRateBps: 2000,
          },
          {
            kind: 'labour',
            vatRate: 'standard',
            category: 'general_repairs',
            grossPence: 10812,
            vatRateBps: 2000,
          },
        ],
        terms: {
          tier: null,
          price: {
            tier: null,
            stepPence: 500,
            discountPence: 0,
          },
          depositLabourBps: 3000,
          depositMaterialsBps: 10000,
          payInFullDiscountBps: 300,
        },
        welcome_gift: null,
      },
    ],
    books: [
      {
        payments: 4,
        invoices: 2,
        ledger: 6,
        notices_sent: 2,
        queued: 9,
      },
    ],
    events: [
      'assignment.made',
      'booking.held',
      'checkout.opened',
      'checkout.payment_requested',
      'job.created',
      'pay.agreed',
      'quote.date_route_chosen',
      'quote.economics_checked',
      'quote.line_material_priced',
      'quote.line_priced',
      'quote.line_priced',
      'quote.line_status_set',
      'quote.line_status_set',
      'quote.link_created',
      'quote.opened',
      'quote.price_locked',
      'quote.version_approved',
      'quote.version_drafted',
    ],
  },
  {
    place: {
      day: '2026-10-10',
      slot: 'am',
    },
    status: 409,
    keys: ['error'],
    bookings: [],
    checkouts: [],
    books: [
      {
        payments: 4,
        invoices: 2,
        ledger: 6,
        notices_sent: 2,
        queued: 11,
      },
    ],
    events: [
      'assignment.made',
      'job.created',
      'pay.agreed',
      'quote.line_material_priced',
      'quote.line_priced',
      'quote.line_priced',
      'quote.link_created',
      'quote.opened',
      'quote.version_approved',
      'quote.version_drafted',
    ],
  },
  {
    place: {
      day: '2026-10-05',
      slot: 'am',
    },
    status: 409,
    keys: ['error'],
    bookings: [],
    checkouts: [],
    books: [
      {
        payments: 4,
        invoices: 2,
        ledger: 6,
        notices_sent: 2,
        queued: 13,
      },
    ],
    events: [
      'assignment.made',
      'job.created',
      'pay.agreed',
      'quote.line_material_priced',
      'quote.line_priced',
      'quote.line_priced',
      'quote.link_created',
      'quote.opened',
      'quote.version_approved',
      'quote.version_drafted',
    ],
  },
];
