/**
 * Intent: a release can drain the booking skill's paid-day work safely before the skill queues any
 * (rule B15; HAO-2049 found a rollback left both kinds with no consumer). A `booking.paid_day_ask` or
 * `booking.paid_day_fallback` job, run by this worker or discarded by an older one, sends nothing: it
 * ends as Ben's `paid_without_date` card for a paid job still waiting on its lost day, and as nothing
 * for one booked since.
 */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { exceptionKey, partyActor } from '@handy-os/contracts';
import { enqueueJob, withBusiness, type BusinessScope } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { listOpenExceptions, resolveException, transitionJobStage } from '@handy-os/desk';
import { createParty } from '@handy-os/identity';
import {
  createFakePaymentProvider,
  openCheckout,
  pricedLinesOfQuote,
  recordPaymentRequested,
  settleCheckout,
} from '@handy-os/money';
import {
  attachClaimCheckout,
  instantBookingPaid,
  paidDayPicker,
  pickPaidDay,
  startInstantBooking,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { approveForPicks, draftAgentQuote, judgeInstantPrice, loadQuoteVersion } from '@handy-os/quoting';
import { loadJobBooking, releaseBooking, setTypedDay } from '@handy-os/scheduling';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { createWorker } from './queue';

/** A Monday morning, inside contact hours. */
const START = new Date('2026-11-23T10:00:00Z');
/** Weekdays ahead, one for each customer's lost day. */
const DAYS = [
  '2026-12-01',
  '2026-12-02',
  '2026-12-03',
  '2026-12-04',
  '2026-12-07',
  '2026-12-08',
  '2026-12-09',
  '2026-12-10',
];
const KINDS = ['booking.paid_day_ask', 'booking.paid_day_fallback'] as const;

it('ends queued and discarded paid-day work as Ben’s card for a job still waiting, and as nothing once booked', async () => {
  const t = await createTestDatabase();
  try {
    const business = (await seedTestBusinesses(t.db)).first;
    const by = partyActor(business.parties.operator);
    const inside = <T>(run: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, run);
    const now = () => START;
    const providers = createFakeProviders();
    const worker = createWorker({
      db: t.db,
      clock: now,
      handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers }),
      deadHandlers: deadQueueHandlers({ db: t.db }),
    });
    const joel = await addTestHandyman(t.db, business, {
      displayName: 'Joel Example',
      skills: ['carpentry'],
      now: now(),
    });
    await inside((scope) =>
      vetHandyman(scope, { partyId: joel, approved: true, insuredUntil: '2027-11-01', by }, now()),
    );

    /**
     * A customer books `day` at Handy's price and pays, while Joel's diary shuts on it, so the payment
     * keeps no day. Answers her job and the booking whose day she lost.
     */
    const paidWithNoDay = async (name: string, day: string) => {
      const customer = await inside((scope) =>
        createParty(scope, { displayName: name, createdFrom: 'staff', by }),
      );
      const customerBy = partyActor(customer);
      const jobId = await addTestJob(t.db, business, {
        title: 'Ease a sticking door',
        customerPartyId: customer,
        skills: ['carpentry'],
        postcode: 'NG5 1AA',
      });
      const draft = await draftAgentQuote(t.db, business, {
        jobId,
        pricedForPartyId: joel,
        lines: [
          {
            lineKey: 'door',
            description: 'Ease the sticking door',
            category: 'door_fitting',
            minutes: 60,
            materials: [],
            confidence: 0.95,
            assumptions: [],
          },
        ],
        openQuestions: [],
        explanation: 'Ease one internal door.',
        flexDays: {},
        attemptKey: `paid-day-work:${jobId}`,
      });
      const reference = randomUUID();
      const checkout = await inside(async (scope) => {
        const version = (await loadQuoteVersion(scope, draft.versionId))!;
        await judgeInstantPrice(scope, {
          quoteId: version.quoteId,
          jobId,
          scopeVersion: 1,
          modelConfident: true,
          note: null,
          lineConfidences: [0.95],
          openQuestionImpacts: [],
          by,
          attemptKey: jobId,
          now: now(),
        });
        expect(await approveForPicks(scope, version.id, now())).toBe(true);
        const { claimId } = await startInstantBooking(
          scope,
          { jobId, day, slot: 'am', by: customerBy },
          now(),
        );
        const { checkout } = await openCheckout(
          scope,
          {
            jobId,
            quoteVersionId: version.id,
            lines: pricedLinesOfQuote(version.lines),
            bookingId: null,
            paymentOption: 'deposit_then_balance',
            expiresAt: new Date(START.getTime() + 20 * 60_000),
            by: customerBy,
          },
          now(),
        );
        await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: customerBy }, now());
        await recordPaymentRequested(
          scope,
          {
            checkoutId: checkout.id,
            provider: 'fake',
            providerReference: reference,
            payUrl: `https://pay.example.invalid/${reference}`,
            by: customerBy,
          },
          now(),
        );
        return checkout;
      });
      const visit = await inside(async (scope) => {
        await setTypedDay(scope, { partyId: joel, day, isAvailable: false, by }, now());
        const hold = await loadJobBooking(scope, jobId);
        if (hold?.status !== 'held') throw new Error('The fixture must close the held day');
        await releaseBooking(scope, hold, 'slot_taken', by, now());
        return hold.id;
      });
      await inside(async (scope) => {
        const receipt = await settleCheckout(scope, {
          provider: 'fake',
          providerReference: reference,
          amountPence: checkout.amountPence,
          receivedAt: now(),
          by,
        });
        if (receipt?.outcome !== 'paid' || !receipt.recorded) throw new Error('The deposit did not settle');
        await transitionJobStage(scope, {
          jobId,
          to: 'accepted',
          by,
          evidence: `payment.received:${receipt.paymentId}`,
          at: now(),
        });
        expect(await instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, now())).toMatchObject({
          dated: false,
        });
      });
      return { jobId, customerBy, visit };
    };
    const cards = (jobId: string) =>
      inside(async (scope) =>
        (await listOpenExceptions(scope))
          .filter((card) => card.jobId === jobId)
          .map((card) => card.kind)
          .sort(),
      );

    // Each kind, run or discarded, for a job still waiting and for one booked since.
    const cases = KINDS.flatMap((type) =>
      (['run', 'discarded'] as const).map((route) => ({ type, route, waiting: '', booked: '' })),
    );
    const visits = new Map<string, string>();
    for (const [index, each] of cases.entries()) {
      const waiting = await paidWithNoDay(`Robin Example ${index}`, DAYS[2 * index]!);
      const booked = await paidWithNoDay(`Sasha Example ${index}`, DAYS[2 * index + 1]!);
      // The payment put Ben's card up at once. Closing it leaves a paid job with no day and no card,
      // as the booking skill's queued ask will; the other customer picks a day from her picker.
      await inside((scope) =>
        resolveException(scope, {
          key: exceptionKey.paidWithoutDate(waiting.jobId),
          resolution: 'cleared',
          by,
          at: now(),
        }),
      );
      await inside(async (scope) => {
        const offered = await paidDayPicker(scope, booked.jobId, now());
        const first = offered!.dates.find((date) => date.slots.includes('am'))!;
        await pickPaidDay(
          scope,
          { jobId: booked.jobId, day: first.day, slot: 'am', by: booked.customerBy },
          now(),
        );
      });
      each.waiting = waiting.jobId;
      each.booked = booked.jobId;
      visits.set(waiting.jobId, waiting.visit);
      visits.set(booked.jobId, booked.visit);
    }
    // What the payments and picks queued runs first, so only the paid-day work is left to run, and its
    // cards and messages are told apart from theirs (a booked customer with no number has her
    // confirmation's unsent card).
    await worker.runDue();
    const before = new Map<string, string[]>();
    for (const jobId of visits.keys()) before.set(jobId, await cards(jobId));
    expect([...before.values()].flat()).not.toContain('paid_without_date');
    const sentBefore = [providers.messaging.sent.length, providers.email.sent.length];

    for (const { type, route, waiting, booked } of cases)
      for (const jobId of [waiting, booked]) {
        const dedupeKey = `${type}:${jobId}:${visits.get(jobId)}`;
        await inside((scope) =>
          enqueueJob(scope, { type, payload: { jobId, visit: visits.get(jobId)! }, dedupeKey }, now()),
        );
        // What a worker that does not know the kind writes as it marks the job dead, with no handler run.
        if (route === 'discarded')
          await t.admin(
            `update queue.jobs set status = 'dead', attempts = 1, finished_at = $2, locked_until = null,
                    last_error = 'Error: ' || type || ' is not in the queue vocabulary'
              where dedupe_key = $1`,
            [dedupeKey, now()],
          );
      }
    expect(await worker.runDue()).toEqual({ done: 4, retried: 0, dead: 0 });
    expect(await worker.recoverDiscarded()).toBe(4);

    const ended = [];
    for (const { type, route, waiting, booked } of cases)
      ended.push({ type, route, waiting: await cards(waiting), booked: await cards(booked) });
    expect(ended).toEqual(
      cases.map(({ type, route, waiting, booked }) => ({
        type,
        route,
        waiting: [...before.get(waiting)!, 'paid_without_date'].sort(),
        booked: before.get(booked),
      })),
    );
    expect([providers.messaging.sent.length, providers.email.sent.length]).toEqual(sentBefore);
  } finally {
    await t.close();
  }
}, 120_000);
