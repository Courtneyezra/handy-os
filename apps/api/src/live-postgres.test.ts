/**
 * The live desk against a private real PostgreSQL (HAO-525 part 2): the notice an event commits
 * travels through the one LISTEN connection and the hub to an open stream over HTTP, and a dropped
 * listener makes the open streams end so browsers read everything again. PGlite has no pooled LISTEN.
 */
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DESK_LIVE_ROUTE, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { listenToEvents } from '@handy-os/db/production';
import { realPostgres, seedTestBusinesses, type RealPostgres } from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { createApp } from './app';
import { listenHttp } from './http';
import { createNoticeHub } from './live';

let t: RealPostgres;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
beforeAll(async () => {
  t = await realPostgres();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const newParty = async (scope: BusinessScope): Promise<string> => {
  const id = randomUUID();
  await scope.tx.insert(schema.parties).values({
    id,
    businessId: scope.businessId,
    kind: 'person',
    displayName: 'Invented Customer',
    createdFrom: 'seed',
  });
  await appendEvent(scope, {
    type: 'party.created',
    actor: systemActor('live-test'),
    subjectId: id,
    payload: { kind: 'person', createdFrom: 'seed' },
    idempotencyKey: `live:${id}`,
  });
  return id;
};

/** A change of a different type from `party.created`, so a notice for the wrong change is told apart. */
const nameConfirmed = (scope: BusinessScope, id: string) =>
  appendEvent(scope, {
    type: 'party.name_confirmed',
    actor: systemActor('live-test'),
    subjectId: id,
    payload: {},
    idempotencyKey: `live-name:${id}`,
  });

it('carries a committed change to an open stream, never a rolled-back one, and ends streams after a listener drop', async () => {
  const hub = createNoticeHub();
  let resumed = 0;
  const listener = listenToEvents(
    t.pool,
    (notice) => hub.publish(notice),
    () => {
      resumed += 1;
      hub.endAll();
    },
  );
  const server = listenHttp(
    createApp({
      auth: {
        db: t.db,
        provider: createStubAuthProvider({
          operator: {
            provider: 'clerk',
            subject: seeded.first.operatorLogin.subject,
            expiresAt: new Date(Date.now() + 600_000),
          },
        }),
        clerkWebhookSigningSecret: null,
      },
      live: hub,
    }),
    0,
    '127.0.0.1',
  );
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await vi.waitFor(async () =>
      expect(
        (
          await t.admin(
            "select count(*)::int as n from pg_stat_activity where datname = current_database() and query like 'LISTEN%'",
          )
        )[0]?.n,
      ).toBe(1),
    );
    const known = await withBusiness(t.db, seeded.first, newParty);
    const response = await fetch(`${base}${DESK_LIVE_ROUTE.path}?business=${seeded.first.businessId}`, {
      headers: { cookie: '__session=operator' },
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const read = async () => {
      const { value, done } = await reader.read();
      if (!done) text += decoder.decode(value);
      return done;
    };
    await read();

    // The wrong changes are party.created; the one that must arrive is party.name_confirmed. The
    // stream is read until it arrives, so a notice for a wrong change sent first would be seen.
    await expect(
      withBusiness(t.db, seeded.first, async (scope) => {
        await newParty(scope);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    await withBusiness(t.db, seeded.second, newParty);
    await withBusiness(t.db, seeded.first, (scope) => nameConfirmed(scope, known));
    await vi.waitFor(async () => {
      await read();
      expect(text).toContain('"type":"party.name_confirmed"');
    });
    expect(text).not.toContain('party.created');
    expect(text.match(/event: notice/g)).toHaveLength(1);

    // Drop the listener's connection: it comes back, and every open stream ends.
    await t.admin(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and query like 'LISTEN%' and pid <> pg_backend_pid()",
    );
    await vi.waitFor(() => expect(resumed).toBe(1), { timeout: 10_000 });
    while (!(await read())) {
      // reads until the stream is ended by the hub
    }
  } finally {
    listener.close();
    server.closeAllConnections();
  }
}, 60_000);
