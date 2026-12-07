// Intent (the approved desk quoting plan, "A quote for someone new"): someone Ben quotes before they
// have been in touch is a customer of that job, so their first message joins it instead of opening a
// second job. The embedded test Postgres, the fake providers and scripted models: no key is read and
// nothing is spent.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import {
  FakeModelClient,
  callRepliesRead,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCaseFilesOf, startDeskQuote, titleUntitledJob } from '@handy-os/desk';
import { workDeskQueue } from './desk-worker';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

it('puts their first message on the job Ben opened for them, shown to the router as their case', async () => {
  const phone = '+447700900931';
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const made = await startDeskQuote(scope, {
      request: { who: 'new', name: 'Wren Example', phone, postcode: 'NG5 1AA' },
      byPartyId: business.parties.operator,
    });
    if (made.outcome !== 'started') throw new Error(made.outcome);
    await titleUntitledJob(scope, {
      jobId: made.jobId,
      title: 'Replace kitchen tap',
      by: systemActor('test'),
      key: 'reply',
    });
    return made.jobId;
  });
  const shown: string[] = [];
  // The router attaches to the case it is shown, and calls the message new where it is shown none.
  const client = new FakeModelClient({
    router: callRepliesRead({}, (call) => {
      if (call.system !== CASE_ROUTER_SYSTEM) return routerReading();
      shown.push(call.user);
      const ref = /^- (case:[^:\s]+): Replace kitchen tap,/m.exec(call.user)?.[1] ?? null;
      return {
        intent: ref ? 'quote_followup' : 'new_enquiry',
        case_id: ref,
        urgency: 'none',
        confidence: 0.9,
        entities: { job: null, location: null, when: null },
      };
    }),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites('Thanks.'),
  });
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Thanks, can you come on a Friday?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  await workDeskQueue(t.db, business, {
    providers: createFakeProviders(),
    now: () => NOW,
    quietMs: 0,
    desk: { client },
    caseRouter: true,
  });
  expect(shown[0]).toContain(`case:${jobId}`);
  expect(await t.admin('select id from jobs where customer_party_id = $1', [arrived.partyId])).toEqual([
    { id: jobId },
  ]);
  const files = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, arrived.partyId));
  expect(files.map((file) => file.jobId)).toEqual([jobId]);
  expect(files[0]!.file.turns.some((turn) => turn.id === arrived.turnId)).toBe(true);
});
