/**
 * Requests for one send key on a real PostgreSQL, where their transactions truly overlap: PGlite runs one
 * query at a time, so only this shows two of them both finding the key free. A handyman's reply goes once per
 * key, and the complaint it answers is bound to the message that went, never to a competing request's.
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
import { appendEvent, withBusiness } from '@handy-os/db';
import { systemActor } from '@handy-os/contracts';
import { raiseComplaintWithHandyman } from '@handy-os/desk';
import { complaintAnswered, sendHandymanMessage } from './handyman-thread';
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

  it('binds the complaint to the one message that went, whichever competing request wins', async () => {
    const business = seeded.second;
    const contractor = business.parties.contractor;
    const complaint = business.inboundTurnId;
    await withBusiness(pg.db, business, async (scope) => {
      await appendEvent(scope, {
        type: 'turn.complaint_passed',
        actor: systemActor('test'),
        subjectId: complaint,
        payload: { jobId: business.jobId, contractorPartyId: contractor, burstFirstTurnId: complaint },
        idempotencyKey: `test:race:passed:${complaint}`,
        jobId: business.jobId,
      });
      await raiseComplaintWithHandyman(scope, {
        turnId: complaint,
        conversationId: business.conversationId,
        jobId: business.jobId,
        by: systemActor('test'),
        at: new Date(),
      });
    });
    const providers = createFakeProviders();
    const key = `test:${randomUUID()}`;
    const linked = 'Answer: the stopcock is behind the panel.';
    const routine = 'Invoice attached, and the gate code is 4321.';
    const request = (text: string, answersComplaint?: string) =>
      sendHandymanMessage(
        pg.db,
        business,
        {
          jobId: business.jobId,
          contractorPartyId: contractor,
          text,
          idempotencyKey: key,
          ...(answersComplaint ? { answersComplaint } : {}),
        },
        { providers, now: () => new Date() },
      );
    // The routine request goes first, so it is the likelier to win the key: a link that follows the other request
    // instead of the winning body would then make that routine message the answer.
    const results = await Promise.all([
      request(routine),
      request(linked, complaint),
      request(routine),
      request(linked, complaint),
    ]);
    expect(providers.messaging.sent).toHaveLength(1);
    const wire = providers.messaging.sent[0]!.body;
    expect([linked, routine]).toContain(wire);
    for (const result of results) expect(result.outcome === 'sent' || result.outcome === 'failed').toBe(true);
    const answered = await withBusiness(pg.db, business, (scope) =>
      complaintAnswered(scope, complaint, contractor),
    );
    expect(answered).toBe(wire === linked);
  });
});
