// Intent: the approved manual quote plan's second change. An empty quote offers Handy's draft where
// the customer has been in touch; Handy fills in a job Ben types, one job for each piece of work;
// asking saves no quote and sends nothing; only someone who may approve quotes may ask.
import { randomUUID } from 'node:crypto';
import { FakeModelClient, type QuoteAgentOutput } from '@handy-os/agents';
import { ensureConversation } from '@handy-os/comms';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  ManualQuoteDraft,
  ManualQuotePreview,
  ManualQuoteStartView,
  systemActor,
  type ManualQuoteJob,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-11-04T10:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
let handymanSubject: string;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  handymanSubject = await addTestHandyman(t.db, seeded.first, {
    skills: ['general'],
    radiusMiles: 15,
    now: NOW,
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, {
      partyId: handymanSubject,
      provider: 'clerk',
      subject: handymanSubject,
      by: systemActor('test'),
    }),
  );
}, 120_000);
afterAll(() => t.close());

const line = (over: Partial<QuoteAgentOutput['lines'][number]>): QuoteAgentOutput['lines'][number] => ({
  line_key: null,
  description: '',
  hours: 1,
  category: null,
  materials: [],
  confidence: 0.9,
  assumptions: [],
  not_included: [],
  ...over,
});

/** The agent's answer to a pasted message that asks for two things, one of them with an either-or. */
const FILLED: QuoteAgentOutput = {
  lines: [
    line({ description: 'Replace the kitchen mixer tap', hours: 1.25, category: 'plumbing_minor' }),
    line({
      description: 'Repair the old tap instead',
      hours: 0.75,
      category: 'plumbing_minor',
      instead_of: 'Replace the kitchen mixer tap',
    }),
    line({ description: 'Clear the front gutter', hours: 0.75, category: 'guttering', confidence: 0.4 }),
  ],
  open_questions: [{ question: 'How high is the gutter?', impact: 'medium', field: null }],
  no_catalogue_match: [
    {
      line: 'Replace the kitchen mixer tap',
      material: 'Mixer tap',
      quantity: 1,
      estimated_unit_cost_pence: 4500,
    },
  ],
  explanation: 'The tap is replaced and the gutter cleared.',
};

const WORDS = 'the kitchen tap is dripping, swap it or mend it\nand the front gutter is full of leaves';

const model = (answer: () => unknown = () => FILLED) => new FakeModelClient({ specialist: answer });

const app = (client: FakeModelClient | null) =>
  createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date('2099-01-01'),
        },
        handyman: { provider: 'clerk', subject: handymanSubject, expiresAt: new Date('2099-01-01') },
      }),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    ...(client ? { quoteAgent: { client, vroom: null } } : {}),
  });

type Key = 'deskManualQuote' | 'deskManualQuoteDraft' | 'deskManualQuoteFill' | 'deskManualQuotePreview';
const call = (client: FakeModelClient | null, key: Key, jobId: string, body?: unknown, who = 'operator') =>
  app(client).request(API_ROUTES[key].path.replace(':jobId', jobId), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${who}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function newJob(message?: string) {
  const customerPartyId = seeded.first.parties.customer;
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId,
    skills: ['general'],
    postcode: 'NG1 1AA',
    priced: false,
  });
  if (message)
    await withBusiness(t.db, seeded.first, async (scope) => {
      const by = systemActor('test');
      const { conversationId } = await ensureConversation(scope, customerPartyId, by);
      const { file } = openConversation(
        { personId: customerPartyId, text: message, at: NOW.toISOString() },
        {
          now: () => NOW,
          newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`),
        },
      );
      await createCaseFile(scope, { file, conversationId, partyId: customerPartyId, jobId, by });
    });
  return jobId;
}

const written = async () =>
  (
    await t.admin<{ events: string; queued: string; versions: string }>(
      'select (select count(*) from events) as events, (select count(*) from queue.jobs) as queued, (select count(*) from quote_versions) as versions',
    )
  )[0];

const start = async (client: FakeModelClient | null, jobId: string) =>
  ManualQuoteStartView.parse(await (await call(client, 'deskManualQuote', jobId)).json());

it('offers Handy’s draft only where the customer has been in touch and a model is connected', async () => {
  const heard = await newJob('Could you put up two shelves?');
  const silent = await newJob();
  expect(await start(model(), heard)).toMatchObject({ handyFills: true, handyDrafts: true });
  expect(await start(model(), silent)).toMatchObject({ handyFills: true, handyDrafts: false });
  expect(await start(null, heard)).toMatchObject({ handyFills: false, handyDrafts: false });
});

it('makes a job of each piece of a pasted message, ready to price, and saves and sends nothing', async () => {
  const jobId = await newJob('Could you put up two shelves?');
  const client = model();
  const before = await written();
  const response = await call(client, 'deskManualQuoteFill', jobId, {
    words: WORDS,
    listed: [{ title: 'Put up two shelves', minutes: 90 }],
  });
  expect(response.status).toBe(200);
  const draft = ManualQuoteDraft.parse(await response.json());
  expect(draft.jobs.map(({ title, category, minutes }) => ({ title, category, minutes }))).toEqual([
    { title: 'Replace the kitchen mixer tap', category: 'plumbing_minor', minutes: 75 },
    { title: 'Repair the old tap instead', category: 'plumbing_minor', minutes: 45 },
    { title: 'Clear the front gutter', category: 'guttering', minutes: 45 },
  ]);
  const [tap, repair, gutter] = draft.jobs as [ManualQuoteJob, ManualQuoteJob, ManualQuoteJob];
  expect(tap.materials).toEqual([{ name: 'Mixer tap', quantity: 1, unitCostPence: 4500 }]);
  expect(repair.insteadOf).toBe(tap.lineKey);
  expect(draft.notes).toEqual(
    expect.arrayContaining([
      { lineKey: gutter.lineKey, text: 'Handy is not sure of the time or parts here.' },
      { lineKey: null, text: 'Not known yet: How high is the gutter?' },
    ]),
  );
  expect(client.calls).toHaveLength(1);
  expect(client.calls[0]!.user).toContain(WORDS);
  expect(client.calls[0]!.user).toContain('Put up two shelves');
  expect(await written()).toEqual(before);

  const priced = ManualQuotePreview.parse(
    await (await call(client, 'deskManualQuotePreview', jobId, { jobs: draft.jobs })).json(),
  );
  expect(priced.jobs.map((job) => job.lineKey)).toEqual([tap.lineKey, gutter.lineKey]);
  expect(priced.totalPence).toBe(priced.jobs.reduce((sum, job) => sum + job.amountPence, 0));
  expect(priced.options).toEqual([
    expect.objectContaining({ lineKey: repair.lineKey, insteadOf: tap.lineKey }),
  ]);
});

it('refuses an either-or option with no job to be the other choice for', async () => {
  const jobId = await newJob();
  const alone: ManualQuoteJob = {
    lineKey: 'repair',
    title: 'Repair the old tap',
    category: 'plumbing_minor',
    minutes: 45,
    materials: [],
    steps: [],
    assumptions: [],
    notIncluded: [],
    insteadOf: 'tap',
  };
  const refused = await call(null, 'deskManualQuotePreview', jobId, {
    jobs: [alone, { ...alone, lineKey: 'shelf', title: 'Put up a shelf', insteadOf: undefined }],
  });
  expect(refused.status).toBe(400);
});

it('says there is no draft when the model cannot answer', async () => {
  const jobId = await newJob('Could you put up two shelves?');
  const down = model(() => ({ error: 'the provider is down' }));
  const before = await written();
  for (const [key, body] of [
    ['deskManualQuoteDraft', {}],
    ['deskManualQuoteFill', { words: WORDS, listed: [] }],
  ] as const) {
    const response = await call(down, key, jobId, body);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: 'no_draft',
      reason: 'Handy could not answer. Try again.',
    });
  }
  expect(await written()).toEqual(before);
});

it('gives no quote words when it makes no job of gas work', async () => {
  const jobId = await newJob();
  const gas = model(() => ({
    lines: [],
    open_questions: [],
    no_catalogue_match: [],
    gas_work: true,
    headline: 'Boiler fault needs a Gas Safe engineer',
    job_top_line: 'Boiler losing pressure',
    explanation: 'This is gas work.',
  }));
  const response = await call(gas, 'deskManualQuoteFill', jobId, {
    words: 'the boiler keeps losing pressure',
    listed: [],
  });
  expect(ManualQuoteDraft.parse(await response.json())).toMatchObject({
    jobs: [],
    words: null,
    notes: [{ lineKey: null, text: 'Handy does not price gas work. Check these jobs.' }],
  });
});

it('lets only someone who may approve quotes ask, and pays for no model when refused', async () => {
  const jobId = await newJob('Could you put up two shelves?');
  const client = model();
  for (const [key, body] of [
    ['deskManualQuoteDraft', {}],
    ['deskManualQuoteFill', { words: WORDS, listed: [] }],
  ] as const) {
    expect((await call(client, key, jobId, body, 'handyman')).status).toBe(403);
    expect((await call(null, key, jobId, body)).status).toBe(503);
  }
  expect(client.calls).toHaveLength(0);
});
