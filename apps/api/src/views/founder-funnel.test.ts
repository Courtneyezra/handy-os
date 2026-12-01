/**
 * The founder's funnel: each step is counted from what happened to the job, its quote link delivered,
 * the customer's page opened and Book tapped, a checkout paid and a booking confirmed, and not from
 * the stage the job stands at.
 *
 * Invented jobs on the embedded database. Messages arrive and quote links go through the real
 * writers, and the page and the payment provider's webhook are driven through the real quote routes,
 * with a fake provider: no keys and no network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
  type FounderWeek,
  type JobStage,
} from '@handy-os/contracts';
import { attributeTurnToJob, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { approveOrEditQuote, deliverApprovedQuote } from '@handy-os/quoting';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from '../quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '../quote-page';
import { founderView } from './founder';

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;
const API = 'https://api.handy.example.invalid';
const SECRET = 'whsec_founder_funnel_test_only';

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

/** The page, the checkout and the provider are an hour behind, so every payment is in the past. */
let clock = new Date(Date.now() - 60 * MINUTE);
const payments = createFakePaymentProvider({ now: () => clock });
const providers = createFakeProviders();

const routes = () =>
  createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => clock,
  });

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, quote: QuoteFixture) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', quote.token);
const post = async (address: string, body: unknown, headers: Record<string, string> = {}) => {
  const response = await routes()(
    new Request(`${API}${address}`, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as unknown;
};

const send = async (quote: QuoteFixture) =>
  expect(
    await deliverApprovedQuote(t.db, seeded.first, {
      ...quote,
      providers,
      publicSiteOrigin: 'https://handy.example.invalid',
    }),
  ).toBe(true);

const page = (quote: QuoteFixture, name: 'quote_opened' | 'book_tapped') =>
  post(path('interaction', quote), { name });

async function offeredDates(quote: QuoteFixture) {
  const response = await routes()(new Request(`${API}${path('view', quote)}`));
  return QuotePageView.parse(await response.json()).dates;
}

/** Starts paying the deposit for a day and slot, and answers the provider's reference for it. */
async function startCheckout(quote: QuoteFixture, { day, slot }: { day: string; slot: string }) {
  const started = QuoteCheckoutStarted.parse(
    await post(path('checkout', quote), { day, slot, paymentOption: 'deposit_then_balance' }),
  );
  return started.payUrl.split('/').at(-1)!;
}

/** The first day and slot a quote's page offers. */
async function firstDate(quote: QuoteFixture) {
  const [date] = await offeredDates(quote);
  return { day: date!.day, slot: date!.slots[0]! };
}

/** The provider's signed webhook about a payment, as it stands. */
async function webhook(reference: string) {
  const delivery = payments.webhookFor(reference, SECRET, clock);
  return post(`/webhooks/payments/${seeded.first.businessId}`, delivery.rawBody, {
    [PAYMENT_SIGNATURE_HEADER]: delivery.signature,
  });
}

/**
 * A new customer's first message. Each has their own number: a message from someone with several
 * live jobs, or one arriving after a draft, would hold that draft for review.
 */
let callers = 0;
async function writes(channel: 'whatsapp' | 'sms') {
  callers += 1;
  const arrived = await receiveMessage(t.db, seeded.first, {
    channel,
    from: `+447700900${800 + callers}`,
    to: seeded.first.businessPhone,
    body: 'Could you price this for me?',
    providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
  });
  if (arrived.outcome !== 'recorded') throw new Error(`not recorded: ${arrived.outcome}`);
  return arrived;
}

describe('the founder’s funnel', () => {
  // Intent: the founder's week counts Quote sent, Opened, Book tapped, Accepted and Booked from
  // records, per channel too, and quote to booking counts from Quote sent.
  it('counts each step from its own record, made before the week ended', async () => {
    const start = clock;
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', start);
    const alex = await seedFixtureHandyman(t.db, seeded.first, 'Alex Example', start);
    const ours = new Set<string>();
    /** A job whose customer wrote in, when a channel is given, before its quote was approved. */
    const job = async (
      title: string,
      options: { stage?: JobStage; handyman?: string; wrote?: 'whatsapp' | 'sms' } = {},
    ) => {
      const { wrote, handyman = sam, stage } = options;
      const message = wrote ? await writes(wrote) : null;
      const quote = await seedQuoteFixture(t.db, seeded.first, {
        handyman,
        title,
        approve: false,
        ...(stage ? { stage } : {}),
        ...(message ? { customer: message.partyId } : {}),
      });
      if (message)
        await withBusiness(t.db, seeded.first, (scope) =>
          attributeTurnToJob(scope, { turnId: message.turnId, jobId: quote.jobId, by: systemActor('test') }),
        );
      await approveOrEditQuote(t.db, seeded.first, { versionId: quote.versionId, byPartyId: handyman });
      ours.add(quote.jobId);
      return quote;
    };

    // At the quoted stage, but its link never went.
    await job('Fix the gate', { wrote: 'whatsapp' });
    // Sent while the job still stood at enquiry, and not opened.
    const unopened = await job('Hang the mirror', { stage: 'enquiry', wrote: 'whatsapp' });
    await send(unopened);
    // Opened and not tapped.
    const untapped = await job('Paint the fence', { stage: 'scoping', wrote: 'sms' });
    await send(untapped);
    await page(untapped, 'quote_opened');
    // Tapped and not paid.
    const unpaid = await job('Mend the step', { wrote: 'sms' });
    await send(unpaid);
    await page(unpaid, 'quote_opened');
    await page(unpaid, 'book_tapped');
    await startCheckout(unpaid, await firstDate(unpaid));
    // Paid too late for the day, which another customer had taken: accepted and not booked.
    const dateless = await job('Ease the door', { handyman: alex, wrote: 'whatsapp' });
    const booked = await job('Seal the bath', { handyman: alex, wrote: 'whatsapp' });
    for (const quote of [dateless, booked]) {
      await send(quote);
      await page(quote, 'quote_opened');
      await page(quote, 'book_tapped');
    }
    // Both pay for one named day, the second one offered: a page's first day is the day after its
    // clock's, so midnight between the two checkouts would move it and leave them different days.
    const [, second] = await offeredDates(dateless);
    const contested = { day: second!.day, slot: second!.slots[0]! };
    const late = await startCheckout(dateless, contested);
    clock = new Date(start.getTime() + 21 * MINUTE);
    const quick = await startCheckout(booked, contested);
    payments.settlePayment(quick, new Date(start.getTime() + 22 * MINUTE));
    clock = new Date(start.getTime() + 23 * MINUTE);
    expect(await webhook(quick)).toEqual({ ok: true, outcome: 'booked' });
    payments.settlePayment(late, new Date(start.getTime() + 19.5 * MINUTE));
    clock = new Date(start.getTime() + 25 * MINUTE);
    expect(await webhook(late)).toEqual({ ok: true, outcome: 'paid_without_date' });
    // Tapped only after the week had ended.
    const tappedLater = await job('Fit the blind');
    await send(tappedLater);
    await page(tappedLater, 'quote_opened');
    clock = new Date(Date.now() + WEEK);
    await page(tappedLater, 'book_tapped');
    // Sent only after the week had ended, and nothing had moved it past enquiry.
    const sentLater = await job('Oil the hinge', { stage: 'enquiry' });
    // A send is dated by the database's clock, which reads this process's, so the process moves on.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + WEEK });
    try {
      await send(sentLater);
    } finally {
      vi.useRealTimers();
    }

    const { week } = await withBusiness(t.db, seeded.first, (scope) =>
      founderView(scope, new Date(Date.now() + WEEK)),
    );
    /** The test's own jobs at each step; the seeded business has others. */
    const steps = (funnel: FounderWeek['funnel']) =>
      funnel.map((row) => {
        expect(row.count).toBe(row.jobs.length);
        const titles = row.jobs.filter((j) => ours.has(j.jobId)).map((j) => j.title);
        return [row.label, titles.sort()];
      });
    expect(steps(week.funnel)).toEqual([
      [
        'Enquiries',
        [
          'Ease the door',
          'Fit the blind',
          'Fix the gate',
          'Hang the mirror',
          'Mend the step',
          'Oil the hinge',
          'Paint the fence',
          'Seal the bath',
        ],
      ],
      [
        'Scoped',
        [
          'Ease the door',
          'Fit the blind',
          'Fix the gate',
          'Hang the mirror',
          'Mend the step',
          'Paint the fence',
          'Seal the bath',
        ],
      ],
      [
        'Quote sent',
        [
          'Ease the door',
          'Fit the blind',
          'Hang the mirror',
          'Mend the step',
          'Paint the fence',
          'Seal the bath',
        ],
      ],
      ['Opened', ['Ease the door', 'Fit the blind', 'Mend the step', 'Paint the fence', 'Seal the bath']],
      ['Book tapped', ['Ease the door', 'Mend the step', 'Seal the bath']],
      ['Accepted', ['Ease the door', 'Seal the bath']],
      ['Booked', ['Seal the bath']],
    ]);

    const channel = (name: string) => steps(week.channels.find((row) => row.channel === name)!.funnel);
    expect(channel('whatsapp')).toEqual([
      ['Enquiries', ['Ease the door', 'Fix the gate', 'Hang the mirror', 'Seal the bath']],
      ['Scoped', ['Ease the door', 'Fix the gate', 'Hang the mirror', 'Seal the bath']],
      ['Quote sent', ['Ease the door', 'Hang the mirror', 'Seal the bath']],
      ['Opened', ['Ease the door', 'Seal the bath']],
      ['Book tapped', ['Ease the door', 'Seal the bath']],
      ['Accepted', ['Ease the door', 'Seal the bath']],
      ['Booked', ['Seal the bath']],
    ]);
    expect(channel('sms')).toEqual([
      ['Enquiries', ['Mend the step', 'Paint the fence']],
      ['Scoped', ['Mend the step', 'Paint the fence']],
      ['Quote sent', ['Mend the step', 'Paint the fence']],
      ['Opened', ['Mend the step', 'Paint the fence']],
      ['Book tapped', ['Mend the step']],
      ['Accepted', []],
      ['Booked', []],
    ]);

    // One of the six quotes sent was booked.
    expect(week.quoteToBooking).toEqual({
      rate: 1 / 6,
      numerator: 1,
      denominator: 6,
      jobs: [{ jobId: booked.jobId, title: 'Seal the bath' }],
    });
  });
});
