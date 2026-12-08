/**
 * The on-call rota (HAO-765's plan, piece 2): a handyman marks nights, and the resolver answers who
 * is on call. A night runs 18:00 to 08:00 UK time, bank holidays included. Invented people only.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { assignRole } from '@handy-os/identity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearOnCallNight, nightOf, onCallAt, onCallForNight, setOnCallNight } from './on-call';

const NOW = new Date('2026-12-08T09:00:00Z');
const by = systemActor('on-call-test');

/** A handyman with a name and the contractor role, in the first business. */
const handyman = (
  t: Awaited<ReturnType<typeof createTestDatabase>>,
  business: Parameters<typeof withBusiness>[1],
  name: string,
) =>
  withBusiness(t.db, business, async (scope) => {
    const partyId = randomUUID();
    await scope.tx
      .insert(schema.parties)
      .values({
        id: partyId,
        businessId: scope.businessId,
        kind: 'person',
        displayName: name,
        createdFrom: 'staff',
      });
    await appendEvent(scope, {
      type: 'party.created',
      actor: by,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `on-call-test:party:${partyId}`,
    });
    await assignRole(scope, { partyId, role: 'contractor', by });
    return partyId;
  });

describe('which night an instant is in', () => {
  it.each([
    ['2026-12-08T17:59:00Z', null],
    ['2026-12-08T18:00:00Z', '2026-12-08'],
    ['2026-12-09T07:59:00Z', '2026-12-08'],
    ['2026-12-09T08:00:00Z', null],
    // British Summer Time: 18:00 on the clock is 17:00 UTC.
    ['2026-07-10T16:59:00Z', null],
    ['2026-07-10T17:00:00Z', '2026-07-10'],
    // Easter Monday, 6 April 2026: a bank holiday night is a night like any other.
    ['2026-04-06T20:00:00Z', '2026-04-06'],
  ])('%s is in night %s', (instant, night) => {
    expect(nightOf(new Date(instant))).toBe(night);
  });
});

describe('who is on call', () => {
  let t: Awaited<ReturnType<typeof createTestDatabase>>;
  let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
  let ana: string;
  let bo: string;
  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
    ana = await handyman(t, seeded.first, 'Ana Sample');
    bo = await handyman(t, seeded.first, 'Bo Sample');
  }, 120_000);
  afterAll(() => t.close());
  const scoped = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, run);

  it('names the handymen who marked the night, in the order they marked it, and nobody else', async () => {
    const names = await scoped(async (scope) => {
      await setOnCallNight(scope, { partyId: bo, night: '2026-12-12', by }, new Date('2026-12-08T09:00:00Z'));
      await setOnCallNight(
        scope,
        { partyId: ana, night: '2026-12-12', by },
        new Date('2026-12-08T10:00:00Z'),
      );
      return [
        (await onCallForNight(scope, '2026-12-12')).map((h) => h.name),
        await onCallForNight(scope, '2026-12-13'),
      ];
    });
    expect(names).toEqual([['Bo Sample', 'Ana Sample'], []]);
  });

  it('answers by the instant: the small hours belong to the night before, daytime to nobody', async () => {
    const answers = await scoped(async (scope) => [
      (await onCallAt(scope, new Date('2026-12-13T02:00:00Z'))).length,
      (await onCallAt(scope, new Date('2026-12-12T12:00:00Z'))).length,
      (await onCallAt(scope, new Date('2026-12-12T22:00:00Z'))).length,
    ]);
    expect(answers).toEqual([2, 0, 2]);
  });

  it('drops a night taken back, and picks it up again when marked again', async () => {
    const counts = await scoped(async (scope) => {
      const first = await clearOnCallNight(scope, { partyId: ana, night: '2026-12-12', by }, NOW);
      const again = await clearOnCallNight(scope, { partyId: ana, night: '2026-12-12', by }, NOW);
      const after = (await onCallForNight(scope, '2026-12-12')).map((h) => h.name);
      const back = await setOnCallNight(scope, { partyId: ana, night: '2026-12-12', by }, NOW);
      const marked = await setOnCallNight(scope, { partyId: ana, night: '2026-12-12', by }, NOW);
      return [first.changed, again.changed, after, back.changed, marked.changed];
    });
    expect(counts).toEqual([true, false, ['Bo Sample'], true, false]);
  });

  it('keeps one business’s rota out of the other’s', async () => {
    const other = await withBusiness(t.db, seeded.second, (scope) => onCallForNight(scope, '2026-12-12'));
    expect(other).toEqual([]);
  });
});
