/**
 * The landlord plan's money. The intent is change 5 of the approved landlord plan (monthly fee):
 * "a monthly charge for each home, leaving", checked by "each home is charged once a month and never
 * twice; a failed payment is retried, then reaches Ben; adding or removing a home changes the next
 * charge; leaving stops charges; the ledger balances". The agreement's words add the days of the
 * retries, the 14 days to cancel and reminders every six months; the approved recap adds a yearly
 * reminder seven days before month 11 and each following year. No landlord is charged before that wording is approved. An
 * embedded Postgres and the fake card provider; every person and address is invented, on Ofcom's
 * drama numbers.
 */
import { FOUNDING_OFFER, LANDLORD_AGREEMENT, LANDLORD_PLAN, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { addHome, addLandlord } from '@handy-os/identity';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  completeCardPage,
  endPlansForErasure,
  foundingHomesTaken,
  leavePlan,
  openCardPage,
  refundCancelledFees,
  runLandlordPlanClock,
  setPlanHome,
  startPlan,
  type PlanMoney,
} from './landlord-plan';
import { accountBalance, trialBalance } from './ledger';
import { createFakePaymentProvider, type FakePaymentProvider } from './provider';
import { joinedPlan, TEST } from './test-support';

const { landlordCharges, landlordPlans } = schema;
const BY = systemActor('landlord-plan-test');
/** Wednesday 7 October 2026, 11:00 in the UK. */
const JOINED = new Date('2026-10-07T10:00:00Z');
/** The wording taken as approved: the shipped version's own date is still to be set by the captain. */
const APPROVED = { version: LANDLORD_AGREEMENT.version, approvedOn: '2026-01-01' };
const on = (day: string) => new Date(`${day}T10:00:00Z`);

let t: TestDatabase;
let business: SeededBusiness;
let now = JOINED;
let serial = 700;

// The clock works every plan of the business, so each case has a database to itself.
beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterEach(() => t?.close());

const scoped = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

async function aLandlord(homeCount: number, kind: 'landlord' | 'manager' = 'landlord') {
  const phone = `+447700900${serial++}`;
  return scoped(async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const { landlordId, partyId } = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone,
      kind,
    });
    const homes: string[] = [];
    for (let number = 0; number < homeCount; number += 1)
      homes.push(
        (
          await addHome(scope, {
            ...writing,
            landlordId,
            address: `${serial}${'abcde'[number]} Test Road, Beeston, NG9 2AB`,
            tenants: [],
          })
        ).propertyId,
      );
    return { landlordId, partyId, homes };
  });
}

/** A landlord who joined on 7 October with `joining` of their homes and paid the first month. */
async function aPlan(homeCount: number, joining = homeCount, agreementVersion?: number) {
  now = JOINED;
  const landlord = await aLandlord(homeCount);
  const provider = createFakePaymentProvider({ now: () => now });
  const { planId } = await joinedPlan(t.db, business, {
    landlordId: landlord.landlordId,
    propertyIds: landlord.homes.slice(0, joining),
    at: JOINED,
    provider,
    ...(agreementVersion === undefined ? {} : { agreementVersion }),
  });
  return { ...landlord, planId, provider, money: { db: t.db, context: business, provider } as PlanMoney };
}
type Plan = Awaited<ReturnType<typeof aPlan>>;

const clock = async (plan: Plan, day: string) => {
  now = on(day);
  await runLandlordPlanClock(plan.money, now);
};

const charges = (planId: string) =>
  scoped((scope) =>
    scope.tx
      .select()
      .from(landlordCharges)
      .where(and(eq(landlordCharges.businessId, scope.businessId), eq(landlordCharges.planId, planId)))
      .orderBy(asc(landlordCharges.periodNumber)),
  );
const months = async (planId: string) =>
  (await charges(planId)).map((charge) => [charge.periodStart, charge.pence, charge.status]);
const taken = (provider: FakePaymentProvider) => provider.cardCharges().map((charge) => charge.amountPence);

const planRow = async (planId: string) =>
  (
    await scoped((scope) =>
      scope.tx
        .select()
        .from(landlordPlans)
        .where(and(eq(landlordPlans.businessId, scope.businessId), eq(landlordPlans.id, planId))),
    )
  )[0]!;

const cardsForBen = async (chargeId: string) =>
  (await scoped(listOpenExceptions)).filter(
    (card) => card.kind === 'payment_failed' && JSON.stringify(card.context).includes(chargeId),
  );

const held = () => scoped((scope) => accountBalance(scope, 'provider_clearing'));
const balanced = async () => {
  const rows = await scoped((scope) => trialBalance(scope));
  expect(rows.reduce((sum, row) => sum + row.debitPence, 0)).toBe(
    rows.reduce((sum, row) => sum + row.creditPence, 0),
  );
};

describe('joining', () => {
  it('leaves no paid plan and no charge when the card page is abandoned, and a new try closes it', async () => {
    const landlord = await aLandlord(1);
    const provider = createFakePaymentProvider({ now: () => now });
    const money = { db: t.db, context: business, provider } as PlanMoney;
    now = JOINED;
    const { planId } = await scoped((scope) =>
      startPlan(scope, {
        landlordId: landlord.landlordId,
        agreementVersion: LANDLORD_AGREEMENT.version,
        propertyIds: landlord.homes,
        by: BY,
        now,
        agreement: APPROVED,
      }),
    );
    await openCardPage(money, {
      planId,
      successUrl: 'https://app.example.invalid/done',
      cancelUrl: 'https://app.example.invalid/cancelled',
      by: TEST,
      now,
    });
    // The page is never completed: two days pass, so the provider has let it lapse.
    now = on('2026-10-09');
    await runLandlordPlanClock(money, now);
    await runLandlordPlanClock(money, now);

    expect(await planRow(planId)).toMatchObject({ status: 'joining', cardMethod: null, cardPage: null });
    expect(taken(provider)).toEqual([]);
    expect((await charges(planId)).map((charge) => charge.status)).toEqual(['due']);
    expect(await t.admin('select 1 from home_visits where landlord_id = $1', [landlord.landlordId])).toEqual(
      [],
    );

    // Trying again closes the abandoned plan and opens a new one.
    const again = await scoped((scope) =>
      startPlan(scope, {
        landlordId: landlord.landlordId,
        agreementVersion: LANDLORD_AGREEMENT.version,
        propertyIds: landlord.homes,
        by: BY,
        now,
        agreement: APPROVED,
      }),
    );
    expect(await planRow(planId)).toMatchObject({ status: 'ended', endReason: 'not_completed' });
    expect(await planRow(again.planId)).toMatchObject({ status: 'joining' });
  });

  it('stays closed, with nothing kept, until the terms’ wording is approved', async () => {
    const landlord = await aLandlord(1);
    await expect(
      scoped((scope) =>
        startPlan(scope, {
          landlordId: landlord.landlordId,
          agreementVersion: LANDLORD_AGREEMENT.version,
          propertyIds: landlord.homes,
          by: BY,
          now: JOINED,
          agreement: { version: LANDLORD_AGREEMENT.version, approvedOn: null },
        }),
      ),
    ).rejects.toMatchObject({ why: 'joining_closed' });
    const plans = await t.admin('select 1 from landlord_plans where landlord_id = $1', [landlord.landlordId]);
    expect(plans).toEqual([]);
  });

  // HAO-1774 part effect-keys: the card page takes the first month, so it is keyed as that month's
  // payable before it is put up, under a key from the plan's record rather than a fresh one per call.
  it('keys the card page before it is put up, hands back the same page when asked again, and settles it from the page', async () => {
    const landlord = await aLandlord(1);
    const provider = createFakePaymentProvider({ now: () => now });
    now = JOINED;
    const { planId } = await scoped((scope) =>
      startPlan(scope, {
        landlordId: landlord.landlordId,
        agreementVersion: LANDLORD_AGREEMENT.version,
        propertyIds: landlord.homes,
        by: BY,
        now,
        agreement: APPROVED,
      }),
    );
    const opened: string[] = [];
    const lossy = {
      ...provider,
      cards: {
        ...provider.cards!,
        openPage: async (request: Parameters<NonNullable<FakePaymentProvider['cards']>['openPage']>[0]) => {
          const page = await provider.cards!.openPage(request);
          opened.push(page.reference);
          if (opened.length > 1) return page;
          throw new Error('the answer was lost on the way back');
        },
      },
    };
    const money = { db: t.db, context: business, provider: lossy } as PlanMoney;
    const ask = () =>
      openCardPage(money, {
        planId,
        successUrl: 'https://app.example.invalid/done',
        cancelUrl: 'https://app.example.invalid/cancelled',
        by: TEST,
        now,
      });
    await expect(ask()).rejects.toThrow('the answer was lost on the way back');
    const [owed] = await charges(planId);
    const payable = () =>
      t.admin<{
        state: string;
        subject_ref: string;
        amount_pence: number;
        provider_reference: string | null;
      }>(
        "select state, subject_ref, amount_pence, provider_reference from effect_intents where business_id = $1 and operation = 'hosted_payment'",
        [business.businessId],
      );
    expect(await payable()).toEqual([
      {
        state: 'submitted_unknown',
        subject_ref: `plan_charge:${owed!.id}`,
        amount_pence: owed!.pence,
        provider_reference: null,
      },
    ]);

    const { url } = await ask();
    expect((await ask()).url).toBe(url);
    const page = url.slice(url.lastIndexOf('/') + 1);
    expect(opened).toEqual([page, page]);

    provider.completeCardPage(page, now);
    await completeCardPage(money, page, now);
    expect(await planRow(planId)).toMatchObject({ status: 'active' });
    expect(await payable()).toEqual([
      {
        state: 'confirmed',
        subject_ref: `plan_charge:${owed!.id}`,
        amount_pence: owed!.pence,
        provider_reference: page,
      },
    ]);
  });
});

describe('the founding offer', () => {
  /** Joins under approved wording with the offer covering `size` homes, and saves the card. */
  async function join(landlord: Awaited<ReturnType<typeof aLandlord>>, size: number, at = JOINED) {
    now = at;
    const provider = createFakePaymentProvider({ now: () => now });
    const { planId } = await joinedPlan(t.db, business, {
      landlordId: landlord.landlordId,
      propertyIds: landlord.homes,
      at,
      provider,
      foundingHomes: size,
    });
    return { ...landlord, planId, provider, money: { db: t.db, context: business, provider } as PlanMoney };
  }
  const freeHomes = async (planId: string) =>
    (await t.admin('select 1 from landlord_plan_homes where plan_id = $1 and free_month', [planId])).length;
  const taken50 = (at = JOINED) => scoped((scope) => foundingHomesTaken(scope, at));

  it('takes nothing when the card is saved for homes inside the first 50, and charges them from the next month', async () => {
    const plan = await join(await aLandlord(2), FOUNDING_OFFER.homes);

    expect(await planRow(plan.planId)).toMatchObject({
      status: 'active',
      joinedOn: '2026-10-07',
    });
    expect(await freeHomes(plan.planId)).toBe(2);
    expect(await charges(plan.planId)).toEqual([]);
    expect(taken(plan.provider)).toEqual([]);
    expect(await taken50()).toBe(2);
    await balanced();

    await clock(plan, '2026-11-06');
    expect(taken(plan.provider)).toEqual([]);
    await clock(plan, '2026-11-07');
    expect(taken(plan.provider)).toEqual([6000]);
    expect(await months(plan.planId)).toEqual([['2026-11-07', 6000, 'paid']]);
  });

  it('charges in full the homes beyond the founding count, and every home once the count is used up', async () => {
    const first = await join(await aLandlord(2), 3);
    const second = await join(await aLandlord(2), 3);
    const third = await join(await aLandlord(1), 3);

    expect(taken(first.provider)).toEqual([]);
    expect(taken(second.provider)).toEqual([3000]);
    expect(await freeHomes(second.planId)).toBe(1);
    expect(taken(third.provider)).toEqual([3000]);
    expect(await freeHomes(third.planId)).toBe(0);
    expect(await taken50()).toBe(3);
    await balanced();
  });

  it('gives the homes back when a try at joining is closed, and lets a left one go after three days', async () => {
    const landlord = await aLandlord(1);
    now = JOINED;
    const start = (who: typeof landlord, at: Date) =>
      scoped((scope) =>
        startPlan(scope, {
          landlordId: who.landlordId,
          agreementVersion: LANDLORD_AGREEMENT.version,
          propertyIds: who.homes,
          by: BY,
          now: at,
          agreement: APPROVED,
          foundingHomes: 1,
        }),
      );
    const abandoned = await start(landlord, JOINED);
    expect(await taken50()).toBe(1);

    // A left try holds its home for three days, then it is free for another landlord.
    const other = await aLandlord(1);
    expect(await taken50(on('2026-10-09'))).toBe(1);
    expect(await taken50(on('2026-10-11'))).toBe(0);
    const later = await start(other, on('2026-10-11'));
    expect(await freeHomes(later.planId)).toBe(1);

    // Trying again closes the abandoned plan, and its home is not counted twice.
    await start(landlord, on('2026-10-12'));
    expect(await planRow(abandoned.planId)).toMatchObject({ status: 'ended', endReason: 'not_completed' });
    expect(await taken50(on('2026-10-12'))).toBe(1);
  });

  it('gives a home its free month once: joining again after cancelling pays for it and takes no second place', async () => {
    const landlord = await aLandlord(1);
    const first = await join(landlord, FOUNDING_OFFER.homes);
    now = on('2026-10-10');
    await scoped((scope) => leavePlan(scope, { planId: first.planId, leave: true, by: TEST, now }));
    expect(await taken50(now)).toBe(1);

    const again = await join(landlord, FOUNDING_OFFER.homes, on('2026-10-12'));

    expect(await freeHomes(again.planId)).toBe(0);
    expect(taken(again.provider)).toEqual([3000]);
    expect(await taken50(on('2026-10-12'))).toBe(1);
  });

  it('refuses to save a card on a try left past the hold, so its free homes cannot start the plan', async () => {
    const landlord = await aLandlord(1);
    const { planId } = await scoped((scope) =>
      startPlan(scope, {
        landlordId: landlord.landlordId,
        agreementVersion: LANDLORD_AGREEMENT.version,
        propertyIds: landlord.homes,
        by: BY,
        now: JOINED,
        agreement: APPROVED,
        foundingHomes: FOUNDING_OFFER.homes,
      }),
    );
    const money = { db: t.db, context: business, provider: createFakePaymentProvider({ now: () => JOINED }) };
    const open = (at: Date) =>
      openCardPage(money, {
        planId,
        successUrl: 'https://x.invalid/a',
        cancelUrl: 'https://x.invalid/b',
        by: BY,
        now: at,
      });

    await expect(open(on('2026-10-09'))).resolves.toHaveProperty('url');
    await expect(open(on('2026-10-11'))).rejects.toMatchObject({ why: 'no_plan' });
  });

  describe('a card page opened inside the hold and finished after it', () => {
    const DAY = 86_400_000;
    /** Starts a try for `size` homes under an offer of `offer`, opens its page on day 2.5 and finishes it on day 3.2. */
    async function lateFinish(size: number, offer: number) {
      const landlord = await aLandlord(size);
      const provider = createFakePaymentProvider({ now: () => now });
      const money = { db: t.db, context: business, provider } as PlanMoney;
      now = JOINED;
      const { planId } = await scoped((scope) =>
        startPlan(scope, {
          landlordId: landlord.landlordId,
          agreementVersion: LANDLORD_AGREEMENT.version,
          propertyIds: landlord.homes,
          by: BY,
          now,
          agreement: APPROVED,
          foundingHomes: offer,
        }),
      );
      now = new Date(JOINED.getTime() + 2.5 * DAY);
      const { url } = await openCardPage(money, {
        planId,
        successUrl: 'https://app.example.invalid/done',
        cancelUrl: 'https://app.example.invalid/cancelled',
        by: TEST,
        now,
      });
      now = new Date(JOINED.getTime() + 3.2 * DAY);
      const page = url.slice(url.lastIndexOf('/') + 1);
      provider.completeCardPage(page, now);
      await completeCardPage(money, page, now);
      return { planId, at: now, provider };
    }

    it('keeps the homes of a try counted while its card page is still open', async () => {
      const landlord = await aLandlord(1);
      const money = { db: t.db, context: business, provider: createFakePaymentProvider({ now: () => now }) };
      now = JOINED;
      const { planId } = await scoped((scope) =>
        startPlan(scope, {
          landlordId: landlord.landlordId,
          agreementVersion: LANDLORD_AGREEMENT.version,
          propertyIds: landlord.homes,
          by: BY,
          now,
          agreement: APPROVED,
          foundingHomes: FOUNDING_OFFER.homes,
        }),
      );
      now = new Date(JOINED.getTime() + 2.5 * DAY);
      await openCardPage(money, {
        planId,
        successUrl: 'https://app.example.invalid/done',
        cancelUrl: 'https://app.example.invalid/cancelled',
        by: TEST,
        now,
      });

      expect(await taken50(new Date(JOINED.getTime() + 3.2 * DAY))).toBe(1);
      expect(await taken50(new Date(JOINED.getTime() + 3.6 * DAY))).toBe(0);
    });

    it('starts a plan of only free homes, which keep their places', async () => {
      const { planId, at } = await lateFinish(1, FOUNDING_OFFER.homes);

      expect(await planRow(planId)).toMatchObject({ status: 'active' });
      expect(await taken50(at)).toBe(1);
    });

    it('starts a plan with a paid home as well, and the free home keeps its place', async () => {
      const { planId, at, provider } = await lateFinish(2, 1);

      expect(await planRow(planId)).toMatchObject({ status: 'active' });
      expect(taken(provider)).toEqual([3000]);
      expect(await taken50(at)).toBe(1);
    });
  });

  it('leaves nothing to refund when a landlord with only free homes cancels within 14 days', async () => {
    const plan = await join(await aLandlord(1), FOUNDING_OFFER.homes);
    now = on('2026-10-10');
    await scoped((scope) => leavePlan(scope, { planId: plan.planId, leave: true, by: TEST, now }));

    expect(await planRow(plan.planId)).toMatchObject({ status: 'ended', endReason: 'cooling_off' });
    expect(await refundCancelledFees(plan.money, now)).toBe(0);
    expect(taken(plan.provider)).toEqual([]);
  });
});

describe('the monthly charge', () => {
  it('takes each home’s £30 once a month and never twice, and the ledger holds just that', async () => {
    const before = await held();
    const plan = await aPlan(2);
    expect(taken(plan.provider)).toEqual([6000]);

    await clock(plan, '2026-11-06');
    expect(taken(plan.provider)).toEqual([6000]);
    // Two passes of the clock at once, then another the next day.
    now = on('2026-11-07');
    await Promise.all([runLandlordPlanClock(plan.money, now), runLandlordPlanClock(plan.money, now)]);
    await clock(plan, '2026-11-08');

    expect(taken(plan.provider)).toEqual([6000, 6000]);
    expect(await months(plan.planId)).toEqual([
      ['2026-10-07', 6000, 'paid'],
      ['2026-11-07', 6000, 'paid'],
    ]);
    expect((await held()) - before).toBe(12_000);
    await balanced();
  });

  it('follows the homes added and taken off from the next payment date', async () => {
    const plan = await aPlan(3, 2);
    const change = (propertyId: string, onPlan: boolean, day: string) =>
      scoped((scope) =>
        setPlanHome(scope, { planId: plan.planId, propertyId, onPlan, by: BY, now: on(day) }),
      );

    await change(plan.homes[2]!, true, '2026-10-20');
    await clock(plan, '2026-10-20');
    expect(taken(plan.provider)).toEqual([6000]);
    await clock(plan, '2026-11-07');
    expect(taken(plan.provider)).toEqual([6000, 9000]);

    await change(plan.homes[0]!, false, '2026-11-20');
    await change(plan.homes[1]!, false, '2026-11-20');
    await clock(plan, '2026-12-07');
    expect(taken(plan.provider)).toEqual([6000, 9000, 3000]);
  });

  it('is tried again after 3 and 7 days, then reaches Ben, and a new card pays it', async () => {
    const plan = await aPlan(1);
    plan.provider.declineCards('insufficient_funds');
    const state = async () => {
      const charge = (await charges(plan.planId))[1]!;
      return [charge.declines, charge.status, charge.tryOn];
    };

    await clock(plan, '2026-11-07');
    expect(await state()).toEqual([1, 'due', '2026-11-10']);
    await clock(plan, '2026-11-09');
    expect(await state()).toEqual([1, 'due', '2026-11-10']);
    await clock(plan, '2026-11-10');
    expect(await state()).toEqual([2, 'due', '2026-11-14']);
    const chargeId = (await charges(plan.planId))[1]!.id;
    expect(await cardsForBen(chargeId)).toEqual([]);
    await clock(plan, '2026-11-14');
    expect(await state()).toEqual([3, 'failed', null]);
    expect(await cardsForBen(chargeId)).toHaveLength(1);

    // No later month piles up behind it, though two pass.
    await clock(plan, '2026-12-07');
    await clock(plan, '2027-01-07');
    expect(await charges(plan.planId)).toHaveLength(2);

    plan.provider.declineCards(null);
    now = on('2027-01-08');
    const { url } = await openCardPage(plan.money, {
      planId: plan.planId,
      successUrl: 'https://app.example.invalid/done',
      cancelUrl: 'https://app.example.invalid/cancelled',
      by: TEST,
      now,
    });
    const page = url.slice(url.lastIndexOf('/') + 1);
    plan.provider.completeCardPage(page, now, '1881');
    await completeCardPage(plan.money, page, now);
    await completeCardPage(plan.money, page, now);

    expect((await charges(plan.planId))[1]).toMatchObject({ status: 'paid', pence: 3000 });
    expect(await cardsForBen(chargeId)).toEqual([]);
    expect(await planRow(plan.planId)).toMatchObject({ cardLast4: '1881' });
    expect(taken(plan.provider)).toEqual([3000, 3000]);

    // The months that passed while it was failed are taken now, one on each pass of the clock.
    await clock(plan, '2027-01-08');
    expect(taken(plan.provider)).toEqual([3000, 3000, 3000]);
    await clock(plan, '2027-01-08');
    await clock(plan, '2027-01-08');
    expect(await months(plan.planId)).toEqual([
      ['2026-10-07', 3000, 'paid'],
      ['2026-11-07', 3000, 'paid'],
      ['2026-12-07', 3000, 'paid'],
      ['2027-01-07', 3000, 'paid'],
    ]);
    expect(taken(plan.provider)).toEqual([3000, 3000, 3000, 3000]);
    await balanced();
  });
});

describe('the months skipped while a payment was failing', () => {
  const failFromNovember = async (plan: Plan) => {
    plan.provider.declineCards('insufficient_funds');
    for (const day of ['2026-11-07', '2026-11-10', '2026-11-14']) await clock(plan, day);
    expect((await charges(plan.planId))[1]).toMatchObject({ status: 'failed' });
  };
  const payWithNewCard = async (plan: Plan, day: string) => {
    plan.provider.declineCards(null);
    now = on(day);
    const { url } = await openCardPage(plan.money, {
      planId: plan.planId,
      successUrl: 'https://app.example.invalid/done',
      cancelUrl: 'https://app.example.invalid/cancelled',
      by: TEST,
      now,
    });
    const page = url.slice(url.lastIndexOf('/') + 1);
    plan.provider.completeCardPage(page, now, '1881');
    await completeCardPage(plan.money, page, now);
  };

  it('are each charged for the homes they had, and a month with none is passed over', async () => {
    const plan = await aPlan(2, 1);
    await failFromNovember(plan);
    const change = (propertyId: string, onPlan: boolean, day: string) =>
      scoped((scope) =>
        setPlanHome(scope, { planId: plan.planId, propertyId, onPlan, by: BY, now: on(day) }),
      );
    // No home from 7 December, and one added on 10 January: first charged on 7 February.
    await change(plan.homes[0]!, false, '2026-11-20');
    await change(plan.homes[1]!, true, '2027-01-10');

    await payWithNewCard(plan, '2027-02-08');
    for (let run = 0; run < 5; run += 1) await clock(plan, '2027-02-08');

    expect(await months(plan.planId)).toEqual([
      ['2026-10-07', 3000, 'paid'],
      ['2026-11-07', 3000, 'paid'],
      ['2027-02-07', 3000, 'paid'],
    ]);
    expect(taken(plan.provider)).toEqual([3000, 3000, 3000]);
    await balanced();
  });

  it('are still charged to a landlord who asked to leave, and the card goes once they are paid', async () => {
    const plan = await aPlan(1);
    await failFromNovember(plan);
    await scoped((scope) =>
      leavePlan(scope, { planId: plan.planId, leave: true, by: BY, now: on('2026-11-20') }),
    );
    await clock(plan, '2027-10-08');
    expect(await planRow(plan.planId)).toMatchObject({ status: 'ended', endReason: 'left' });
    expect(await charges(plan.planId)).toHaveLength(2);
    const ended = await t.admin<{ notice: string }>(
      "select payload->>'notice' as notice from queue.jobs where business_id = $1 and type = 'landlord_plan.notice' and payload->>'notice' like 'ended%'",
      [business.businessId],
    );
    expect(ended).toEqual([{ notice: 'ended_owing' }]);

    await payWithNewCard(plan, '2027-10-08');
    expect(await planRow(plan.planId)).toMatchObject({ cardLast4: '1881' });
    for (let run = 0; run < 13; run += 1) await clock(plan, '2027-10-08');

    expect((await months(plan.planId)).map(([start]) => start)).toEqual([
      '2026-10-07',
      '2026-11-07',
      '2026-12-07',
      '2027-01-07',
      '2027-02-07',
      '2027-03-07',
      '2027-04-07',
      '2027-05-07',
      '2027-06-07',
      '2027-07-07',
      '2027-08-07',
      '2027-09-07',
    ]);
    expect((await charges(plan.planId)).every((charge) => charge.status === 'paid')).toBe(true);
    expect(await planRow(plan.planId)).toMatchObject({ cardLast4: null, cardMethod: null });
    await balanced();
  });
});

describe('money taken for a month no longer owed', () => {
  it('is given back when the plan ends while the card is being charged', async () => {
    const before = await held();
    const plan = await aPlan(1);
    const given: Array<[string, number]> = [];
    const cards = plan.provider.cards;
    const provider: FakePaymentProvider = {
      ...plan.provider,
      cards: {
        ...cards,
        charge: async (request) => {
          const result = await cards.charge(request);
          await scoped((scope) => endPlansForErasure(scope, { landlordId: plan.landlordId, by: TEST, now }));
          return result;
        },
        refund: async (request) => {
          const refund = await cards.refund(request);
          given.push([refund.status, refund.amountPence]);
          return refund;
        },
      },
    };
    now = on('2026-11-07');
    await runLandlordPlanClock({ ...plan.money, provider }, now);

    expect(taken(plan.provider)).toEqual([3000, 3000]);
    expect(given).toEqual([['succeeded', 3000]]);
    expect((await months(plan.planId)).at(-1)).toEqual(['2026-11-07', 3000, 'void']);
    // Only the joining month stays in the books.
    expect((await held()) - before).toBe(3000);
    await balanced();
  });

  // Intent: HAO-1774 part effect-keys, this slice owns recovering an unwanted plan refund: one whose
  // answer was lost is held, and the clock reads it back from the provider, never asking twice.
  it('is given back once when the refund’s answer was lost, found by the clock reading the provider', async () => {
    const plan = await aPlan(1);
    const cards = plan.provider.cards;
    let reachable = false;
    const provider: FakePaymentProvider = {
      ...plan.provider,
      cards: {
        ...cards,
        charge: async (request) => {
          const result = await cards.charge(request);
          await scoped((scope) => endPlansForErasure(scope, { landlordId: plan.landlordId, by: TEST, now }));
          return result;
        },
        refund: async (request) => {
          await cards.refund(request);
          throw new Error('the connection dropped before the refund answered');
        },
        findRefund: async (request) => {
          if (!reachable) throw new Error('the provider could not be reached');
          return cards.findRefund!(request);
        },
      },
    };
    const unwanted = () =>
      scoped((scope) =>
        scope.tx
          .select({ state: schema.effectIntents.state, submissions: schema.effectIntents.submissions })
          .from(schema.effectIntents)
          .where(
            and(
              eq(schema.effectIntents.businessId, scope.businessId),
              eq(schema.effectIntents.operation, 'refund_unwanted_plan_payment'),
            ),
          ),
      );
    now = on('2026-11-07');
    await runLandlordPlanClock({ ...plan.money, provider }, now);
    expect(await unwanted()).toEqual([{ state: 'submitted_unknown', submissions: 1 }]);

    reachable = true;
    await runLandlordPlanClock({ ...plan.money, provider }, now);
    await runLandlordPlanClock({ ...plan.money, provider }, now);
    expect(await unwanted()).toEqual([{ state: 'confirmed', submissions: 1 }]);
    expect(plan.provider.cardRefunds()).toEqual([
      { reference: plan.provider.cardCharges()[1]!.reference, amountPence: 3000 },
    ]);
    expect(plan.provider.createCalls().filter((call) => call.kind === 'refund')).toHaveLength(1);
  });

  // Intent: HAO-1774 part effect-keys, the unwanted plan refund is owed in the same transaction that
  // finds the month unwanted, so a worker that stops before asking leaves it for the clock to send, once.
  it('is sent once by the clock when the worker stopped after finding it owed, before asking', async () => {
    const plan = await aPlan(1);
    const cards = plan.provider.cards;
    const provider: FakePaymentProvider = {
      ...plan.provider,
      cards: {
        ...cards,
        charge: async (request) => {
          const result = await cards.charge(request);
          await scoped((scope) => endPlansForErasure(scope, { landlordId: plan.landlordId, by: TEST, now }));
          return result;
        },
      },
    };
    const owed = `select state, submissions from effect_intents
      where business_id = $1 and operation = 'refund_unwanted_plan_payment'`;
    // Every transaction after the one that owed the refund fails, as a stopped worker's would.
    let stopped = false;
    const stopping = new Proxy(t.db, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key !== 'transaction' || typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          stopped ||= (await t.admin(owed, [business.businessId])).length > 0;
          if (stopped) throw new Error('the worker stopped');
          return (value as (...inner: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    now = on('2026-11-07');
    await expect(runLandlordPlanClock({ ...plan.money, db: stopping, provider }, now)).rejects.toThrow();
    expect(await t.admin(owed, [business.businessId])).toEqual([{ state: 'intent', submissions: 0 }]);
    expect(plan.provider.cardRefunds()).toEqual([]);

    await runLandlordPlanClock(plan.money, now);
    await runLandlordPlanClock(plan.money, now);
    expect(await t.admin(owed, [business.businessId])).toEqual([{ state: 'confirmed', submissions: 1 }]);
    expect(plan.provider.cardRefunds()).toEqual([
      { reference: plan.provider.cardCharges()[1]!.reference, amountPence: 3000 },
    ]);
    expect(plan.provider.createCalls().filter((call) => call.kind === 'refund')).toHaveLength(1);
  });
});

describe('reminders', () => {
  it('sends a yearly recap reminder seven days before month 11, and the other reminders once each (HAO-568)', async () => {
    const plan = await aPlan(1);
    for (let month = 1; month <= 24; month += 1) {
      if (month === 11 || month === 23) {
        const year = month === 11 ? '2027' : '2028';
        await clock(plan, `${year}-08-30`);
        await clock(plan, `${year}-08-31`);
        await clock(plan, `${year}-08-31`);
      }
      const day = new Date(Date.UTC(2026, 9 + month, 7)).toISOString().slice(0, 10);
      await clock(plan, day);
      await clock(plan, day);
    }
    const queued = await t.admin<{ day: string }>(
      "select to_char(run_at, 'YYYY-MM-DD') as day from queue.jobs where business_id = $1 and type = 'landlord_plan.notice' and payload->>'notice' = 'reminder' order by run_at",
      [business.businessId],
    );
    expect(queued.map((row) => row.day)).toEqual([
      '2027-04-07',
      '2027-08-31',
      '2028-04-07',
      '2028-08-31',
      '2028-10-07',
    ]);
  });
});

describe('each home pays the price it joined at (HAO-1043 part 1)', () => {
  const homeRows = (planId: string) =>
    t.admin<{ joined_pence: number; joined_room_fee_pence: number }>(
      'select joined_pence, joined_room_fee_pence from landlord_plan_homes where business_id = $1 and plan_id = $2 order by added_at, id',
      [business.businessId, planId],
    );

  it('records the price and room fee on each home that joins, and each month charges the sum of the recorded prices, keeping each home’s price on the charge', async () => {
    const plan = await aPlan(2);
    expect(await homeRows(plan.planId)).toEqual([
      { joined_pence: LANDLORD_PLAN.monthlyFeePence, joined_room_fee_pence: LANDLORD_PLAN.roomFeePence },
      { joined_pence: LANDLORD_PLAN.monthlyFeePence, joined_room_fee_pence: LANDLORD_PLAN.roomFeePence },
    ]);
    // One home joined earlier, at a price the plan no longer asks of new homes.
    await scoped(async (scope) => {
      const [row] = await scope.tx
        .select()
        .from(schema.landlordPlanHomes)
        .where(
          and(
            eq(schema.landlordPlanHomes.businessId, scope.businessId),
            eq(schema.landlordPlanHomes.planId, plan.planId),
          ),
        )
        .orderBy(asc(schema.landlordPlanHomes.addedAt), asc(schema.landlordPlanHomes.id))
        .limit(1);
      await scope.tx
        .update(schema.landlordPlanHomes)
        .set({ joinedPence: 2000, joinedRoomFeePence: 0 })
        .where(
          and(
            eq(schema.landlordPlanHomes.businessId, scope.businessId),
            eq(schema.landlordPlanHomes.id, row!.id),
          ),
        );
      await appendEvent(scope, {
        type: 'landlord_plan_home.added',
        actor: BY,
        subjectId: row!.id,
        payload: { planId: plan.planId, propertyId: row!.propertyId },
        idempotencyKey: `test-earlier-price:${row!.id}`,
        occurredAt: JOINED,
      });
    });
    await clock(plan, '2026-11-07');
    expect(await months(plan.planId)).toEqual([
      ['2026-10-07', 6000, 'paid'],
      ['2026-11-07', 5000, 'paid'],
    ]);
    expect((await charges(plan.planId)).map((charge) => charge.homePence)).toEqual([
      [3000, 3000],
      [2000, 3000],
    ]);
  });
});

describe('a home added to a plan agreed under version 3 (HAO-1043 part 1)', () => {
  it('records no room fee, because that landlord agreed to £30 a home', async () => {
    const plan = await aPlan(2, 1, 3);
    await scoped((scope) =>
      setPlanHome(scope, {
        planId: plan.planId,
        propertyId: plan.homes[1]!,
        onPlan: true,
        by: BY,
        now: on('2026-10-10'),
      }),
    );
    const fees = await t.admin<{ joined_room_fee_pence: number }>(
      'select joined_room_fee_pence from landlord_plan_homes where business_id = $1 and plan_id = $2',
      [business.businessId, plan.planId],
    );
    expect(fees).toHaveLength(2);
    expect(fees.map((row) => row.joined_room_fee_pence)).toEqual([0, 0]);
  });
});

describe('each let room after the first adds the room fee (agreement version 4)', () => {
  /** A home's let rooms as the landlord states them on their page or Ben corrects them: null is one household. */
  const letRooms = (propertyId: string, count: number | null, day: string) =>
    scoped(async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ letRooms: count })
        .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
      await appendEvent(scope, {
        type: 'home_facts.set',
        actor: BY,
        subjectId: propertyId,
        payload: { propertyId },
        idempotencyKey: `test-let-rooms:${propertyId}:${day}`,
        occurredAt: on(day),
      });
    });

  it('charges the rooms on record from the next month raised, and keeps each month at the price it took', async () => {
    const plan = await aPlan(2);
    await letRooms(plan.homes[0]!, 4, '2026-10-20');
    await clock(plan, '2026-11-07');
    await letRooms(plan.homes[0]!, null, '2026-11-20');
    await clock(plan, '2026-12-07');

    // £30 a home, and £30 + 3 × £5 = £45 for the home with 4 let rooms.
    expect(await months(plan.planId)).toEqual([
      ['2026-10-07', 6000, 'paid'],
      ['2026-11-07', 7500, 'paid'],
      ['2026-12-07', 6000, 'paid'],
    ]);
    const [shared, single] = plan.homes as [string, string];
    expect(
      (await charges(plan.planId)).map((charge) =>
        Object.fromEntries(charge.homes.map((home, i) => [home, charge.homePence[i]])),
      ),
    ).toEqual([
      { [shared]: 3000, [single]: 3000 },
      { [shared]: 4500, [single]: 3000 },
      { [shared]: 3000, [single]: 3000 },
    ]);
    expect(taken(plan.provider)).toEqual([6000, 7500, 6000]);
  });

  it('counts the rooms already on record in the month taken at joining', async () => {
    const landlord = await aLandlord(1);
    await letRooms(landlord.homes[0]!, 3, '2026-10-01');
    const { planId, provider } = await joinedPlan(t.db, business, {
      landlordId: landlord.landlordId,
      propertyIds: landlord.homes,
      at: JOINED,
    });

    expect(await months(planId)).toEqual([['2026-10-07', 4000, 'paid']]);
    expect(taken(provider)).toEqual([4000]);
  });

  it('keeps £30 for a shared house on a plan agreed under version 3, which has no room fee', async () => {
    const plan = await aPlan(1, 1, 3);
    await letRooms(plan.homes[0]!, 6, '2026-10-20');
    await clock(plan, '2026-11-07');

    expect(await months(plan.planId)).toEqual([
      ['2026-10-07', 3000, 'paid'],
      ['2026-11-07', 3000, 'paid'],
    ]);
  });
});

describe('the manager plan without visits (HAO-1043 part 4)', () => {
  const join = (landlordId: string, propertyIds: string[]) =>
    scoped((scope) =>
      startPlan(scope, {
        landlordId,
        agreementVersion: APPROVED.version,
        propertyIds,
        by: BY,
        now: JOINED,
        agreement: APPROVED,
        visits: false,
      }),
    );

  it('charges a manager the home price less £10 for each home, including a home added later', async () => {
    const manager = await aLandlord(2, 'manager');
    const provider = createFakePaymentProvider({ now: () => now });
    const { planId } = await joinedPlan(t.db, business, {
      landlordId: manager.landlordId,
      propertyIds: [manager.homes[0]!],
      at: JOINED,
      provider,
      visits: false,
    });
    await scoped((scope) =>
      setPlanHome(scope, {
        planId,
        propertyId: manager.homes[1]!,
        onPlan: true,
        by: BY,
        now: on('2026-10-10'),
      }),
    );
    const rows = await t.admin<{ joined_pence: number }>(
      'select joined_pence from landlord_plan_homes where business_id = $1 and plan_id = $2',
      [business.businessId, planId],
    );
    expect(rows.map((row) => row.joined_pence)).toEqual([2000, 2000]);
    expect((await planRow(planId)).visits).toBe(false);
    expect(await months(planId)).toEqual([['2026-10-07', 2000, 'paid']]);
  });

  it('is refused to a landlord who is not a property manager, and nothing is kept', async () => {
    const landlord = await aLandlord(1);
    await expect(join(landlord.landlordId, landlord.homes)).rejects.toMatchObject({ why: 'managers_only' });
    expect(
      await t.admin('select id from landlord_plans where landlord_id = $1', [landlord.landlordId]),
    ).toEqual([]);
  });
});

describe('the notice of a new agreement version, which the agreement promises 30 days ahead', () => {
  const termsNotices = (planId: string) =>
    t.admin<{ id: string }>(
      "select id from queue.jobs where business_id = $1 and type = 'landlord_plan.notice' and payload->>'notice' = 'terms_change' and payload->>'planId' = $2",
      [business.businessId, planId],
    );
  const runClock = async (
    plan: Plan,
    day: string,
    agreement: { version: number; approvedOn: string | null },
  ) => {
    now = on(day);
    await runLandlordPlanClock(plan.money, now, agreement);
  };

  it('goes once to a landlord on an earlier version and to nobody on the current one', async () => {
    const earlier = await aPlan(1, 1, 2);
    const current = await aPlan(1);
    const approved = { version: LANDLORD_AGREEMENT.version, approvedOn: '2026-12-09' };
    for (const plan of [earlier, current]) {
      await runClock(plan, '2026-11-07', approved);
      await runClock(plan, '2026-11-08', approved);
    }
    expect(await termsNotices(earlier.planId)).toHaveLength(1);
    expect(await termsNotices(current.planId)).toHaveLength(0);
  });

  it('goes to nobody while the captain has not approved the new version’s words', async () => {
    const earlier = await aPlan(1, 1, 2);
    const unapproved = { version: LANDLORD_AGREEMENT.version, approvedOn: null };
    await runClock(earlier, '2026-11-07', unapproved);
    expect(await termsNotices(earlier.planId)).toHaveLength(0);
  });
});

describe('leaving', () => {
  const leave = (plan: Plan, day: string) =>
    scoped((scope) => leavePlan(scope, { planId: plan.planId, leave: true, by: BY, now: on(day) }));

  it('pays every fee back inside 14 days and takes nothing more', async () => {
    const before = await held();
    const plan = await aPlan(2);
    await leave(plan, '2026-10-21');
    await refundCancelledFees(plan.money, on('2026-10-21'));
    expect(await refundCancelledFees(plan.money, on('2026-10-22'))).toBe(0);
    await clock(plan, '2026-11-07');

    expect(await months(plan.planId)).toEqual([['2026-10-07', 6000, 'refunded']]);
    expect(taken(plan.provider)).toEqual([6000]);
    expect((await held()) - before).toBe(0);
    expect(await planRow(plan.planId)).toMatchObject({
      status: 'ended',
      endReason: 'cooling_off',
      cardMethod: null,
      cardLast4: null,
    });
    await balanced();
  });

  it('after 14 days takes the first 12 months, ends with them and drops the saved card', async () => {
    const plan = await aPlan(1);
    await leave(plan, '2026-10-22');
    expect(await planRow(plan.planId)).toMatchObject({ status: 'active', endsOn: '2027-10-07' });
    for (const month of ['2026-11', '2026-12']) await clock(plan, `${month}-07`);
    for (let month = 1; month <= 11; month += 1) {
      const day = new Date(Date.UTC(2027, month - 1, 7)).toISOString().slice(0, 10);
      await clock(plan, day);
    }

    expect(await planRow(plan.planId)).toMatchObject({
      status: 'ended',
      endReason: 'left',
      cardMethod: null,
    });
    expect(taken(plan.provider)).toHaveLength(12);
    expect((await charges(plan.planId)).at(-1)).toMatchObject({ periodStart: '2027-09-07', status: 'paid' });
    await balanced();
  });

  it('is the same once pressed twice: one end date, and the fee paid back once', async () => {
    const later = await aPlan(1);
    await leave(later, '2026-10-22');
    await leave(later, '2026-10-23');
    expect(await planRow(later.planId)).toMatchObject({ status: 'active', endsOn: '2027-10-07' });
    expect(
      await t.admin("select 1 from events where type = 'landlord_plan.leaving' and subject_id = $1", [
        later.planId,
      ]),
    ).toHaveLength(1);

    const early = await aPlan(1);
    await leave(early, '2026-10-21');
    await leave(early, '2026-10-21');
    await refundCancelledFees(early.money, on('2026-10-21'));
    await refundCancelledFees(early.money, on('2026-10-21'));
    expect(await months(early.planId)).toEqual([['2026-10-07', 3000, 'refunded']]);
    expect(taken(early.provider)).toEqual([3000]);
  });

  it('after the first year ends at the end of the month paid for, and takes nothing more', async () => {
    const plan = await aPlan(1);
    for (let month = 1; month <= 13; month += 1) {
      const day = new Date(Date.UTC(2026, 9 + month, 7)).toISOString().slice(0, 10);
      await clock(plan, day);
    }
    expect(taken(plan.provider)).toHaveLength(14);

    await leave(plan, '2027-11-20');
    expect(await planRow(plan.planId)).toMatchObject({ status: 'active', endsOn: '2027-12-07' });
    await clock(plan, '2027-12-07');
    await clock(plan, '2028-01-07');

    expect(await planRow(plan.planId)).toMatchObject({
      status: 'ended',
      endReason: 'left',
      cardMethod: null,
    });
    expect(taken(plan.provider)).toHaveLength(14);
    expect((await charges(plan.planId)).at(-1)).toMatchObject({ periodStart: '2027-11-07', status: 'paid' });
    await balanced();
  });
});
