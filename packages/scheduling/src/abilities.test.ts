/**
 * What a handyman says he can do (HAO-869 part 4): one event per change to an answer, none for the
 * same answer again, and Ben taking a yes away.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { JOB_SUBCATEGORIES, partyActor, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { abilitiesOf, answerAbility, answeredAll, coversNeeds, loadAbilities } from './abilities';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const handyman = () => seeded.first.parties.contractor;
const events = (scope: BusinessScope, partyId: string) =>
  scope.tx
    .select({ payload: schema.events.payload, actor: schema.events.actor })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'handyman.ability_answered'),
        eq(schema.events.partyId, partyId),
      ),
    );

it('records one event for each change to an answer and none for the same answer again', async () => {
  const partyId = handyman();
  const own = partyActor(partyId);
  const before = await inFirst((scope) => events(scope, partyId));
  await inFirst(async (scope) => {
    const base = { partyId, subcategory: 'taps', by: 'handyman', actor: own } as const;
    await answerAbility(scope, { ...base, answer: 'yes' });
    await answerAbility(scope, { ...base, answer: 'yes' });
    await answerAbility(scope, { ...base, answer: 'no' });
    await answerAbility(scope, { ...base, answer: 'yes' });
  });
  const added = (await inFirst((scope) => events(scope, partyId))).slice(before.length);
  expect(added.map((row) => (row.payload as { answer: string }).answer)).toEqual(['yes', 'no', 'yes']);
  expect(await inFirst((scope) => abilitiesOf(scope, partyId))).toContainEqual({
    subcategory: 'taps',
    answer: 'yes',
  });
});

it("lets Ben take a yes away, recorded as the desk's, and leaves a no where it is", async () => {
  const partyId = handyman();
  const ben = systemActor('desk-test');
  await inFirst(async (scope) => {
    await answerAbility(scope, {
      partyId,
      subcategory: 'toilet_parts',
      answer: 'yes',
      by: 'handyman',
      actor: partyActor(partyId),
    });
    await answerAbility(scope, {
      partyId,
      subcategory: 'toilet_parts',
      answer: 'no',
      by: 'desk',
      actor: ben,
    });
  });
  const rows = await inFirst((scope) => events(scope, partyId));
  expect(rows.at(-1)?.payload).toMatchObject({ subcategory: 'toilet_parts', answer: 'no', by: 'desk' });
  expect((await inFirst(loadAbilities)).get(partyId)?.get('toilet_parts')).toBe('no');
});

it('counts a handyman as having answered everything only when every sub-category has an answer', () => {
  const all = new Map(JOB_SUBCATEGORIES.map((key) => [key, 'no' as const]));
  expect(answeredAll(all)).toBe(true);
  all.delete('taps');
  expect(answeredAll(all)).toBe(false);
  expect(answeredAll(undefined)).toBe(false);
});

it('covers a job on the answers once any is given, and on the old ticks before', () => {
  const needs = {
    skills: ['plumbing', 'other'],
    quoteSkills: ['plumbing', 'other'],
    subcategories: ['taps'],
    subcategorySkills: ['plumbing'],
  };
  expect(coversNeeds(needs, ['plumbing', 'other'], undefined)).toBe(true);
  expect(coversNeeds(needs, ['other'], new Map([['taps', 'yes' as const]]))).toBe(true);
  expect(coversNeeds(needs, ['other'], new Map([['taps', 'no' as const]]))).toBe(false);
  expect(coversNeeds(needs, [], new Map([['taps', 'yes' as const]]))).toBe(false);
});
