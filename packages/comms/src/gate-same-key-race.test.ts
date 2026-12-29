/**
 * Two requests for one send key, on a real PostgreSQL where their transactions truly overlap (PGlite runs
 * one query at a time, so it cannot show this). Intent: the approved one-send-per-key rule of the handyman's
 * reply to a complaint (HAO-1119, review finding complaint-answer-link-replay-and-delivery).
 * Drama numbers only; the providers are the in-memory fakes.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { sendHandymanMessage } from './handyman-thread';
import { createFakeProviders } from './providers/fakes';

let pg: RealPostgres;
let seeded: SeededBusinesses;
beforeAll(async () => {
  pg = await realPostgres('gate_same_key_race');
  seeded = await seedTestBusinesses(pg.db);
});
afterAll(async () => {
  if (pg) await pg.close();
});

describe('overlapping requests for one send key', () => {
  it('send once, and none throws on the key a faster one reserved', async () => {
    const business = seeded.first;
    const providers = createFakeProviders();
    const key = `test:${randomUUID()}`;
    const request = (text: string) =>
      sendHandymanMessage(
        pg.db,
        business,
        { jobId: business.jobId, contractorPartyId: business.parties.contractor, text, idempotencyKey: key },
        { providers, now: () => new Date() },
      );
    const results = await Promise.all([
      request('Morning, the stopcock is behind the panel.'),
      request('Morning, the stopcock is behind the panel.'),
      request('Morning, the stopcock is behind the panel.'),
    ]);
    // One send went; a request that came in while it was in flight is told it is still being sent, or gets the
    // finished send. None throws on the key.
    expect(providers.messaging.sent).toHaveLength(1);
    const went = results.filter((result) => result.outcome === 'sent');
    expect(went.length).toBeGreaterThanOrEqual(1);
    for (const result of results)
      if (result.outcome !== 'sent')
        expect(result).toEqual({ outcome: 'failed', explanation: 'That is still being sent.' });
    expect(new Set(went.map((result) => result.turnId)).size).toBe(1);
  });
});
