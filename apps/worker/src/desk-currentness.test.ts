/** Production queue + authoritative scope writer/price writer; synthetic people and captured transport. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { DESK_APPROVER, type ModelClient, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import {
  FakeModelClient,
  routerReading,
  scopingReading,
  composerWrites,
  boundedScope,
  classifiedSource,
} from '@handy-os/agents/testing';
import { receiveMessage, setConversationControl } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  snapshotTestDatabase,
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
  approveForPicks,
  setQuotingSetting,
} from '@handy-os/quoting';
import { createFakeModel } from '@handy-os/quoting/testing';
import {
  holdItem,
  releaseItem,
  loadCaseFile,
  openCaseFileOf,
  saveCaseFile,
  listOpenExceptions,
} from '@handy-os/desk';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { openCasesOf } from './case-routing';
import { workDeskQueue } from './desk-worker';
import { deskInputGuard } from './desk-currentness';
import { leadScopedTurn } from './lead-agent';
import { createWorker, type QueueHandlers, type QueueWork } from './queue';
import type { Desk } from '@handy-os/agents';
import { createDeskGate } from './desk-gate';

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let at = new Date('2026-10-15T10:00:00Z');
const now = () => at;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // Handy's price goes as its draft lands. These tests need drafts still undelivered, so every price
  // is over the line Ben checks first.
  await withBusiness(t.db, seeded.first, (scope) =>
    setQuotingSetting(scope, 'quoting.review_line_pence', 10_000, systemActor('test')),
  );
  reset = await snapshotTestDatabase(t);
});
beforeEach(async () => {
  await reset();
});
afterAll(() => t.close());
let serial = 900;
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
it.each([
  'I have received no messages about my quote',
  'I received no texts about my booking',
  "my texts aren't coming through",
])(
  'routes a delivery-status report without withdrawing consent or holding the conversation: %s',
  async (words) => {
    const { providers, writes } = fixture();
    const lead = await writes(words);
    const client = new FakeModelClient({
      router: () => routerReading(),
      specialist: () =>
        scopingReading({
          facts: [{ key: 'job_type', value: 'tap repair' }],
          assessment: {
            ...boundedScope,
            decision: 'ask_one_question',
            unknowns: [{ key: 'postcode', detail: 'postcode', affects: ['price'] }],
          },
        }),
      composer: () => composerWrites('What is the postcode?'),
    });
    await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client } });
    expect(
      await t.admin('select id from consents where business_id=$1 and recorded_from_turn_id=$2', [
        seeded.first.businessId,
        lead.turnId,
      ]),
    ).toEqual([]);
    expect(
      await t.admin(
        "select id from events where business_id=$1 and party_id=$2 and type='consent.recorded'",
        [seeded.first.businessId, lead.partyId],
      ),
    ).toEqual([]);
    const stored = (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId)))!;
    expect(stored.conversationId).toBe(lead.conversationId);
    expect(stored.file.parties[0]!.personId).toBe(lead.partyId);
    expect(stored.file.held.some((item) => item.reason.startsWith('customer may have asked to stop'))).toBe(
      false,
    );
    expect(client.calls.some((call) => call.role === 'router')).toBe(true);
    expect(providers.messaging.sent.at(-1)!.body).toBe('What is the postcode?');
  },
);

it.each([
  ['Please do not call me.', 'call'],
  ["don't call me, text only", 'call'],
  ["Please don't call me. No texts either.", 'all'],
  ['STOP', 'all'],
  ["Please don't call me, and no texts either.", 'all'],
  ["don't call, no messages", 'all'],
  ["Please don't call me. I want no messages.", 'all'],
  ['I received no texts about my booking, and stop messaging me.', 'all'],
  ["My texts aren't coming through. Unsubscribe.", 'all'],
])('persists consent and worker continuation for %s', async (words, expectedScope) => {
  const { providers, writes } = fixture();
  const lead = await writes(words);
  let routed = 0;
  let initial = true;
  const client = new FakeModelClient({
    router: ({ system, user }) => {
      if (system === COMMUNICATION_SYSTEM)
        return routerReading({
          communication: {
            kind: initial
              ? expectedScope === 'call'
                ? 'call_only'
                : 'all_contact'
              : classifiedSource({ system, user })?.endsWith('Text only please.')
                ? 'call_only'
                : 'none',
            confidence: 1,
          },
        });
      routed++;
      return initial
        ? routerReading({
            communication: { kind: 'call_only', confidence: 1 },
            intent: 'change_of_details',
            asks: [{ intent: 'change_of_details', words, preference: true }],
          })
        : routerReading();
    },
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'tap repair' }],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'postcode', detail: 'postcode', affects: ['price'] }],
        },
      }),
    composer: () => composerWrites('What is the postcode?'),
  });
  const deps = { providers, now, quietMs: 0, desk: { client } };
  await workDeskQueue(t.db, seeded.first, deps);
  expect(routed).toBe(expectedScope === 'call' ? 1 : 0);
  const read = () => withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  const stored = (await read())!;
  if (expectedScope === 'call') {
    expect(stored.conversationId).toBe(lead.conversationId);
    expect(stored.file.parties[0]!.personId).toBe(lead.partyId);
  } else {
    expect(stored).toBeNull();
    const cards = await withBusiness(t.db, seeded.first, listOpenExceptions);
    expect(cards.find((row) => row.conversationId === lead.conversationId)).toMatchObject({
      reason: 'communication_unresolved_hold',
      context: {
        recovery: {
          communicationReview: {
            requiresConfirmation: false,
            sourceTurnIds: [lead.turnId],
            proposedKind: 'all_contact',
          },
        },
      },
    });
  }
  expect(
    await t.admin(
      'select scope,channel,recorded_from_turn_id from consents where business_id=$1 and recorded_from_turn_id=$2',
      [seeded.first.businessId, lead.turnId],
    ),
  ).toEqual([{ scope: expectedScope, channel: 'whatsapp', recorded_from_turn_id: lead.turnId }]);
  expect(
    await t.admin(
      "select actor,channel,payload from events where business_id=$1 and party_id=$2 and type='consent.recorded'",
      [seeded.first.businessId, lead.partyId],
    ),
  ).toEqual([
    {
      actor: partyActor(lead.partyId),
      channel: 'whatsapp',
      payload: { kind: 'opt_out', scope: expectedScope },
    },
  ]);
  if (expectedScope === 'call') {
    const fact = stored.file.facts.find((fact) => fact.key === 'prefers_text')!;
    expect(fact.source).toEqual({ kind: 'thread', turnId: lead.turnId });
    expect(stored.file.requests).toContainEqual(
      expect.objectContaining({
        id: `request:${lead.turnId}:0`,
        intent: 'change_of_details',
        outcome: 'action',
        words,
        evidenceId: fact.id,
        sourceTurnIds: [lead.turnId],
      }),
    );
    expect(stored.file.parties[0]!.prefersText).toBe(true);
  }
  initial = false;
  if (expectedScope === 'all') {
    await writes('Text only please.');
    await workDeskQueue(t.db, seeded.first, deps);
    expect(await withBusiness(t.db, seeded.first, listOpenExceptions)).toContainEqual(
      expect.objectContaining({
        conversationId: lead.conversationId,
        reason: 'communication_unresolved_hold',
      }),
    );
  }

  const sent = providers.messaging.sent.length;
  await writes('Thank you.');
  await workDeskQueue(t.db, seeded.first, deps);
  const later = (await read())!;
  if (expectedScope === 'call') {
    expect(providers.messaging.sent.length).toBeGreaterThan(sent);
    expect(providers.messaging.sent.at(-1)!.body).toBe('What is the postcode?');
    expect(later.file.parties[0]!.prefersText).toBe(true);
  } else {
    expect(providers.messaging.sent).toHaveLength(sent);
    expect(await withBusiness(t.db, seeded.first, listOpenExceptions)).toContainEqual(
      expect.objectContaining({
        conversationId: lead.conversationId,
        reason: 'communication_unresolved_hold',
      }),
    );
  }
  expect(
    await t.admin('select scope,lifted_at from consents where business_id=$1 and recorded_from_turn_id=$2', [
      seeded.first.businessId,
      lead.turnId,
    ]),
  ).toEqual([{ scope: expectedScope, lifted_at: null }]);
});

/** The seeded handyman holds the job. Holding it twice changes nothing. */
async function holdJob(jobId: string) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const [held] = await scope.tx
      .select({ id: schema.assignments.id })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, jobId),
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      );
    if (held) return;
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: seeded.first.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: partyActor(seeded.first.parties.operator),
      subjectId: id,
      payload: { jobId, contractorPartyId: seeded.first.parties.contractor, role: 'lead' },
      idempotencyKey: `test:held:${id}`,
      jobId,
    });
  });
}

/** The job the desk opened last: the one being priced. */
async function newestJob() {
  const [job] = await t.admin<{ id: string }>(
    'select id from jobs where business_id=$1 order by created_at desc limit 1',
    [seeded.first.businessId],
  );
  return job!.id;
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
    router: (call) => {
      const words = options.amendment?.();
      if (call.system === COMMUNICATION_SYSTEM)
        return {
          communication: {
            kind: classifiedSource(call)!.startsWith('Stop messaging me') ? 'all_contact' : 'none',
            confidence: 1,
          },
          scopeAmendment: !!words && classifiedSource(call)!.includes(words),
        };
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
            input: { lines: [{ lineIndex: 0, time: { minutes: 240, confidence: 'high' }, materials: [] }] },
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
        if (answer === candidates[3]) {
          await holdJob(await newestJob());
          await options.onPrice?.();
        }
      }
      return backend.structured(call);
    },
  };
}

it.each([
  ['Does my quote include the materials, can you come on Friday, and please don’t call me.'],
  ['Does my quote include the materials, can you come on Friday, and please do not call me.'],
  ['Does my quote include materials or anything else, can you come on Friday, and please do not call me.'],
  ["Does my quote include the materials, can you come on Friday, and please don't call me."],
  ['Does my quote include the materials?', 'Could you visit on Friday instead?', 'Text only please.'],
])('persists mixed preferences without STOP against an approved quote: %j', async (...inputs) => {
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
  const version = quote!.current!;
  await holdJob(version.jobId);
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: version.id,
    byPartyId: seeded.first.parties.operator,
  });
  const approved = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, version.id));
  expect(approved).toMatchObject({
    status: 'approved',
    approvedBy: partyActor(seeded.first.parties.operator),
  });
  expect(
    await deliverApprovedQuote(t.db, seeded.first, {
      providers,
      now: now(),
      jobId: version.jobId,
      quoteId: version.quoteId,
      versionId: version.id,
      publicSiteOrigin: 'https://quotes.example.invalid',
    }),
  ).toBe(true);
  // Seed the quoted conversation projection after actual approval and captured delivery. This
  // fixture does not claim that approval alone advances the desk conversation's stage.
  await withBusiness(t.db, seeded.first, async (scope) => {
    const held = (await openCaseFileOf(scope, lead.partyId))!;
    held.file.stage = 'quoted';
    await saveCaseFile(scope, held, { by: partyActor(seeded.first.parties.operator) });
  });
  const sources: Awaited<ReturnType<typeof writes>>[] = [];
  for (const input of inputs) sources.push(await writes(input));
  const preferenceWords =
    inputs.length === 1 ? inputs[0]!.split('and ')[1]!.replace(/\.$/, '') : 'Text only please.';
  let routed = 0;
  const client = new FakeModelClient({
    router: ({ system, user }) => {
      if (system === COMMUNICATION_SYSTEM)
        return routerReading({
          communication: {
            kind: classifiedSource({ system, user })?.endsWith(inputs.at(-1)!) ? 'call_only' : 'none',
            confidence: 1,
          },
        });
      routed++;
      return routerReading({
        intent: 'after_quote',
        communication: { kind: routed === 1 ? 'call_only' : 'none', confidence: 1 },
        proposedStage: 'quoted',
        asks:
          routed === 1
            ? [
                {
                  intent: 'after_quote',
                  words: inputs.length === 1 ? inputs[0]!.split(',')[0]! : inputs[0],
                },
                { intent: 'booking', words: inputs.length === 1 ? 'can you come on Friday' : inputs[1] },
                { intent: 'change_of_details', words: preferenceWords, preference: true },
              ]
            : [],
      });
    },
    composer: () => composerWrites(routed > 1 ? 'Thank you.' : ''),
  });
  const deps = { providers, now, quietMs: 0, desk: { client } };
  await workDeskQueue(t.db, seeded.first, deps);
  const after = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  const requests = after!.file.requests!.filter((request) => request.turnId === sources.at(-1)!.turnId);
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map((request) => request.id)).size).toBe(3);
  for (const request of requests) {
    expect(request.sourceTurnIds).toEqual(sources.map((source) => source.turnId));
    expect(request.outcome).not.toBe('unresolved');
    expect(request.evidenceId).toBeTruthy();
    if (request.outcome === 'human')
      expect(after!.file.held).toContainEqual(
        expect.objectContaining({
          id: request.evidenceId,
          requestId: request.id,
          asked: request.words,
          approver: { kind: 'human', id: 'ben' },
        }),
      );
  }
  expect(
    await t.admin(
      'select scope,channel,recorded_from_turn_id from consents where business_id=$1 and recorded_from_turn_id=$2',
      [seeded.first.businessId, sources.at(-1)!.turnId],
    ),
  ).toEqual([{ scope: 'call', channel: 'whatsapp', recorded_from_turn_id: sources.at(-1)!.turnId }]);
  expect(
    await t.admin(
      "select payload,channel from events where business_id=$1 and party_id=$2 and type='consent.recorded'",
      [seeded.first.businessId, lead.partyId],
    ),
  ).toEqual([{ payload: { kind: 'opt_out', scope: 'call' }, channel: 'whatsapp' }]);
  const preference = requests[2]!;
  expect(preference).toMatchObject({
    intent: 'change_of_details',
    words: preferenceWords,
    outcome: 'action',
  });
  expect(after!.file.facts.find((fact) => fact.id === preference.evidenceId)!.source).toEqual({
    kind: 'thread',
    turnId: sources.at(-1)!.turnId,
  });
  expect(after!.file.held.some((item) => item.reason.startsWith('customer may have asked to stop'))).toBe(
    false,
  );
  const sentBeforeThanks = providers.messaging.sent.length;
  await writes('Thank you.');
  await workDeskQueue(t.db, seeded.first, deps);
  expect(routed).toBe(2);
  expect(providers.messaging.sent.length).toBeGreaterThan(sentBeforeThanks);
  expect(providers.messaging.sent.at(-1)!.body).toBe('Thank you.');
  const later = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
  expect(later!.file.parties[0]!.prefersText).toBe(true);
  expect(later!.file.held.some((item) => item.reason.startsWith('customer may have asked to stop'))).toBe(
    false,
  );
  expect(later!.file.job.quoteRef).toBe(quote!.quoteId);
  expect(await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, version.id))).toEqual(
    approved,
  );
  expect(
    await t.admin('select scope_version from jobs where business_id=$1 and id=$2', [
      seeded.first.businessId,
      version.jobId,
    ]),
  ).toEqual([{ scope_version: 1 }]);
  expect(
    await t.admin(
      'select assignee from exceptions where business_id=$1 and job_id=$2 and resolved_at is null',
      [seeded.first.businessId, version.jobId],
    ),
  ).toContainEqual({ assignee: 'desk' });
});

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
  'Please update the quote with my new phone number and remove the blind fitting.',
])('M4 reopens undelivered drafts on sourced corrections: %s', async (text) => {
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
  await writes(text.split('\n')[0]!);
  for (const part of text.split('\n').slice(1)) await writes(part);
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
  expect(after!.file.scopeReviewTurnId).toBeUndefined();
  expect(after!.file.gateReopen?.versionId).toBe(first!.current!.id);
  expect(
    after!.file.held.some(
      (item) => item.reason.startsWith('scope_changed:') && item.asked.includes(text.split('\n').at(-1)!),
    ),
  ).toBe(false);
  const wordsAfter = providers.messaging.sent.map((send) => send.body);
  const restricted = text.includes('real person') || text.startsWith('Stop messaging me.');
  if (text.includes('real person')) {
    expect(wordsAfter.slice(wordsBefore.length).join(' ')).not.toMatch(/one blind/i);
  } else if (restricted) expect(wordsAfter).toEqual(wordsBefore);
  else expect(wordsAfter.length).toBeGreaterThan(wordsBefore.length);
  expect(
    await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, first!.current!.id)),
  ).toEqual(first!.current);
  const redrafted = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, before!.jobId!));
  expect(redrafted?.current).toBeNull();
  const [job] = await t.admin<{ scope_version: number; customer_party_id: string }>(
    'select scope_version,customer_party_id from jobs where business_id=$1 and id=$2',
    [seeded.first.businessId, before!.jobId],
  );
  expect(job).toMatchObject({ scope_version: 1, customer_party_id: lead.partyId });
  const recoveries = await t.admin<{ kind: string; conversation_id: string; job_id: string }>(
    'select kind,conversation_id,job_id,assignee from exceptions where business_id=$1 and job_id=$2 and resolved_at is null',
    [seeded.first.businessId, before!.jobId],
  );
  if (text.includes('real person'))
    expect(recoveries).toContainEqual(
      expect.objectContaining({
        kind: 'held',
        conversation_id: lead.conversationId,
        job_id: before!.jobId,
        assignee: 'desk',
      }),
    );
  if (text.startsWith('Stop messaging me.')) {
    expect(
      await t.admin('select control from conversations where business_id=$1 and id=$2', [
        seeded.first.businessId,
        lead.conversationId,
      ]),
    ).toEqual([{ control: 'human' }]);
    expect(
      await t.admin(
        'select scope from consents where recorded_from_turn_id in (select id from turns where conversation_id=$1)',
        [lead.conversationId],
      ),
    ).toContainEqual({ scope: 'all' });
  }
  expect(after!.file.held.some((item) => item.reason.startsWith('scope_changed:'))).toBe(false);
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
      "select id from queue.jobs where business_id=$1 and type='quote.send_link' and payload->>'jobId'=$2",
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
      preparedThrough: lead.turnId,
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
    ).resolves.toMatchObject({ outcome: 'refused', reason: 'superseded' });
    expect(providers.messaging.sent.map((send) => send.body)).toEqual(sent);
  },
);

it.each([
  'Does the quote include fitting into tiles?',
  'Does fitting through brick change the quote?',
  'Please update the quote with my new phone number.',
])(
  'an unchanged question or contact detail preserves authoritative quote and approvals: %s',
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
      router: ({ system }) =>
        system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 }, scopeAmendment: false }
          : routerReading({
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
  ['human', 'Please update the quote with my new phone number.', true],
  ['human', 'Please update the quote with my new email address.', false],
  ['stopped', 'Please update the quote with my new phone number.', false],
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
    router: ({ system, user }) => {
      models++;
      if (system === COMMUNICATION_SYSTEM)
        return routerReading({
          communication: {
            kind: classifiedSource({ system, user })?.startsWith('Stop messaging me')
              ? 'all_contact'
              : 'none',
            confidence: 1,
          },
        });
      throw Error('restricted turn must not route');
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
  expect(held).toHaveLength(material && approved ? 1 : 0);
  if (material && approved) {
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
  } else if (mode === 'stopped') {
    // An unrelated later source cannot release the earlier withdrawal's pending-input fence.
    expect(current!.current).toBeNull();
  } else expect(current!.current).toEqual(historical);
  // A stop inside the correction is an all-contact withdrawal: its hold puts the contact with a person.
  expect(
    await t.admin('select control from conversations where business_id=$1 and id=$2', [
      seeded.first.businessId,
      lead.conversationId,
    ]),
  ).toEqual(mode === 'mixed' ? [{ control: 'human' }] : owners);
  expect(providers.messaging.sent.map((send) => send.body)).toEqual(sent);
  expect(models).toBe(mode === 'stopped' ? 2 : 1);
});

// Scoreboard 3's s016: a returning customer's new work after the tap job was signed off (its job
// waiting at `verifying`) was held as a possible amendment to the tap's quote. Only a quote whose
// job is not done is amended. A `done` job's file is closed before the next message, so the turn
// never reaches its quote; `verifying` keeps the file open, as s016's did.
it.each([null, 'verifying'] as const)(
  'new work is held as an amendment only while the job is not done (stage moved to %s)',
  async (stage) => {
    const { providers, writes } = fixture();
    const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
    const deps = { providers, now, quietMs: 0 };
    await workDeskQueue(t.db, seeded.first, { ...deps, desk: { client: model({ price: true }) } });
    const before = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
    const jobId = before!.jobId!;
    const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: quote!.current!.id,
      byPartyId: seeded.first.parties.operator,
    });
    const [job] = await t.admin<{ stage: JobStage }>('select stage from jobs where id=$1', [jobId]);
    if (stage)
      await withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx.execute(sql`update jobs set stage = ${stage} where id = ${jobId}`);
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: partyActor(seeded.first.parties.operator),
          subjectId: jobId,
          payload: { from: job!.stage, to: stage },
          idempotencyKey: `test:${jobId}:${stage}`,
          jobId,
        });
      });
    const text = 'Could you also gloss the skirting boards and the door frames?';
    const next = await writes(text);
    await workDeskQueue(t.db, seeded.first, {
      ...deps,
      desk: { client: model({ price: true, amendment: () => text }) },
    });
    const after = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, before!.file.id));
    expect(after!.file.turns.map((turn) => turn.id)).toContain(next.turnId);
    const held = after!.file.held.filter((item) => item.reason.startsWith('scope_changed:'));
    expect(held.map((item) => item.reason)).toEqual(
      stage ? [] : [expect.stringContaining(`possible amendment to quote ${quote!.quoteId}`)],
    );
  },
);

// Batch 5's live re-play (30 Oct 2026), the sweep's s016 and s047: the returning customer's tap job,
// quoted, booked and done outside the chat, left its file at `ready`, so the router was shown it as a
// second case being scoped, and every answer about the new work opened a case of its own.
it("shows the router a finished job's case at the job's stage, not at its file's", async () => {
  const { providers, writes } = fixture();
  const lead = await writes('Please quote for one blind fitted. NG1 1AA.');
  await workDeskQueue(t.db, seeded.first, {
    providers,
    now,
    quietMs: 0,
    desk: { client: model({ price: true }) },
  });
  const stored = (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId)))!;
  const jobId = stored.jobId!;
  const shown = async () =>
    (await withBusiness(t.db, seeded.first, (scope) => openCasesOf(scope, [stored], []))).map((c) => c.stage);
  expect(await shown()).toEqual([stored.file.stage]);
  const [job] = await t.admin<{ stage: JobStage }>('select stage from jobs where id=$1', [jobId]);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.execute(sql`update jobs set stage = 'verifying' where id = ${jobId}`);
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: partyActor(seeded.first.parties.operator),
      subjectId: jobId,
      payload: { from: job!.stage, to: 'verifying' },
      idempotencyKey: `test:${jobId}:verifying:shown`,
      jobId,
    });
  });
  expect(await shown()).toEqual(['verifying']);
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
      await holdJob(version.jobId);
      await approveOrEditQuote(t.db, seeded.first, {
        versionId: version.id,
        byPartyId: seeded.first.parties.operator,
      });
      const held = await approveOrEditQuote(t.db, seeded.first, {
        versionId: version.id,
        byPartyId: seeded.first.parties.contractor,
        kind: 'extra_work',
        edit: {
          lines: [
            {
              lineKey: 'extra_1',
              add: { title: 'Fit another blind', category: 'curtain_blinds', minutes: 40 },
            },
          ],
        },
        sentToOperator: ['extra_1'],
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
    // Picks never sends Handy's price on a version whose scope has moved on.
    const picked = await withBusiness(t.db, seeded.first, (scope) =>
      approveForPicks(scope, version.id, now()),
    ).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    expect(picked).not.toBe(true);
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

it.each(['effect', 'save'] as const)(
  'fences a scoped turn at its %s after newer customer input',
  async (boundary) => {
    const { providers, writes } = fixture();
    const lead = await writes('I need one blind fitted.');
    await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client: model() } });
    const held = await withBusiness(t.db, seeded.first, async (scope) => {
      const stored = await openCaseFileOf(scope, lead.partyId);
      stored!.file.benMarkedScoped = { by: 'system:test', at: now().toISOString() };
      await saveCaseFile(scope, stored!, { by: 'system:test', now: now() });
      return stored!;
    });
    let committed = false;
    const run = leadScopedTurn(
      t.db,
      seeded.first,
      (assertCurrent) =>
        ({
          scoped: async (file: Parameters<Desk['scoped']>[0]) => {
            await writes('Actually, please fit two blinds.');
            if (boundary === 'effect')
              await withBusiness(t.db, seeded.first, async (scope) => {
                await assertCurrent(scope);
                committed = true;
              });
            file.job.type = 'obsolete scoped result';
            return { runId: 'scoped-test' };
          },
        }) as unknown as Desk,
      now,
    );
    expect(await run(held.file.id)).toBe('skipped');
    expect(committed).toBe(false);
    const current = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId));
    expect(current!.file.job.type).not.toBe('obsolete scoped result');
  },
);

it('retries released work through the queue with fresh input after an overlapping message', async () => {
  const { providers, writes } = fixture();
  const lead = await writes('Can you fit one blind?');
  await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client: model() } });
  const itemId = await withBusiness(t.db, seeded.first, async (scope) => {
    const stored = (await openCaseFileOf(scope, lead.partyId))!;
    const item = holdItem(stored.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can you fit one blind?',
      reason: 'confirm this work',
      missing: { kind: 'row', name: 'services' },
    });
    if (!item.ok) throw new Error(item.reason);
    const released = releaseItem(stored.file, item.value.id, item.value.approver, 'Yes, we can.', { now });
    if (!released.ok) throw new Error(released.reason);
    await saveCaseFile(scope, stored, { by: 'system:test', now: now() });
    await enqueueJob(
      scope,
      {
        type: 'case.released',
        payload: { caseFileId: stored.file.id, itemId: item.value.id },
        dedupeKey: `test-release:${item.value.id}`,
      },
      now(),
    );
    return item.value.id;
  });
  let attempts = 0;
  const answered: string[] = [];
  const run = leadScopedTurn(
    t.db,
    seeded.first,
    (assertCurrent) =>
      ({
        released: async (file: Parameters<Desk['released']>[0], releasedId: string) => {
          expect(releasedId).toBe(itemId);
          if (++attempts === 1) await writes('Actually, fit two blinds please.');
          await withBusiness(t.db, seeded.first, assertCurrent);
          answered.push(file.turns.filter((turn) => turn.direction === 'inbound').at(-1)!.body);
          return { runId: 'released-retry-test', delivered: true };
        },
      }) as unknown as Desk,
    now,
  );
  const worker = createWorker({
    db: t.db,
    clock: now,
    retryDelayMs: () => 1000,
    handlers: {
      'case.released': (work: QueueWork<'case.released'>) =>
        run(work.payload.caseFileId, work.payload.itemId),
    } as Partial<QueueHandlers> as QueueHandlers,
  });
  expect((await worker.runDue()).retried).toBe(1);
  expect(answered).toEqual([]);
  await workDeskQueue(t.db, seeded.first, { providers, now, quietMs: 0, desk: { client: model() } });
  at = new Date(at.getTime() + 1000);
  expect((await worker.runDue()).done).toBe(1);
  expect(attempts).toBe(2);
  expect(answered).toEqual(['Actually, fit two blinds please.']);
});
