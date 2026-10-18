/** Production queue + authoritative scope writer/price writer; synthetic people and captured transport. */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DESK_APPROVER, type ModelClient } from '@handy-os/agents';
import {
  FakeModelClient,
  routerReading,
  scopingReading,
  composerWrites,
  boundedScope,
} from '@handy-os/agents/testing';
import { receiveMessage, setConversationControl, notifyHandyman } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  loadCurrentQuoteVersions,
  loadQuoteForJob,
  loadQuoteVersion,
  approveOrEditQuote,
  deliverApprovedQuote,
  reissueQuote,
  decideHeldQuote,
  acceptOfferedQuote,
} from '@handy-os/quoting';
import { createFakeModel } from '@handy-os/quoting/testing';
import { startDraftOfferChain } from '@handy-os/orchestration';
import { openCaseFileOf } from '@handy-os/desk';
import { workDeskQueue } from './desk-worker';
import { deskInputGuard } from './desk-currentness';
import { createDeskGate } from './desk-gate';

let t: TestDatabase;
let seeded: SeededBusinesses;
let at = new Date('2026-10-15T10:00:00Z');
const now = () => at;
beforeEach(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterEach(() => t.close());
let serial = 960;
function fixture() {
  const phone = `+447700900${serial++}`;
  const providers = createFakeProviders(`currentness-${phone}-`);
  const writes = async (body: string) => {
    at = new Date(at.getTime() + 1000);
    const result = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: phone,
        to: seeded.first.businessPhone,
        body,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (result.outcome !== 'recorded') throw Error(result.outcome);
    return result;
  };
  return { phone, providers, writes };
}
function model(
  options: {
    amendment?: () => string | null;
    price?: boolean;
    onCompose?: () => Promise<void>;
    onPrice?: () => Promise<void>;
  } = {},
): ModelClient {
  let answer: unknown;
  const backend = new FakeModelClient({
    router: () => {
      const words = options.amendment?.();
      return routerReading(
        words ? { intent: 'after_quote', proposedStage: 'quoted', scopeAmendment: { words } } : {},
      );
    },
    specialist: () => answer,
    composer: async () => {
      await options.onCompose?.();
      return composerWrites('For one blind, what is the postcode?');
    },
  });
  const fakePrice = createFakeModel();
  return {
    async structured(call) {
      if (call.role === 'specialist') {
        const candidates: unknown[] = [
          scopingReading({
            facts: [
              { key: 'job_type', value: 'Fit one blind' },
              ...(options.price ? [{ key: 'location', value: 'NG1 1AA' }] : []),
            ],
            answeredSubjects: ['job', ...(options.price ? ['postcode'] : [])],
            assessment: {
              ...boundedScope,
              ...(options.price
                ? {}
                : {
                    decision: 'ask_one_question',
                    unknowns: [{ key: 'postcode', detail: 'postcode', affects: ['price'] }],
                  }),
              lines: [
                {
                  ...boundedScope.lines[0]!,
                  task: 'Fit one blind',
                  category: 'curtain_blinds',
                  assumptions: [],
                },
              ],
            },
          }),
          {
            lines: [
              {
                title: 'Fit one blind',
                category: 'curtain_blinds',
                qty: 1,
                detail: null,
                assumptions: [],
                notIncluded: [],
              },
            ],
            missing: [],
          },
          {
            tool: 'submit_build',
            input: { lines: [{ lineIndex: 0, time: { minutes: 40, confidence: 'high' }, materials: [] }] },
          },
          await fakePrice.structured({
            task: 'price_lines',
            system: call.system,
            user: call.user,
            schema: call.schema,
            maxTokens: 1500,
            temperature: 0,
          }),
          { description: 'Fit one blind' },
          { proposalSummary: 'Fit one blind in a single visit.' },
        ];
        answer = candidates.find((candidate) => call.schema.safeParse(candidate).success);
        if (answer === candidates[3]) await options.onPrice?.();
      }
      return backend.structured(call);
    },
  };
}

it.each([
  'Please remove the blind fitting from the quote and replace it with tap repair.',
  'There are two blinds, not one',
  'The wall is tiled, not plaster',
  'Not one blind: a pair need fitting',
  'Plaster was wrong. The fixing surface is ceramic.',
  'I may have given the wrong number of blinds.',
  'There are two blinds.\nNot one.',
  'Not plaster.\nThe wall is tiled.',
  'There are two blinds, not one. Are you a real person?',
  'Stop messaging me. Please withdraw all the work.',
  'Stop messaging me. There are two blinds, not one.',
  'Stop messaging me. The wall is tiled, not plaster.',
])('M4 reviews sourced amendments with authoritative records: %s', async (text) => {
  const { providers, writes } = fixture();
  const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
  let amendment: string | null = null;
  const client = model({ price: true, amendment: () => amendment });
  const deps = { providers, now, quietMs: 0, desk: { client } };
  await workDeskQueue(t.db, seeded.first, deps);
  const before = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  expect(before?.jobId).toBeTruthy();
  const first = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!));
  expect(first?.current?.status).toBe('draft');
  expect(before!.file.requests?.find((q) => q.outcome === 'action')?.evidenceId).toBe(first!.current!.id);
  const wordsBefore = providers.messaging.sent.map((send) => send.body);
  expect(wordsBefore.join('\n')).toContain('quote');
  amendment = text;
  let correction = await writes(text.split('\n')[0]!);
  for (const part of text.split('\n').slice(1)) correction = await writes(part);
  if (text.includes('\n')) amendment = text.split('\n').at(-1)!;
  const processed = await workDeskQueue(t.db, seeded.first, deps);
  if (processed.turns.some((entry) => entry.outcome.outcome === 'waiting')) {
    expect(
      (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!)))?.current,
    ).toBeNull();
    expect(providers.messaging.sent.map((send) => send.body)).toEqual(wordsBefore);
    await workDeskQueue(t.db, seeded.first, deps);
  }
  const after = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  expect(after!.file.job.quoteRef).toBe(first!.quoteId);
  expect(after!.file.scopeReviewTurnId).toBe(correction.turnId);
  expect(
    after!.file.held.some(
      (item) => item.reason.startsWith('scope_changed:') && item.asked.includes(text.split('\n')[0]!),
    ),
  ).toBe(true);
  const wordsAfter = providers.messaging.sent.map((send) => send.body);
  if (text.includes('real person')) {
    expect(wordsAfter.slice(wordsBefore.length).join(' ')).not.toMatch(/one blind/i);
  } else expect(wordsAfter).toEqual(wordsBefore);
  expect(
    await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, first!.current!.id)),
  ).toEqual(first!.current);
  expect(
    (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!)))?.current,
  ).toBeNull();
  const [job] = await t.admin<{ scope_version: number; customer_party_id: string }>(
    'select scope_version,customer_party_id from jobs where business_id=$1 and id=$2',
    [seeded.first.businessId, before!.jobId],
  );
  expect(job).toMatchObject({ scope_version: 2, customer_party_id: lead.partyId });
  const recoveries = await t.admin<{ kind: string; conversation_id: string; job_id: string }>(
    'select kind,conversation_id,job_id,assignee from exceptions where business_id=$1 and job_id=$2 and resolved_at is null',
    [seeded.first.businessId, before!.jobId],
  );
  expect(recoveries).toContainEqual(
    expect.objectContaining({
      kind: 'held',
      conversation_id: lead.conversationId,
      job_id: before!.jobId,
      assignee: 'desk',
    }),
  );
  expect(after!.file.held[0]!.approver).toBeTruthy();
  await expect(
    approveOrEditQuote(t.db, seeded.first, {
      versionId: first!.current!.id,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [] },
    }),
  ).rejects.toThrow(/current scope/);
});

it('the durable input guard rejects later arrivals and ownership while preserving the authoritative snapshot', async () => {
  const { providers, writes } = fixture();
  const lead = await writes('Fit one blind please.');
  await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client: model() } });
  const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  expect(held).toBeTruthy();
  // Isolated guard consumer test; queue ownership is covered by the fencing lane's real claim tests.
  const assert = deskInputGuard(
    { assertCurrent: async () => {} },
    { held: held!, turnIds: [lead.turnId], holder: randomUUID() },
  );
  await withBusiness(t.db, seeded.first, assert);
  await writes('Actually two blinds. One is into tiles.');
  await expect(withBusiness(t.db, seeded.first, assert)).rejects.toMatchObject({ code: 'stale_desk_input' });
  await withBusiness(t.db, seeded.first, (scope) =>
    setConversationControl(scope, {
      conversationId: lead.conversationId,
      control: 'human',
      by: partyActor(seeded.first.parties.operator),
    }),
  );
  await expect(withBusiness(t.db, seeded.first, assert)).rejects.toMatchObject({ code: 'stale_desk_input' });
});

it('production queue regroups input arriving during composition without sending obsolete words', async () => {
  const { providers, writes } = fixture();
  const lead = await writes('I need one blind fitted.');
  let injected = false;
  const client = model({
    onCompose: async () => {
      if (!injected) {
        injected = true;
        await writes('Actually, two.');
        await writes('One is into tiles.');
      }
    },
  });
  const deps = { providers, now, quietMs: 0, desk: { client } };
  const first = await workDeskQueue(t.db, seeded.first, deps);
  expect(first.turns[0]!.outcome).toMatchObject({ outcome: 'waiting' });
  expect(providers.messaging.sent).toHaveLength(0);
  const rows = await t.admin<{ status: string; attempts: number }>(
    "select o.status,o.attempts from event_outbox o join events e on e.business_id=o.business_id and e.id=o.event_id where e.subject_id=$1 and o.topic='desk.inbound'",
    [lead.turnId],
  );
  expect(rows[0]).toMatchObject({ status: 'pending', attempts: 0 });
  const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  expect(stored!.file.turns.find((turn) => turn.id === lead.turnId)?.handledBy).toBeFalsy();
});

it('production queue refuses a late draft result after newer relevant input', async () => {
  const { providers, writes } = fixture();
  const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
  let injected = false;
  const client = model({
    price: true,
    onPrice: async () => {
      if (!injected) {
        injected = true;
        await writes('Actually two blinds, one into tiles.');
      }
    },
  });
  const result = await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client } });
  expect(result.turns[0]!.outcome).toMatchObject({ outcome: 'waiting' });
  expect(providers.messaging.sent).toHaveLength(0);
  const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  expect(
    await t.admin('select id from quotes where business_id=$1 and job_id=$2', [
      seeded.first.businessId,
      stored!.jobId,
    ]),
  ).toHaveLength(0);
  expect(
    await t.admin(
      "select id from queue.jobs where business_id=$1 and type='offer.start' and payload->>'jobId'=$2",
      [seeded.first.businessId, stored!.jobId],
    ),
  ).toHaveLength(0);
});

it.each(['sent', 'unknown', 'pending'] as const)(
  'returns the actual %s receipt after newer input, while refusing a fresh obsolete send',
  async (outcome) => {
    const { providers, writes } = fixture();
    const lead = await writes('I need one blind fitted.');
    await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client: model() } });
    const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
    const assertCurrent = deskInputGuard(
      { assertCurrent: async () => {} },
      { held: held!, turnIds: [lead.turnId], holder: randomUUID() },
    );
    const sentBefore = providers.messaging.sent.length;
    if (outcome === 'unknown') {
      const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
      providers.messaging.sendWhatsApp = async (wire) => {
        await accept(wire);
        throw Error('synthetic response lost');
      };
    }
    let lost = false;
    const db =
      outcome === 'pending'
        ? new Proxy(t.db, {
            get(target, key) {
              if (key === 'transaction')
                return (...args: Parameters<typeof t.db.transaction>) => {
                  if (!lost && providers.messaging.sent.length > sentBefore) {
                    lost = true;
                    throw Error('synthetic settlement lost');
                  }
                  return target.transaction(...args);
                };
              const value: unknown = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          })
        : t.db;
    const gate = createDeskGate(db, seeded.first, { providers, now, assertCurrent });
    const message = {
      sender: 'agent.desk' as const,
      approver: DESK_APPROVER,
      toPartyId: lead.partyId,
      channel: 'whatsapp' as const,
      body: 'Thanks for the details.',
      lines: [],
      idempotencyKey: `test:receipt:${randomUUID()}`,
      runId: `run_${randomUUID()}`,
      contactRevision: held!.file.contactRevision,
      jobId: held!.jobId!,
    };
    if (outcome === 'pending') await expect(gate.send(message)).rejects.toThrow('synthetic settlement lost');
    const first = await gate.send(message);
    expect(first.outcome).toBe(outcome);
    const sent = providers.messaging.sent.map((send) => send.body);
    await writes('Actually two blinds. Please do not call me.');
    const receipt = await gate.send({ ...message, body: 'Obsolete rewritten words.' });
    expect(receipt).toMatchObject({ outcome, duplicate: true });
    if (outcome === 'sent') expect(receipt).toMatchObject({ body: message.body });
    await expect(
      gate.send({ ...message, idempotencyKey: `${message.idempotencyKey}:new` }),
    ).rejects.toMatchObject({ code: 'stale_desk_input' });
    expect(providers.messaging.sent.map((send) => send.body)).toEqual(sent);
  },
);

it.each(['Does the quote include fitting into tiles?', 'Does fitting through brick change the quote?'])(
  'unchanged inclusion question preserves authoritative quote and approvals: %s',
  async (text) => {
    const { providers, writes } = fixture();
    const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
    const deps = { providers, now, quietMs: 0, desk: { client: model({ price: true }) } };
    await workDeskQueue(t.db, seeded.first, deps);
    const before = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
    const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!));
    const checkouts = await t.admin('select * from checkouts where business_id=$1', [
      seeded.first.businessId,
    ]);
    const owners = await t.admin('select control from conversations where business_id=$1 and id=$2', [
      seeded.first.businessId,
      lead.conversationId,
    ]);
    const client = new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'after_quote',
          proposedStage: 'quoted',
          scopeAmendment: null,
          asks: [{ intent: 'after_quote', words: text }],
        }),
    });
    await writes(text);
    await workDeskQueue(t.db, seeded.first, { ...deps, desk: { client } });
    expect(await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!))).toEqual(
      quote,
    );
    expect(await t.admin('select * from checkouts where business_id=$1', [seeded.first.businessId])).toEqual(
      checkouts,
    );
    expect(
      await t.admin('select control from conversations where business_id=$1 and id=$2', [
        seeded.first.businessId,
        lead.conversationId,
      ]),
    ).toEqual(owners);
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: quote!.current!.id,
        byPartyId: seeded.first.parties.operator,
      }),
    ).resolves.toBeDefined();
  },
);

it.each([
  ['stopped', 'Actually there are two blinds, not one?', false],
  ['human', 'Actually the wall is tiled, not plaster?', false],
  ['mixed', 'Stop messaging me. Actually there are two blinds, not one?', false],
  ['stopped', 'There are two blinds, not one', false],
  ['stopped', 'The wall is tiled, not plaster', false],
  ['human', 'There are two blinds, not one', false],
  ['human', 'The wall is tiled, not plaster', false],
  ['mixed', 'Stop messaging me. The wall is tiled, not plaster', false],
  ['stopped', 'There are two blinds, not one', true],
  ['human', 'The wall is tiled, not plaster', true],
  ['stopped', 'Thanks for your help.', false],
  ['human', 'Does the quote include fitting into tiles?', false],
  ['stopped', 'The dog is asleep.', false],
] as const)('restricted scope matrix %s / %s / approved=%s', async (mode, text, approved) => {
  const { providers, writes } = fixture();
  const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
  await workDeskQueue(t.db, seeded.first, {
    providers,
    now,
    quietMs: 0,
    desk: { client: model({ price: true }) },
  });
  const before = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!));
  if (approved)
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: quote!.current!.id,
      byPartyId: seeded.first.parties.operator,
    });
  const historical = await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, quote!.current!.id),
  );
  let models = 0;
  const client = new FakeModelClient({
    router: () => {
      models++;
      throw Error('restricted turn must not call a model');
    },
  });
  const deps = { providers, now, quietMs: 0, desk: { client } };
  if (mode === 'human')
    await withBusiness(t.db, seeded.first, (scope) =>
      setConversationControl(scope, {
        conversationId: lead.conversationId,
        control: 'human',
        by: partyActor(seeded.first.parties.operator),
      }),
    );
  if (mode === 'stopped') {
    await writes('Stop messaging me');
    await workDeskQueue(t.db, seeded.first, deps);
  }
  const owners = await t.admin('select control from conversations where business_id=$1 and id=$2', [
    seeded.first.businessId,
    lead.conversationId,
  ]);
  const sent = providers.messaging.sent.map((send) => send.body);
  const correction = await writes(text);
  await workDeskQueue(t.db, seeded.first, deps);
  const after = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  const material = text.includes('not one') || text.includes('not plaster');
  const held = after!.file.held.filter((item) => item.reason.startsWith('scope_changed:'));
  expect(held).toHaveLength(material ? 1 : 0);
  if (material) {
    expect(held[0]!.turnId).toBe(correction.turnId);
    expect(held[0]!.missing.name).toContain(quote!.current!.id);
    expect(held[0]!.missing.name).toContain(quote!.quoteId);
  }
  expect(
    await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, quote!.current!.id)),
  ).toEqual(historical);
  const current = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!));
  if (material) {
    expect(current!.current).toBeNull();
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: historical!.id,
        byPartyId: seeded.first.parties.operator,
      }),
    ).rejects.toThrow(/current scope/);
  } else expect(current!.current).toEqual(historical);
  expect(
    await t.admin('select control from conversations where business_id=$1 and id=$2', [
      seeded.first.businessId,
      lead.conversationId,
    ]),
  ).toEqual(owners);
  expect(providers.messaging.sent.map((send) => send.body)).toEqual(sent);
  expect(models).toBe(0);
});

it.each(['draft', 'approved', 'held', 'offered'] as const)(
  'pending inbound fences quote consumers before Desk reconciliation (status=%s)',
  async (status) => {
    const { providers, writes } = fixture();
    const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
    const deps = { providers, now, quietMs: 0, desk: { client: model({ price: true }) } };
    await workDeskQueue(t.db, seeded.first, deps);
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
    const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, stored!.jobId!));
    let version = quote!.current!;
    if (status === 'held') {
      await withBusiness(t.db, seeded.first, async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId: version.jobId,
          contractorPartyId: seeded.first.parties.contractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: partyActor(seeded.first.parties.operator),
          subjectId: id,
          payload: { jobId: version.jobId, contractorPartyId: seeded.first.parties.contractor, role: 'lead' },
          idempotencyKey: `test:${id}`,
          jobId: version.jobId,
        });
      });
      const held = await approveOrEditQuote(t.db, seeded.first, {
        versionId: version.id,
        byPartyId: seeded.first.parties.contractor,
        edit: { lines: [{ lineKey: version.lines[0]!.lineKey, minutes: 400 }] },
      });
      expect(held.status).toBe('held');
      version = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, held.versionId)))!;
    }
    if (status === 'offered') {
      const offered = await approveOrEditQuote(t.db, seeded.first, {
        versionId: version.id,
        byPartyId: seeded.first.parties.operator,
        kind: 'extra_work',
        edit: {
          lines: [
            {
              lineKey: 'extra_1',
              add: { title: 'Fit another blind', category: 'curtain_blinds', minutes: 40 },
            },
          ],
        },
      });
      expect(offered.status).toBe('offered');
      version = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, offered.versionId),
      ))!;
    }
    if (status === 'approved')
      await approveOrEditQuote(t.db, seeded.first, {
        versionId: version.id,
        byPartyId: seeded.first.parties.operator,
      });
    const history = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, version.id));
    const sent = providers.messaging.sent.length;
    await writes('There are two blinds, not one');
    expect(
      (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, version.jobId)))!.current,
    ).toBeNull();
    expect(
      await withBusiness(t.db, seeded.first, (scope) => loadCurrentQuoteVersions(scope, [version.jobId])),
    ).toEqual(new Map());
    for (const edit of [undefined, { lines: [] }])
      await expect(
        approveOrEditQuote(t.db, seeded.first, {
          versionId: version.id,
          byPartyId: seeded.first.parties.operator,
          ...(edit ? { edit } : {}),
        }),
      ).rejects.toThrow(/current scope/);
    if (status === 'offered')
      await expect(
        acceptOfferedQuote(t.db, seeded.first, {
          versionId: version.id,
          byPartyId: seeded.first.parties.operator,
        }),
      ).rejects.toThrow(/current scope/);
    await expect(
      reissueQuote(
        t.db,
        seeded.first,
        { versionId: version.id, by: partyActor(seeded.first.parties.operator) },
        now(),
      ),
    ).rejects.toThrow(/current scope/);
    await expect(
      decideHeldQuote(t.db, seeded.first, {
        versionId: version.id,
        byPartyId: seeded.first.parties.operator,
        decision: 'approve',
      }),
    ).rejects.toThrow(/current scope/);
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        startDraftOfferChain(scope, { jobId: version.jobId, versionId: version.id }, now()),
      ),
    ).toBeNull();
    const notice = await notifyHandyman(
      t.db,
      seeded.first,
      {
        kind: 'quote_to_approve',
        jobId: version.jobId,
        quoteVersionId: version.id,
        contractorPartyId: seeded.first.parties.contractor,
        idempotencyKey: `pending:${version.id}`,
      },
      { providers, now },
    );
    expect(notice.outcome).toBe('skipped');
    if (status === 'approved')
      expect(
        await deliverApprovedQuote(t.db, seeded.first, {
          providers,
          now: now(),
          jobId: version.jobId,
          quoteId: quote!.quoteId,
          versionId: version.id,
          publicSiteOrigin: 'https://quotes.example.invalid',
        }),
      ).toBe(false);
    expect(providers.messaging.sent).toHaveLength(sent);
    expect(await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, version.id))).toEqual(
      history,
    );
    await workDeskQueue(t.db, seeded.first, {
      ...deps,
      desk: { client: model({ amendment: () => 'There are two blinds, not one' }) },
    });
    expect(
      (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, version.jobId)))!.current,
    ).toBeNull();
  },
);
