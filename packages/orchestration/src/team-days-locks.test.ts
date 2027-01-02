/**
 * Intent: HAO-2209, the lock order before team days are turned on. A team day can write any two diaries, found
 * only once the day is weighed, so its booking takes the business's capacity lock and then every diary it could
 * write, in id order, before it reads any: two bookings then never each hold a diary the other waits for. This
 * holds a diary on one session and reads, while the booking waits for it on another, every lock the booking
 * already holds. A real PostgreSQL, since PGlite has one connection and cannot make a session wait.
 * Invented handymen and a job that needs a tiler and a plumber.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCheckout, paymentTermsOf } from '@handy-os/money';
import { REPAIR_LINES } from '@handy-os/money/testing';
import { approveOrEditQuote, decideQuoteLines, overrideInstantPrice } from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { lockDiary } from '@handy-os/scheduling';
import { attachClaimCheckout, instantBookingPaid, startInstantBooking, vetHandyman } from './picks';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob } from './testing';

const BY = systemActor('team-days-locks-test');
/** Tuesday 6 October 2026, 10:00 in the UK; Friday is the day she picks. */
const NOW = new Date('2026-10-06T09:00:00Z');
const FRIDAY = '2026-10-09';
/** Two hours on: her twenty-minute hold has lapsed, so her payment must hold the day again. */
const PAID_AT = new Date(NOW.getTime() + 2 * 3_600_000);

let t: TestDatabase;
let seeded: SeededBusinesses;
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

beforeAll(async () => {
  t = await realPostgres('team_days_locks');
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterAll(async () => t?.close());

async function vetted(skills: string[]): Promise<string> {
  const partyId = await addTestHandyman(t.db, seeded.first, { skills, now: NOW });
  await inFirst((scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
  );
  return partyId;
}

const business = () => `days:${seeded.first.businessId}`;
const diary = (partyId: string) => `diary:${seeded.first.businessId}:${partyId}`;

/** Every advisory lock held or asked for under these names, with who holds or asks for it. */
const advisoryLocks = (names: string[]) =>
  t.admin<{ name: string; granted: boolean; pid: number }>(
    `with k as (select name, hashtextextended(name, 0) as key from unnest($1::text[]) as name)
     select k.name, l.granted, l.pid
       from pg_locks l
       join k on l.locktype = 'advisory' and l.objsubid = 1
        and l.classid = ((k.key >> 32) & 4294967295)::oid
        and l.objid = (k.key & 4294967295)::oid`,
    [names],
  );

class RolledBack extends Error {}

/**
 * Runs `book` while another session holds `partyId`'s diary, rolled back after, and returns the locks its
 * session had been granted while it waited for that diary; null when it never waited for it.
 */
async function heldWhileWaiting(
  partyId: string,
  book: (scope: BusinessScope) => Promise<unknown>,
  names: string[],
): Promise<string[] | null> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let taken!: () => void;
  const isTaken = new Promise<void>((resolve) => (taken = resolve));
  const probe = inFirst(async (scope) => {
    await lockDiary(scope, partyId);
    taken();
    await released;
  });
  await isTaken;
  let settled = false;
  const booking = inFirst(async (scope) => {
    await book(scope);
    throw new RolledBack();
  }).finally(() => (settled = true));
  let seen: string[] | null = null;
  for (let i = 0; i < 400 && !seen && !settled; i++) {
    const locks = await advisoryLocks(names);
    const waiter = locks.find((lock) => lock.name === diary(partyId) && !lock.granted);
    if (waiter) seen = locks.filter((l) => l.pid === waiter.pid && l.granted).map((l) => l.name);
    else await new Promise((resolve) => setTimeout(resolve, 25));
  }
  release();
  await probe;
  await expect(booking).rejects.toBeInstanceOf(RolledBack);
  return seen;
}

describe('a team day’s diary locks', () => {
  it('takes the capacity lock, then every diary it may write in id order, when she books and when she pays', async () => {
    await inFirst((scope) => setAllocationSetting(scope, 'allocation.team_days', 'only_when_needed', BY));
    // The lead's id sorts after the partner's, so taking the two in the order the booking writes them, lead
    // first, would be out of order. A painter nobody needs is a diary the booking may not skip either.
    const plumber = await vetted(['plumbing']);
    let tiler = await vetted(['tiling']);
    while (tiler < plumber) tiler = await vetted(['tiling']);
    const painter = await vetted(['painting']);
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: [],
      minutes: 60,
      postcode: 'NG1 1AA',
    });
    const quote = await inFirst((scope) =>
      draftTestQuote(
        scope,
        jobId,
        [
          { title: 'Tile the bathroom floor', category: 'tiling', pricePence: 60_000, minutes: 300 },
          { title: 'Swap a tap', category: 'plumbing_minor', pricePence: 9_000, minutes: 60 },
        ],
        NOW,
      ),
    );
    await inFirst((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));
    await approveOrEditQuote(
      t.db,
      seeded.first,
      { versionId: quote.versionId, byPartyId: seeded.first.parties.operator },
      NOW,
    );
    const sold = { versionId: quote.versionId, lineKeys: ['line_1', 'line_2'] };
    const book = (scope: BusinessScope) =>
      startInstantBooking(
        scope,
        {
          jobId,
          day: FRIDAY,
          slot: 'full_day',
          by: BY,
          minutes: 360,
          holdMinutes: 20,
          quoteVersionId: quote.versionId,
          tier: 'pick_a_day',
          sold,
        },
        NOW,
      );
    const handymen = await t.admin<{ party_id: string }>(
      `select party_id from contractor_profiles where business_id = $1`,
      [seeded.first.businessId],
    );
    const names = [business(), ...handymen.map((row) => diary(row.party_id))];
    const ours = [tiler, plumber, painter].sort();

    const expectInOrder = (waitingFor: string, held: string[] | null) => {
      expect(held).not.toBeNull();
      expect(held).toContain(business());
      const diaries = held!.filter((name) => name !== business()).map((name) => name.split(':')[2]!);
      for (const partyId of diaries) expect(partyId < waitingFor).toBe(true);
      for (const partyId of ours.filter((id) => id < waitingFor)) expect(diaries).toContain(partyId);
    };

    for (const partyId of ours) expectInOrder(partyId, await heldWhileWaiting(partyId, book, names));

    // Her booking and her answers stand; her hold lapses before she pays, so the payment books the day again.
    const checkoutId = await inFirst(async (scope) => {
      const { claimId } = await book(scope);
      await decideQuoteLines(scope, { versionId: quote.versionId, declined: [], by: BY });
      const { checkout } = await openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: quote.versionId,
          lines: REPAIR_LINES,
          bookingId: null,
          paymentOption: 'pay_in_full',
          expiresAt: new Date(NOW.getTime() + 3 * 3_600_000),
          terms: paymentTermsOf(30, 5),
          by: BY,
        },
        NOW,
      );
      await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW);
      return checkout.id;
    });
    const pay = (scope: BusinessScope) => instantBookingPaid(scope, { jobId, checkoutId }, PAID_AT);

    for (const partyId of ours) expectInOrder(partyId, await heldWhileWaiting(partyId, pay, names));
  }, 180_000);
});
