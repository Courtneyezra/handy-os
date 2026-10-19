import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { conversationThreadHolds } from './thread-hold';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

function observeLocks(scope: BusinessScope, locked: unknown[]): BusinessScope {
  const wrap = (query: object, table?: unknown, locking = false): object =>
    new Proxy(query, {
      get(target, method) {
        const value: unknown = Reflect.get(target, method);
        if (typeof value !== 'function') return value;
        if (method === 'then') {
          if (locking) locked.push(table);
          return value.bind(target);
        }
        return (...args: unknown[]) => {
          const next: unknown = Reflect.apply(value, target, args);
          return next && typeof next === 'object'
            ? wrap(next, method === 'from' ? args[0] : table, locking || method === 'for')
            : next;
        };
      },
    });
  return {
    ...scope,
    tx: new Proxy(scope.tx, {
      get(target, method) {
        const value: unknown = Reflect.get(target, method);
        if (typeof value !== 'function') return value;
        return method === 'select'
          ? (...args: unknown[]) => wrap(Reflect.apply(value, target, args))
          : value.bind(target);
      },
    }),
  };
}

it('takes and releases with job and customer locks before the conversation lock', async () => {
  for (const action of ['take', 'take', 'release', 'release'] as const) {
    const locked: unknown[] = [];
    const result = await withBusiness(t.db, seeded.first, (scope) =>
      conversationThreadHolds[action](observeLocks(scope, locked), {
        conversationId: seeded.first.conversationId,
        by: partyActor(seeded.first.parties.operator),
        at: new Date('2026-10-06T10:00:00Z'),
      }),
    );
    expect(result?.state.held).toBe(action === 'take');
    expect(locked.slice(0, 3)).toEqual([schema.jobs, schema.parties, schema.conversations]);
  }
});
