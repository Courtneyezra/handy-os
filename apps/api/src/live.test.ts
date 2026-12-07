/**
 * The desk's live stream (HAO-525 part 2), read over a real HTTP listener the way the browser's
 * EventSource reads it: a session cookie and the business in the query, since it can send no header.
 */
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DESK_LIVE_ROUTE } from '@handy-os/contracts';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { createApp } from './app';
import { listenHttp } from './http';
import { createNoticeHub } from './live';

let t: TestDatabase;
let business: string;
let other: string;
let subject: string;
beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first.businessId;
  other = seeded.second.businessId;
  subject = seeded.first.operatorLogin.subject;
});
afterAll(() => t.close());

const auth = () => ({
  db: t.db,
  provider: createStubAuthProvider({
    operator: { provider: 'clerk', subject, expiresAt: new Date(Date.now() + 60_000) },
  }),
  clerkWebhookSigningSecret: null,
});

async function serve(options: { live?: ReturnType<typeof createNoticeHub> }) {
  const server = listenHttp(createApp({ auth: auth(), liveHeartbeatMs: 50, ...options }), 0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, stop: () => server.closeAllConnections() };
}
const live = (base: string, cookie = '__session=operator', as = business) =>
  fetch(`${base}${DESK_LIVE_ROUTE.path}?business=${as}`, { headers: { cookie } });

/** Read the stream until `done` says it has what it needs. */
async function readUntil(response: Response, done: (text: string) => boolean): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!done(text)) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    text += decoder.decode(value);
  }
  await reader.cancel();
  return text;
}

describe('GET /v1/desk/live', () => {
  it('streams this business’s notices as they come, and never another business’s', async () => {
    const hub = createNoticeHub();
    const { base, stop } = await serve({ live: hub });
    try {
      const response = await live(base);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const reading = readUntil(response, (text) => text.includes('event: notice'));
      await new Promise((r) => setTimeout(r, 30));
      hub.publish({ businessId: other, type: 'job.created', jobId: null, partyId: null });
      hub.publish({ businessId: business, type: 'message.received', jobId: null, partyId: null });
      const text = await reading;
      expect(text).toContain('event: notice\ndata: {"type":"message.received"}');
      expect(text).not.toContain('job.created');
    } finally {
      stop();
    }
  });

  it('sends a heartbeat while nothing happens, and stops listening when the browser leaves', async () => {
    const hub = createNoticeHub();
    let open = 0;
    const counted = {
      subscribe(...args: Parameters<typeof hub.subscribe>) {
        open += 1;
        const off = hub.subscribe(...args);
        return () => {
          open -= 1;
          off();
        };
      },
    };
    const server = listenHttp(
      createApp({ auth: auth(), liveHeartbeatMs: 50, live: counted }),
      0,
      '127.0.0.1',
    );
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const text = await readUntil(await live(base), (seen) => seen.includes(': heartbeat'));
      expect(text).toContain(': heartbeat');
      await vi.waitFor(() => expect(open).toBe(0));
    } finally {
      server.closeAllConnections();
    }
  });

  it('ends the stream when the source says so, as at shutdown, and lets the browser reconnect', async () => {
    const hub = createNoticeHub();
    const { base, stop } = await serve({ live: hub });
    try {
      const response = await live(base);
      const reading = readUntil(response, () => false);
      await new Promise((r) => setTimeout(r, 30));
      hub.endAll();
      expect(await reading).toContain(': connected');
      // The hub keeps taking streams: production calls endAll after every listener reconnect.
      const again = await live(base);
      expect(again.status).toBe(200);
      expect(await readUntil(again, (text) => text.includes(': connected'))).toContain(': connected');
    } finally {
      stop();
    }
  });

  it('is refused to nobody, and unavailable where nothing feeds it', async () => {
    const { base, stop } = await serve({ live: createNoticeHub() });
    const bare = await serve({});
    try {
      expect((await live(base, '__session=nobody')).status).toBe(401);
      expect(
        (await fetch(`${base}${DESK_LIVE_ROUTE.path}`, { headers: { cookie: '__session=operator' } })).status,
      ).toBe(401);
      expect((await live(bare.base)).status).toBe(503);
    } finally {
      stop();
      bare.stop();
    }
  });
});
