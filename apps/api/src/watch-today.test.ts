/**
 * Intent: HAO-1113's watch skill clears a held card once its job has ended, and the card leaves Ben's
 * Today queue and his 8am brief with it, while a card that asks a person something stays. Each card
 * is read where Ben reads it: the queue behind Today and the brief's list of what needs him.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseAddressMissing, raiseException, transitionJobStage } from '@handy-os/desk';
import { watchStuckWork } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deskBrief } from './views/brief';
import { exceptionsQueue } from './views/desk';

/** Tuesday 6 October 2026, 08:30 in the UK. */
const NOW = new Date('2026-10-06T07:30:00Z');
const BY = systemActor('watch-today-test');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 300_000);
afterAll(() => t?.close());

/** The job's cards on Today's queue, by reason, with the id the brief lists each under. */
const todayCards = () =>
  withBusiness(t.db, business, async (scope) =>
    (await exceptionsQueue(scope, NOW)).items
      .filter((item) => item.job?.jobId === business.jobId)
      .map((item) => ({ reason: 'reason' in item ? item.reason : item.kind, id: item.id })),
  );
const idsInBrief = () =>
  withBusiness(t.db, business, async (scope) =>
    (await deskBrief(scope, NOW, business.parties.operator)).items.map((item) => item.id),
  );

describe('a held card whose job has ended', () => {
  it('leaves Today and the brief when the watch clears it, and a card that needs a person stays', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await raiseAddressMissing(scope, { jobId: business.jobId, by: BY, at: NOW });
      await raiseException(scope, {
        jobId: business.jobId,
        kind: 'held',
        reason: 'late_no_day',
        context: {},
        key: 'held:late_no_day:watch-today',
        by: BY,
        at: NOW,
      });
    });
    const cards = await todayCards();
    const address = cards.find((card) => card.reason === 'address_missing')!;
    const person = cards.find((card) => card.reason === 'late_no_day')!;
    expect(address).toBeDefined();
    expect(person).toBeDefined();
    expect(await idsInBrief()).toEqual(expect.arrayContaining([address.id, person.id]));

    // The job lives: a sweep leaves both cards where they are.
    await watchStuckWork(t.db, business, { now: NOW });
    expect((await todayCards()).map((card) => card.id).sort()).toEqual([address.id, person.id].sort());
    expect(await idsInBrief()).toEqual(expect.arrayContaining([address.id, person.id]));

    // A plain stage move, not Ben's cancel, which would clear placement cards by itself.
    await withBusiness(t.db, business, (scope) =>
      transitionJobStage(scope, {
        jobId: business.jobId,
        to: 'cancelled',
        by: BY,
        evidence: 'test',
        at: NOW,
      }),
    );
    expect((await todayCards()).map((card) => card.id)).toContain(address.id);
    expect(await watchStuckWork(t.db, business, { now: NOW })).toMatchObject({ cleared: 1, closed: 0 });

    expect(await todayCards()).toEqual([person]);
    const inBrief = await idsInBrief();
    expect(inBrief).toContain(person.id);
    expect(inBrief).not.toContain(address.id);
  });
});
