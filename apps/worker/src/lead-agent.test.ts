/**
 * The lead agent as the worker runs it, end to end over the embedded database: a lead arrives
 * through the channel layer, the worker's desk hands the turn to the lead agent, its state config is
 * read from the synced `state_config` table, its reply leaves through the one outbound gate, and its
 * decisions are on the decision log. A person who takes the thread mutes it: no model is called and
 * nothing is sent until they release it (PRD.md section 7, non-negotiable 7).
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. Everyone
 * here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadStateConfigFile } from '@handy-os/agents';
import { FakeModelClient } from '@handy-os/agents/testing';
import { conversationOf, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadStateConfig, readDecisionLog, releaseThread, takeThread } from '@handy-os/desk';
import { deskFor, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { leadNudgeDue } from './lead-agent';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-20T10:00:00Z').getTime();
const now = () => new Date(clock);
const later = (ms: number) => void (clock += ms);
const QUIET_MS = 8_000;

let serial = 720;
const mobile = () => `+447700900${serial++}`;

type Step = { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown };
const final = { final: { rationale: 'Asked the one open question.', outcome: 'replied', declined: false } };

/** A scripted lead agent: each turn records the postcode and asks one question, then closes. */
function scriptedLead(questions: string[]) {
  let turn = 0;
  return new FakeModelClient({
    lead: ({ messages }) => {
      const last = messages?.at(-1);
      if (last?.role === 'tool_results') return final;
      const question = questions[turn++] ?? 'Thanks.';
      return {
        tools: [
          {
            name: 'update_brief',
            input: {
              category: 'tap_replacement',
              fields: [{ key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 }],
            },
          },
          { name: 'send_message', input: { text: question, template: null } },
        ],
      } satisfies Step;
    },
  });
}

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  desk: { client },
  leadAgent: true,
});

async function writesIn(from: string, body: string) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

const wiresTo = (to: string) =>
  providers.messaging.sent.filter((m) => m.to === `whatsapp:${to}` || m.to === to);

describe('the lead agent in the worker', () => {
  it('answers a lead from the synced state config, through the gate, with its decisions logged', async () => {
    const phone = mobile();
    const client = scriptedLead(['Thanks. Is it a mixer tap with one lever?']);
    await writesIn(phone, 'My kitchen tap drips all the time. NG9 2AB');
    later(QUIET_MS);
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: true } });
    expect(wiresTo(phone).map((m) => m.body)).toEqual(['Thanks. Is it a mixer tap with one lever?']);
    expect(client.calls.every((c) => c.role === 'lead')).toBe(true);

    const synced = await withBusiness(t.db, business, (scope) => loadStateConfig(scope));
    expect([...synced.keys()].sort()).toEqual(
      loadStateConfigFile()
        .entries.map((e) => e.state)
        .sort(),
    );

    const caseFileId = await openCaseOf(phone);
    const log = await withBusiness(t.db, business, (scope) => readDecisionLog(scope, caseFileId));
    expect(log.map((d) => [d.action, d.agent, d.autonomyLevel])).toEqual([
      ['update_brief', 'lead', 'auto'],
      ['send_message', 'lead', 'auto'],
      ['turn.replied', 'lead', 'auto'],
    ]);
    expect(log.every((d) => d.rationale === 'Asked the one open question.')).toBe(true);
  });

  it('is muted while a person holds the thread, and answers again once released', async () => {
    const phone = mobile();
    const client = scriptedLead(['Thanks. Is it a mixer tap with one lever?', 'Can you get under the sink?']);
    const first = await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const ben = partyActor(business.parties.operator);
    await withBusiness(t.db, business, (scope) =>
      takeThread(scope, { conversationId: first.conversationId, by: ben, idempotencyKey: `take:${phone}` }),
    );
    const calls = client.calls.length;

    await writesIn(phone, 'Single lever mixer');
    later(QUIET_MS);
    const muted = await workDeskQueue(t.db, business, worker(client));
    expect(muted.turns[0]?.outcome).toMatchObject({ outcome: 'handled', result: { delivered: false } });
    expect(client.calls).toHaveLength(calls);
    expect(wiresTo(phone)).toHaveLength(1);

    await withBusiness(t.db, business, (scope) =>
      releaseThread(scope, {
        conversationId: first.conversationId,
        by: ben,
        idempotencyKey: `release:${phone}`,
      }),
    );
    await writesIn(phone, 'Any news?');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone).map((m) => m.body)).toEqual([
      'Thanks. Is it a mixer tap with one lever?',
      'Can you get under the sink?',
    ]);
    expect(
      (await withBusiness(t.db, business, (scope) => conversationOf(scope, first.partyId)))?.humanHoldsThread,
    ).toBe(false);
  });
});

describe('a nudge falling due', () => {
  it('runs the lead agent’s nudge turn when nobody has written since, and is skipped once they have', async () => {
    const phone = mobile();
    const client = new FakeModelClient({
      lead: ({ messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final;
        const nudge = /this is a nudge/.test(messages?.[0]?.role === 'user' ? messages[0].text : '');
        return {
          tools: [
            {
              name: 'send_message',
              input: { text: nudge ? 'Just checking in on the tap.' : 'Is it a mixer tap?', template: null },
            },
          ],
        };
      },
    });
    const deps = worker(client);
    await writesIn(phone, 'My kitchen tap drips. NG9 2AB');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    const caseFileId = await openCaseOf(phone);
    const [reply] = await t.admin<{ id: string }>(
      `select id from turns where conversation_id = (select conversation_id from case_files where id = $1)
         and direction = 'outbound' order by created_at desc limit 1`,
      [caseFileId],
    );
    const due = leadNudgeDue(t.db, business, () => deskFor(t.db, business, deps), now);
    later(4 * 60 * 60 * 1000);
    expect(await due({ businessId: business.businessId, caseFileId, fromTurnId: reply!.id, nudge: 1 })).toBe(
      'sent',
    );
    expect(wiresTo(phone).map((m) => m.body)).toEqual(['Is it a mixer tap?', 'Just checking in on the tap.']);

    await writesIn(phone, 'Yes a mixer');
    expect(await due({ businessId: business.businessId, caseFileId, fromTurnId: reply!.id, nudge: 2 })).toBe(
      'skipped',
    );
    expect(wiresTo(phone)).toHaveLength(2);
  });
});

async function openCaseOf(phone: string): Promise<string> {
  const [row] = await t.admin<{ id: string }>(
    `select cf.id from case_files cf
       join party_identifiers pi on pi.party_id = cf.party_id and pi.business_id = cf.business_id
      where pi.value = $1 order by cf.opened_at desc limit 1`,
    [phone],
  );
  if (!row) throw new Error(`no case for ${phone}`);
  return row.id;
}
