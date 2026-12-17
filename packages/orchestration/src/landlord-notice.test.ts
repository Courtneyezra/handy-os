/**
 * The words a landlord on the plan is sent. The intent is change 5 of the approved landlord plan
 * (monthly fee): a failed payment tells the landlord how to change their card and that nothing is
 * booked without asking until it is paid, and the agreement's wording that a reminder says the
 * monthly price and where to leave and goes to nobody who has asked to leave. The real notice over an
 * embedded Postgres and the fake card and message providers; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { createFakeProviders, triedThroughSuspension, type FakeProviders } from '@handy-os/comms/testing';
import { LANDLORD_PLAN_WORDS, queueMaxAttempts, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { createFakePaymentProvider, leavePlan, runLandlordPlanClock } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendLandlordPlanNotice } from './landlord-notice';
import { landlordRecapOfLink } from './landlord-recap-link';

const BY = systemActor('landlord-notice-test');
const ORIGIN = 'https://app.example.invalid';
const JOINED = new Date('2026-10-07T10:00:00Z');
const on = (day: string) => new Date(`${day}T10:00:00Z`);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let serial = 960;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

async function aPlan() {
  const phone = `+447700900${serial++}`;
  const { landlordId, homes } = await withBusiness(t.db, business, async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, { ...writing, name: 'Robin Example', phone, kind: 'landlord' });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${serial} Test Road, Beeston, NG9 2AB`,
      tenants: [],
    });
    return { landlordId: landlord.landlordId, homes: [home.propertyId] };
  });
  const provider = createFakePaymentProvider({ now: () => JOINED });
  const { planId } = await joinedPlan(t.db, business, {
    landlordId,
    propertyIds: homes,
    at: JOINED,
    provider,
  });
  return { planId, phone, provider, landlordId, homes };
}

const told = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

const notice = (planId: string, kind: 'payment_failed' | 'reminder', at: Date) =>
  sendLandlordPlanNotice(
    t.db,
    business,
    { planId, notice: kind, key: `${kind}:${at.toISOString()}` },
    { providers, now: () => at, publicSiteOrigin: ORIGIN },
  );

describe('a landlord whose monthly payment did not go through', () => {
  it('is told how to change their card and that nothing is booked without asking until it is paid', async () => {
    const plan = await aPlan();
    // Nothing is owed yet, so there is nothing to tell.
    expect(await notice(plan.planId, 'payment_failed', on('2026-11-06'))).toBe('not_due');

    plan.provider.declineCards('insufficient_funds');
    await runLandlordPlanClock({ db: t.db, context: business, provider: plan.provider }, on('2026-11-07'));

    expect(await notice(plan.planId, 'payment_failed', on('2026-11-07'))).toBe('sent');
    expect(told(plan.phone)).toContain(
      `Hi Robin, the monthly payment for your landlord plan did not go through. We will try again. You can change your card here: ${ORIGIN}/my-homes/plan Until it is paid we will ask you before booking any repair.`,
    );
  });
});

describe('a landlord’s reminder', () => {
  it('says the monthly price and where to leave', async () => {
    const plan = await aPlan();

    expect(await notice(plan.planId, 'reminder', on('2027-04-07'))).toBe('sent');
    expect(told(plan.phone)).toEqual([
      `Hi Robin, a reminder that you pay a month for each home on your Handy Services landlord plan: the price it joined at, and £5 more for each let room after the first in a house let room by room. You can see your payments or leave here: ${ORIGIN}/my-homes/plan`,
    ]);
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('goes on the last try of its job while Twilio refuses every send before it', async () => {
    const plan = await aPlan();
    const at = on('2027-04-07');
    const tries = queueMaxAttempts('landlord_plan.notice');
    const reminded = await triedThroughSuspension(tries, (suspended) =>
      sendLandlordPlanNotice(
        t.db,
        business,
        { planId: plan.planId, notice: 'reminder', key: `${plan.planId}:2027-04` },
        { providers: suspended, now: () => at, publicSiteOrigin: ORIGIN },
      ),
    );
    expect(reminded.outcomes).toEqual([
      ...Array<{ threw: string }>(tries - 1).fill({
        threw: 'the landlord has not been told of their plan (retry)',
      }),
      'sent',
    ]);
    expect(reminded.sent).toEqual([
      expect.objectContaining({
        to: plan.phone,
        body: `Hi Robin, a reminder that you pay a month for each home on your Handy Services landlord plan: the price it joined at, and £5 more for each let room after the first in a house let room by room. You can see your payments or leave here: ${ORIGIN}/my-homes/plan`,
      }),
    ]);
  });

  it('sends the first-year recap with the moved reminder and keeps the original link on a retry (HAO-568)', async () => {
    const plan = await aPlan();
    const at = on('2027-03-01');
    await withBusiness(t.db, business, async (scope) => {
      const visitId = randomUUID();
      await scope.tx.insert(schema.homeVisits).values({
        id: visitId,
        businessId: scope.businessId,
        landlordId: plan.landlordId,
        propertyId: plan.homes[0]!,
        status: 'done',
        dueOn: '2027-03-01',
        day: '2027-03-01',
        slot: 'am',
        contractorPartyId: business.parties.contractor,
        bookedBy: BY,
        bookedAt: at,
        bookingNo: 1,
        startedAt: at,
        finishedAt: at,
        finishedBy: business.parties.contractor,
      });
      await appendEvent(scope, {
        type: 'home_visit.finished',
        actor: BY,
        subjectId: visitId,
        payload: {},
        idempotencyKey: `notice-visit:${visitId}`,
        occurredAt: at,
      });
    });
    const send = () =>
      sendLandlordPlanNotice(
        t.db,
        business,
        { planId: plan.planId, notice: 'reminder', key: `${plan.planId}:11` },
        { providers, now: () => on('2027-08-31'), publicSiteOrigin: ORIGIN },
      );
    expect(await send()).toBe('sent');
    await send();
    const messages = told(plan.phone);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('your year in review');
    expect(messages[0]).toContain('each home monthly at its joining price and terms');
    const token = messages[0]!.match(/\/landlord-recap\/([A-Za-z0-9_-]{44})/)?.[1];
    expect(token).toBeDefined();
    const view = await withBusiness(t.db, business, (scope) =>
      landlordRecapOfLink(scope, token!, on('2027-08-31')),
    );
    expect(view?.homes).toEqual([expect.objectContaining({ propertyId: plan.homes[0], visits: 1 })]);
  });

  it('still sends the ordinary reminder when there is no activity to recap (HAO-568)', async () => {
    const plan = await aPlan();
    const result = await sendLandlordPlanNotice(
      t.db,
      business,
      { planId: plan.planId, notice: 'reminder', key: `${plan.planId}:11` },
      { providers, now: () => on('2027-08-31'), publicSiteOrigin: ORIGIN },
    );
    expect(result).toBe('sent');
    expect(told(plan.phone)).toEqual([
      LANDLORD_PLAN_WORDS.reminder.replace('{{1}}', 'Robin').replace('{{2}}', `${ORIGIN}/my-homes/plan`),
    ]);
  });

  it('goes to nobody who has asked to leave', async () => {
    const plan = await aPlan();
    await withBusiness(t.db, business, (scope) =>
      leavePlan(scope, { planId: plan.planId, leave: true, by: BY, now: on('2026-10-22') }),
    );

    expect(await notice(plan.planId, 'reminder', on('2027-04-07'))).toBe('not_due');
    expect(told(plan.phone)).toEqual([]);
  });
});
