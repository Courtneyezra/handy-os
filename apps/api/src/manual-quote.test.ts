// Intent (the founder, 4 Dec 2026): Ben makes and changes a customer's quote from the desk, at Handy's
// own prices, and a price Ben types never leaves the job below the profit floor. A quote that cannot be
// delivered says why and can be sent again, and one held for Ben says what holds it.
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  ManualQuotePreview,
  QuoteCheckoutStarted,
  QuoteChoicePrice,
  QuotePageView,
  QuotePicksView,
  ManualQuoteSent,
  ManualQuoteStartView,
  QUOTE_PAGE_ROUTES,
  APPROVED_TEMPLATE_SETTING,
  LANDLORD_PRICE_TEMPLATE,
  QUOTE_READY_TEMPLATE,
  partyActor,
  systemActor,
  TREE_WORK_ACCREDITATION,
  TREE_WORK_SCOPE_KEY,
  type ManualQuoteJob,
  type ManualQuoteRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  liftOptOut,
  linkLogin,
  partyForTypedPhone,
  recordOptOut,
} from '@handy-os/identity';
import { attributeTurnToJob, deliveryReported, ensureConversation, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createCaseFile, takeThread } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { loadV1Journeys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  memoryObjectStore,
  postJobToFeed,
  setContractorProfile,
  raiseIfNothingToBook,
  vetHandyman,
  reportProgress,
  proposeExtraWork,
  pendingExtraWork,
  matchJob,
} from '@handy-os/orchestration';
import { answerAbility } from '@handy-os/scheduling';
import {
  addTestHandyman,
  addTestJob,
  customerSaidYes,
  milesNorth,
  TEST_CENTRE,
} from '@handy-os/orchestration/testing';
import {
  approveOrEditQuote,
  decideQuoteLines,
  draftAgentQuote,
  createQuoteLink,
  loadQuoteVersion,
  loadQuoteForJob,
  importedLinesToRefile,
  previewManualQuote,
  recordImportedQuote,
  refileImportedLine,
  recordTenantDays,
  QUOTE_LINK_RETRY_DELAY_MS,
  retryApprovedQuoteLink,
  setQuotingSetting,
  startManualQuote,
  type AgentDraftInput,
} from '@handy-os/quoting';
import { createApp } from './app';
import { factsOf } from './views/ops-metrics';
import { seedFixtureCustomer, seedFixtureHandyman } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const NOW = new Date('2026-10-09T10:00:00Z');
const ORIGIN = 'https://api.example.invalid';
const SECRET = 'manual_quote_test_secret';
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());
const work = (
  lineKey: string,
  title: string,
  category: ManualQuoteJob['category'],
  minutes: number,
  more: Partial<ManualQuoteJob> = {},
): ManualQuoteJob => ({
  lineKey,
  title,
  category,
  minutes,
  materials: [],
  steps: [],
  assumptions: [],
  notIncluded: [],
  ...more,
});
const shelves = work('shelves', 'Put up shelves', 'shelving', 120, {
  materials: [{ skuCode: 'MAT-PLUGS-BROWN', quantity: 1 }],
});
const inputs: ManualQuoteRequest = { jobs: [shelves] };
const newJob = () =>
  addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
const files = memoryObjectStore({ durability: 'stored' });
function app(handyman?: string, extras: Partial<Parameters<typeof createApp>[0]> = {}, clock = () => NOW) {
  return createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date('2099-01-01'),
        },
        handyman: { provider: 'clerk', subject: handyman ?? 'nobody', expiresAt: new Date('2099-01-01') },
      }),
      clerkWebhookSigningSecret: null,
      now: clock,
    },
    photos: files,
    ...extras,
  });
}
function request(
  key: 'deskManualQuote' | 'deskManualQuotePreview' | 'deskManualQuoteSend',
  jobId: string,
  body?: unknown,
  who = 'operator',
  businessId = seeded.first.businessId,
) {
  return new Request(ORIGIN + API_ROUTES[key].path.replace(':jobId', jobId), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${who}`,
      [BUSINESS_HEADER]: businessId,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A job nobody has booked: it has no tasks yet, so its Feed post is made of the quote's lines. */
const unbookedJob = () =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const { businessId } = scope;
    const objectiveId = randomUUID();
    const jobId = randomUUID();
    const customerPartyId = seeded.first.parties.customer;
    const propertyId = seeded.first.propertyId;
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Test job',
      requestedByPartyId: customerPartyId,
      propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: systemActor('test'),
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    await scope.tx
      .insert(schema.jobs)
      .values({ id: jobId, businessId, objectiveId, propertyId, customerPartyId, stage: 'scoping' });
    await appendEvent(scope, {
      type: 'job.created',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    return jobId;
  });

/** The job has a handyman: its price is worked out on that handyman's pay. */
const assignLead = (jobId: string, contractorPartyId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    await scope.tx
      .insert(schema.assignments)
      .values({ id, businessId: scope.businessId, jobId, contractorPartyId, role: 'lead' });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: id,
      payload: { jobId, contractorPartyId, role: 'lead' },
      jobId,
      idempotencyKey: `test:assignment:${id}`,
    });
  });

/** Ben has vetted a general handyman near the job, so a price he sends has someone to go to. */
async function vettedHandyman(where: { base?: typeof TEST_CENTRE; days?: [] } = { days: [] }) {
  const general = await addTestHandyman(t.db, seeded.first, { skills: ['general'], now: NOW, ...where });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(
      scope,
      { partyId: general, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    ),
  );
}
const previewOf = async (api: ReturnType<typeof app>, jobId: string, body: unknown) => {
  const response = await api.fetch(request('deskManualQuotePreview', jobId, body));
  expect(response.status).toBe(200);
  return ManualQuotePreview.parse(await response.json());
};
const startOf = async (api: ReturnType<typeof app>, jobId: string) =>
  ManualQuoteStartView.parse(await (await api.fetch(request('deskManualQuote', jobId))).json());
const sendLinks = async (jobId: string) =>
  (
    await t.admin<{ count: number }>(
      "select count(*)::int as count from queue.jobs where payload->>'jobId' = $1 and type = 'quote.send_link'",
      [jobId],
    )
  )[0]!.count;
/** Handy's own draft of two jobs, as its quoting agent writes one. */
const handyDraft = (jobId: string): AgentDraftInput => ({
  jobId,
  pricedForPartyId: null,
  lines: [
    {
      lineKey: 'shelves',
      description: 'Put up shelves',
      category: 'shelving',
      minutes: 120,
      materials: [{ ref: 'sku:MAT-PLUGS-BROWN', quantity: 1 }],
      allowances: [{ name: 'Shelf brackets', quantity: 4, unitCostPence: 350 }],
      confidence: 0.9,
      assumptions: ['The wall is brick.'],
    },
    {
      lineKey: 'tap',
      description: 'Replace a kitchen tap',
      category: 'plumbing_minor',
      minutes: 60,
      materials: [],
      confidence: 0.9,
      assumptions: [],
    },
  ],
  openQuestions: [],
  explanation: 'Two small jobs in one visit.',
  flexDays: {},
  attemptKey: `test:${jobId}`,
  scopeConfident: true,
});

it('previews without writes, rejects a total and money in the words, and sends once', async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const api = app();
  const before = await t.admin<{ count: number }>('select count(*)::int as count from events');
  const priced = await previewOf(api, jobId, inputs);
  expect(priced.totalPence).toBeGreaterThan(priced.depositPence);
  expect(priced.canSend).toBe(true);
  expect(priced.replaces).toBeNull();
  expect(priced.dates.map((date) => date.label)).toEqual(['Pick a day', 'Within 48 hours', 'Let us pick']);
  expect(await t.admin('select count(*)::int as count from events')).toEqual(before);
  for (const body of [{ ...inputs, totalPence: 100 }, { jobs: [{ ...shelves, title: 'Shelves for £50' }] }])
    expect((await api.fetch(request('deskManualQuotePreview', jobId, body))).status).toBe(400);
  const longer = { jobs: [{ ...shelves, minutes: 240 }], previewKey: priced.previewKey };
  expect((await api.fetch(request('deskManualQuoteSend', jobId, longer))).status).toBe(409);
  const send = { ...inputs, previewKey: priced.previewKey };
  const first = await api.fetch(request('deskManualQuoteSend', jobId, send));
  expect(first.status).toBe(200);
  const created = ManualQuoteSent.parse(await first.json());
  expect(created).toMatchObject({ created: true, held: null });
  const again = ManualQuoteSent.parse(
    await (await api.fetch(request('deskManualQuoteSend', jobId, send))).json(),
  );
  expect(again).toMatchObject({ versionId: created.versionId, created: false });
  expect(await sendLinks(jobId)).toBe(1);
  expect(await startOf(api, jobId)).toMatchObject({ available: true, versionId: created.versionId });
});

// Intent: Handy does not price gas work, so a job Ben typed for it is refused by name, not priced as the
// placeholder the card showed while Handy read it.
it('refuses a typed gas job at the preview and the send, whatever work stands beside it', async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const api = app();
  const gas = { jobs: [shelves, { ...shelves, lineKey: 'gas', title: 'Service the gas boiler' }] };
  const { previewKey } = await previewOf(api, jobId, inputs);
  const before = await t.admin<{ count: number }>('select count(*)::int as count from events');
  for (const [route, body] of [
    ['deskManualQuotePreview', gas],
    ['deskManualQuoteSend', { ...gas, previewKey }],
  ] as const) {
    const refused = await api.fetch(request(route, jobId, body));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'rejected',
      reason: '"Service the gas boiler" is gas work, which Handy does not price.',
    });
  }
  expect(await t.admin('select count(*)::int as count from events')).toEqual(before);
});

// Intent: the approved plan's "If the customer writes while Ben is working, the check step shows the
// new message before he sends."
it('refuses a send checked before the customer’s latest message, writing nothing', async () => {
  await vettedHandyman();
  const phone = '+447700900191';
  const { jobId } = await customerAt('phone_e164', phone);
  const api = app();
  const checked = await previewOf(api, jobId, inputs);
  await writes(phone, 'sms', new Date(NOW.getTime() - 1_000));
  const send = (previewKey: string) =>
    api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey }));
  expect((await send(checked.previewKey)).status).toBe(409);
  expect(await startOf(api, jobId)).toMatchObject({ versionId: null });
  expect(await sendLinks(jobId)).toBe(0);
  const readAgain = await previewOf(api, jobId, inputs);
  expect(await (await send(readAgain.previewKey)).json()).toMatchObject({ created: true, held: null });
});

// The floor is a job's own: one price that is too low says nothing against a fair one beside it.
it('flags only the typed price that is too low, not a fair one typed beside it', async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const api = app();
  const tap = work('tap', 'Replace a kitchen tap', 'plumbing_minor', 60);
  const handys = await previewOf(api, jobId, { jobs: [shelves, tap] });
  const fair = handys.jobs[1]!.amountPence + 500;
  const priced = await previewOf(api, jobId, {
    jobs: [
      { ...shelves, typedPricePence: 100 },
      { ...tap, typedPricePence: fair },
    ],
  });
  expect(priced.jobs.map((job) => [job.lineKey, job.tooLow])).toEqual([
    ['shelves', true],
    ['tap', false],
  ]);
});

it('keeps the price Ben typed when the quote is approved again for a handyman placed since', async () => {
  // A town with no handyman yet.
  const town = milesNorth(200);
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
    location: town,
  });
  const api = app();
  const handys = await previewOf(api, jobId, inputs);
  const typedPricePence = handys.jobs[0]!.amountPence + 1700;
  const typed = { jobs: [{ ...shelves, typedPricePence }] };
  const priced = await previewOf(api, jobId, typed);
  const sent = ManualQuoteSent.parse(
    await (
      await api.fetch(request('deskManualQuoteSend', jobId, { ...typed, previewKey: priced.previewKey }))
    ).json(),
  );
  expect(sent).toMatchObject({ held: 'nobody_to_offer', delivery: null });
  await assignLead(jobId, await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW));
  const approved = await approveOrEditQuote(
    t.db,
    seeded.first,
    { versionId: sent.versionId, byPartyId: seeded.first.parties.operator },
    NOW,
  );
  const version = await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, approved.versionId),
  );
  expect(approved.versionId).not.toBe(sent.versionId);
  expect(version!.lines[0]!.linePence).toBe(typedPricePence);
});

it('brings a job’s Feed post to the work Ben has just quoted, and back again', async () => {
  await vettedHandyman();
  const jobId = await unbookedJob();
  const api = app();
  const send = async (jobs: ManualQuoteJob[]) => {
    const priced = await previewOf(api, jobId, { jobs });
    const response = await api.fetch(
      request('deskManualQuoteSend', jobId, { jobs, previewKey: priced.previewKey }),
    );
    expect(response.status).toBe(200);
  };
  const posted = async () => {
    const [row] = await t.admin<{ parts: unknown }>('select parts from feed_posts where job_id = $1', [
      jobId,
    ]);
    return JSON.stringify(row!.parts);
  };
  const tap = work('tap', 'Replace a kitchen tap', 'plumbing_minor', 60);
  await send([shelves]);
  await withBusiness(t.db, seeded.first, (scope) => postJobToFeed(scope, jobId, NOW));
  expect(await posted()).not.toContain('kitchen tap');
  await send([shelves, tap]);
  expect(await posted()).toContain('kitchen tap');
  await send([shelves]);
  expect(await posted()).not.toContain('kitchen tap');
});

// Intent: the skills Handy filed a job to stay with the same work
// through Ben's check and send, and go when he moves the job to another category.
it('keeps the skills a job was filed to through the desk, and drops them when Ben changes its category', async () => {
  await vettedHandyman();
  const jobId = await unbookedJob();
  const api = app();
  const send = async (jobs: ManualQuoteJob[]) => {
    const priced = await previewOf(api, jobId, { jobs });
    const response = await api.fetch(
      request('deskManualQuoteSend', jobId, { jobs, previewKey: priced.previewKey }),
    );
    expect(response.status).toBe(200);
  };
  const stored = async () =>
    (
      await t.admin<{ line_key: string; category: string; subcategories: string[] }>(
        `select l.line_key, l.category, l.subcategories from quote_lines l
         join quote_versions v on v.business_id = l.business_id and v.id = l.quote_version_id
         join quotes q on q.business_id = v.business_id and q.id = v.quote_id
         where q.job_id = $1 and v.version_no = (select max(v2.version_no) from quote_versions v2 where v2.business_id = v.business_id and v2.quote_id = v.quote_id)`,
        [jobId],
      )
    ).map((row) => [row.line_key, row.category, row.subcategories]);
  const filed = { ...shelves, subcategories: ['shelves' as const] };
  await send([filed]);
  expect(await stored()).toEqual([['shelves', 'shelving', ['shelves']]]);
  // Sent back without them (an older page), the same work keeps what it was filed to.
  await send([{ ...shelves, minutes: 150 }]);
  expect(await stored()).toEqual([['shelves', 'shelving', ['shelves']]]);
  // New words on the same key and category are other work: the list sent back unchanged is the form's stale copy.
  await send([{ ...filed, title: 'Put up a coat rack', minutes: 150 }]);
  expect(await stored()).toEqual([['shelves', 'shelving', []]]);
  // A skill of another trade is never taken from the request, whatever the standing line was.
  await send([{ ...filed, subcategories: ['shelves', 'sockets_switches'] }]);
  expect(await stored()).toEqual([['shelves', 'shelving', ['shelves']]]);
  // Moved to another category, a skill of the old one is dropped.
  await send([{ ...filed, category: 'carpentry', minutes: 150 }]);
  expect(await stored()).toEqual([['shelves', 'carpentry', []]]);
});

// Intent: a hand-priced tree pruning line Ben files under Hedges and shrubs reaches the accredited, vetted
// specialist who answered only that skill; clearing the skill puts the whole kind of work back.
it('makes a tree pruning line filed to hedges and shrubs eligible for the accredited specialist, and not once the skill is cleared', async () => {
  const specialist = await addTestHandyman(t.db, seeded.first, {
    skills: ['garden_maintenance'],
    accreditations: [TREE_WORK_ACCREDITATION],
    now: NOW,
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    await vetHandyman(
      scope,
      { partyId: specialist, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    );
    await answerAbility(
      scope,
      {
        partyId: specialist,
        subcategory: 'hedges_shrubs',
        answer: 'yes',
        by: 'desk',
        actor: systemActor('test'),
      },
      NOW,
    );
  });
  const jobId = await unbookedJob();
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ scope: { [TREE_WORK_SCOPE_KEY]: true } })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:tree-mark:${jobId}`,
      jobId,
    });
    await scope.tx
      .update(schema.properties)
      .set({ latitude: TEST_CENTRE.latitude, longitude: TEST_CENTRE.longitude, locationSource: 'postcode' })
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: systemActor('test'),
      subjectId: seeded.first.propertyId,
      payload: {},
      idempotencyKey: `test:tree-located:${jobId}`,
    });
  });
  const api = app();
  const send = async (jobs: ManualQuoteJob[]) => {
    const priced = await previewOf(api, jobId, { jobs });
    const response = await api.fetch(
      request('deskManualQuoteSend', jobId, { jobs, previewKey: priced.previewKey }),
    );
    expect(response.status).toBe(200);
  };
  const eligible = () =>
    withBusiness(t.db, seeded.first, async (scope) =>
      (await matchJob(scope, { jobId }, NOW)).map((candidate) => candidate.contractorPartyId),
    );
  const pruning = work('pruning', 'Reduce the crown of the beech', 'garden_maintenance', 240);
  await send([{ ...pruning, subcategories: ['hedges_shrubs'] }]);
  expect(await eligible()).toContain(specialist);
  // Cleared with an explicit empty list, the standing skill does not come back: the whole kind is needed.
  await send([{ ...pruning, minutes: 300, subcategories: [] }]);
  expect(await eligible()).not.toContain(specialist);
});

// Intent: an old two-trade line, re-filed to both its trades, keeps both through preview and send
// from the desk, and loses them when Ben moves the line to other work.
it('keeps both trades of a re-filed moved-over line through the desk, and drops them when Ben retitles it', async () => {
  await vettedHandyman();
  const jobId = await unbookedJob();
  const words = 'Replace the electric shower in the bathroom';
  const imported = await withBusiness(t.db, seeded.first, (scope) =>
    recordImportedQuote(scope, {
      jobId,
      sourceKey: `test:desk-shower:${jobId}`,
      standing: 'approved',
      approvedByPartyId: seeded.first.parties.operator,
      agreedLabourSharePercent: 60,
      lines: [
        { description: words, category: 'other', minutes: 120, labourPence: 12000, materialsPence: 3000 },
      ],
      depositPence: 0,
      by: systemActor('test'),
    }),
  );
  const [line] = await withBusiness(t.db, seeded.first, importedLinesToRefile);
  const kept = await withBusiness(t.db, seeded.first, (scope) =>
    refileImportedLine(scope, {
      lineId: line!.lineId,
      category: 'bathroom_fitting',
      subcategories: ['shower_screens', 'sockets_switches'],
      by: systemActor('test'),
    }),
  );
  expect(kept).toBe('refiled');
  const standing = (await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, imported.versionId),
  ))!.lines[0]!;
  expect([standing.category, standing.subcategories]).toEqual([
    'bathroom_fitting',
    ['shower_screens', 'sockets_switches'],
  ]);
  const api = app();
  const send = async (jobs: ManualQuoteJob[]) => {
    const priced = await previewOf(api, jobId, { jobs });
    const response = await api.fetch(
      request('deskManualQuoteSend', jobId, { jobs, previewKey: priced.previewKey }),
    );
    expect(response.status).toBe(200);
    return priced;
  };
  const stored = async () =>
    (
      await t.admin<{ line_key: string; description: string; category: string; subcategories: string[] }>(
        `select l.line_key, l.description, l.category, l.subcategories from quote_lines l
         join quote_versions v on v.business_id = l.business_id and v.id = l.quote_version_id
         join quotes q on q.business_id = v.business_id and q.id = v.quote_id
         where q.job_id = $1 and v.version_no = (select max(v2.version_no) from quote_versions v2 where v2.business_id = v.business_id and v2.quote_id = v.quote_id)`,
        [jobId],
      )
    ).map((row) => [row.line_key, row.description, row.category, row.subcategories]);
  const shower = work(standing.lineKey, words, 'bathroom_fitting', 120);
  // Sent back as an older page would, with no skills: the same work keeps both.
  await send([shower]);
  expect(await stored()).toEqual([
    [standing.lineKey, words, 'bathroom_fitting', ['shower_screens', 'sockets_switches']],
  ]);
  // New words under the same key are other work: neither trade stays.
  await send([
    {
      ...shower,
      title: 'Replace the bathroom extractor fan',
      subcategories: ['shower_screens', 'sockets_switches'],
    },
  ]);
  expect(await stored()).toEqual([
    [standing.lineKey, 'Replace the bathroom extractor fan', 'bathroom_fitting', []],
  ]);
});

it('says whether the message went, and tries it again when the same quote is sent again', async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const providers = createFakeProviders(`${jobId}:delivery`);
  const api = app(undefined, { delivery: { providers, publicSiteOrigin: ORIGIN, now: () => NOW } });
  const priced = await previewOf(api, jobId, inputs);
  const send = async () =>
    ManualQuoteSent.parse(
      await (
        await api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey: priced.previewKey }))
      ).json(),
    );
  for (const channel of ['whatsapp', 'sms'] as const)
    providers.messaging.failNext(channel, seeded.first.customerPhone, null);
  const failed = await send();
  expect(failed.held).toBeNull();
  expect(failed.delivery).toBe('retrying');
  // The desk is carrying it now, so the queue's own copy waits its turn.
  const [queue] = await t.admin<{ wait: number }>(
    "select extract(epoch from run_at - created_at)::int as wait from queue.jobs where payload->>'jobId' = $1 and type = 'quote.send_link'",
    [jobId],
  );
  expect(queue!.wait).toBeGreaterThanOrEqual(QUOTE_LINK_RETRY_DELAY_MS / 1000);
  // The provider is back.
  providers.messaging = createFakeProviders(`${jobId}:back`).messaging;
  const again = await send();
  expect(again).toMatchObject({ versionId: failed.versionId, created: false, delivery: 'sent' });
});

// Desk rulebook Q15: Handy's own price waits a few minutes before it goes; Ben's press goes when he
// makes it.
it('sends Ben’s quote at once while Handy’s own prices wait their few minutes', async () => {
  await vettedHandyman();
  const { jobId } = await customerAt('phone_e164', '+447700900190');
  const sendWait = (wait: { minMinutes: number; maxMinutes: number }) =>
    withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(scope, 'quoting.send_wait', wait, systemActor('test')),
    );
  await sendWait({ minMinutes: 3, maxMinutes: 8 });
  try {
    const { providers, send } = await checkedSend(jobId);
    expect((await send()).delivery).toBe('sent');
    expect(providers.messaging.sent).toHaveLength(1);
  } finally {
    await sendWait({ minMinutes: 0, maxMinutes: 0 });
  }
});

/** A customer of her own, reached at one address. */
const customerAt = async (kind: 'email' | 'phone_e164', value: string) => {
  const partyId = await seedFixtureCustomer(t.db, seeded.first);
  const identifierId = await withBusiness(t.db, seeded.first, (scope) =>
    addIdentifier(scope, { partyId, address: { kind, value }, source: 'seed', by: systemActor('test') }),
  );
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: partyId,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
  return { partyId, identifierId, jobId };
};

/** Check a quote and send it through the desk's routes, with the message carried at once. */
const checkedSend = async (jobId: string) => {
  const providers = createFakeProviders(`${jobId}:wire`);
  const api = app(undefined, { delivery: { providers, publicSiteOrigin: ORIGIN, now: () => NOW } });
  const priced = await previewOf(api, jobId, inputs);
  const send = async () =>
    ManualQuoteSent.parse(
      await (
        await api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey: priced.previewKey }))
      ).json(),
    );
  return { providers, priced, send };
};

const takeOver = (customerPartyId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const by = partyActor(seeded.first.parties.operator);
    const { conversationId } = await ensureConversation(scope, customerPartyId, by);
    await takeThread(scope, { conversationId, by, at: NOW, idempotencyKey: `test:take:${conversationId}` });
  });

const quoteTurns = (jobId: string) =>
  t.admin<{ approver: string; template_id: string | null }>(
    "select approver, template_id from turns where job_id = $1 and direction = 'outbound' and status = 'sent'",
    [jobId],
  );

/** Whether the ops console's facts hold a quote sent on the job, read from the record in its order. */
const countedAsSent = async (jobId: string) => {
  const rows = await t.admin<{
    seq: string;
    type: string;
    actor: string;
    subject_id: string;
    job_id: string | null;
    party_id: string | null;
    payload: Record<string, unknown>;
  }>('select seq, type, actor, subject_id, job_id, party_id, payload from events where business_id = $1', [
    seeded.first.businessId,
  ]);
  // One instant for all: the record dates some events by the wall clock and the send by the test's.
  return factsOf(
    rows.map((row) => ({
      seq: Number(row.seq),
      type: row.type,
      actor: row.actor,
      subjectId: row.subject_id,
      jobId: row.job_id,
      partyId: row.party_id,
      payload: row.payload,
      occurredAt: NOW,
    })),
  ).sent.has(jobId);
};

it("sends Ben's quote as his own message, in the words he checked, where he has taken the conversation over", async () => {
  await vettedHandyman();
  const { partyId, jobId } = await customerAt('email', 'held.thread@example.invalid');
  await takeOver(partyId);
  const { providers, priced, send } = await checkedSend(jobId);
  expect(await countedAsSent(jobId)).toBe(false);
  const result = await send();
  expect(result.delivery).toBe('sent');
  expect(providers.email.sent.map((mail) => mail.text)).toEqual([
    priced.message.replace('the link to this quote', result.link!),
  ]);
  expect(await quoteTurns(jobId)).toEqual([
    { approver: partyActor(seeded.first.parties.operator), template_id: null },
  ]);
  expect(await countedAsSent(jobId)).toBe(true);
});

it("carries Ben's held-conversation quote on the queue's retry, outside the WhatsApp window", async () => {
  await vettedHandyman();
  const { partyId, jobId } = await customerAt('phone_e164', '+447700900178');
  await takeOver(partyId);
  const { providers, send } = await checkedSend(jobId);
  providers.messaging.failNext('whatsapp', '+447700900178', null);
  expect((await send()).delivery).toBe('retrying');
  const [queued] = await t.admin<{ payload: { jobId: string; quoteId: string; versionId: string } }>(
    "select payload from queue.jobs where payload->>'jobId' = $1 and type = 'quote.send_link'",
    [jobId],
  );
  const back = createFakeProviders(`${jobId}:back`);
  expect(
    await retryApprovedQuoteLink(t.db, seeded.first, {
      ...queued!.payload,
      providers: back,
      publicSiteOrigin: ORIGIN,
      now: NOW,
    }),
  ).toBe('sent');
  expect(await quoteTurns(jobId)).toEqual([
    { approver: partyActor(seeded.first.parties.operator), template_id: expect.any(String) },
  ]);
});

/** A message from the customer's own number to the business's. */
const writes = async (phone: string, channel: 'sms' | 'whatsapp', at: Date) => {
  const prefix = channel === 'whatsapp' ? 'whatsapp:' : '';
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel,
      from: `${prefix}${phone}`,
      to: `${prefix}${seeded.first.businessPhone}`,
      body: 'Hello, any news on the shelves?',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`The message was not recorded: ${arrived.outcome}`);
  return arrived;
};

/** A job a tenant reported at their landlord's home, with the tenant heard from and nothing handed over. */
async function tenantRepair(tenantPhone: string, landlordPhone: string) {
  const by = systemActor('test');
  const writing = { by, createdFrom: 'staff' as const };
  const tenant = { name: 'Maya Example', phone: tenantPhone };
  const propertyId = await withBusiness(t.db, seeded.first, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: landlordPhone,
      kind: 'landlord',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${landlordPhone.slice(-2)} Test Road, Beeston, NG9 2AB`,
      tenants: [tenant],
    });
    return home.propertyId;
  });
  const { partyId } = await withBusiness(t.db, seeded.first, (scope) =>
    partyForTypedPhone(scope, { ...writing, ...tenant }),
  );
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: partyId,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: by,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:moved:${jobId}`,
      jobId,
    });
    await scope.tx
      .update(schema.properties)
      .set({ latitude: TEST_CENTRE.latitude, longitude: TEST_CENTRE.longitude, locationSource: 'postcode' })
      .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `test:located:${propertyId}`,
    });
  });
  await writes(tenantPhone, 'sms', new Date(NOW.getTime() - 3_600_000));
  return jobId;
}

// Intent: the landlord plan's "only that home's landlord gets the price", for a quote Ben makes of a
// tenant's repair: his check names the landlord, and it waits for the tenant's days.
it('checks and sends a tenant’s repair as the landlord’s quote, which waits for the tenant’s days', async () => {
  await vettedHandyman();
  const jobId = await tenantRepair('+447700900186', '+447700900187');
  const by = systemActor('test');

  const { providers, priced, send } = await checkedSend(jobId);
  expect(priced).toMatchObject({ landlord: 'Robin Example', held: 'tenant_days', canSend: true });
  expect(priced.message).toContain('Hi Robin');
  expect(priced.message).toContain('Your tenant at 87 Test Road');
  const api = app();
  // The preview handed nothing over.
  expect(await startOf(api, jobId)).toMatchObject({ customer: { name: 'Maya Example' }, tenant: null });

  expect(await send()).toMatchObject({ created: true, held: 'tenant_days', delivery: null, link: null });
  expect(await startOf(api, jobId)).toMatchObject({
    customer: { name: 'Robin Example' },
    tenant: 'Maya Example',
  });
  expect(await send()).toMatchObject({ created: false, held: 'tenant_days', delivery: null });
  expect(providers.messaging.sent).toEqual([]);

  const queued = await sendLinks(jobId);
  await withBusiness(t.db, seeded.first, (scope) =>
    recordTenantDays(scope, { jobId, days: [{ day: '2026-10-13', slot: 'am' }], by, at: NOW }),
  );
  expect(await sendLinks(jobId)).toBe(queued + 1);
});

// Intent: main's rule that "outside the window the landlord gets their own template", naming their
// tenant's home, held where Ben has taken the landlord's conversation over and sends as himself.
it.each([
  [LANDLORD_PRICE_TEMPLATE, '+447700900192', '+447700900193'],
  [QUOTE_READY_TEMPLATE, '+447700900194', '+447700900195'],
])(
  'sends a landlord Ben holds, outside the window, the approved %s naming the home',
  async (purpose, tenantPhone, landlordPhone) => {
    await vettedHandyman();
    const jobId = await tenantRepair(tenantPhone, landlordPhone);
    const sid = `HX${'7'.repeat(32)}`;
    const by = systemActor('test');
    const approve = (value: Record<string, unknown>) =>
      withBusiness(t.db, seeded.first, (scope) =>
        writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value, by }),
      );
    const { providers, send } = await checkedSend(jobId);
    await send();
    await withBusiness(t.db, seeded.first, (scope) =>
      recordTenantDays(scope, { jobId, days: [{ day: '2026-10-13', slot: 'am' }], by, at: NOW }),
    );
    const [job] = await t.admin<{ customer_party_id: string }>(
      'select customer_party_id from jobs where id = $1',
      [jobId],
    );
    await takeOver(job!.customer_party_id);
    await approve({ [purpose]: { approved: true, id: sid } });
    try {
      const result = await send();
      expect(result.delivery).toBe('sent');
      const home = `${landlordPhone.slice(-2)} Test Road, Beeston, NG9 2AB`;
      expect(providers.messaging.sent).toEqual([
        expect.objectContaining({
          template: {
            id: sid,
            variables: expect.objectContaining({ '2': expect.stringContaining(home.split(',')[0]!) }),
          },
        }),
      ]);
      expect(await quoteTurns(jobId)).toEqual([
        { approver: partyActor(seeded.first.parties.operator), template_id: sid },
      ]);
    } finally {
      await approve({});
    }
  },
);

// Intent: the approved plan's "If the customer writes while Ben is working, the check step shows the
// new message before he sends", where the conversation about the job is a tenant's.
it('refuses a tenant’s repair checked before the tenant’s latest message, writing nothing', async () => {
  await vettedHandyman();
  const tenantPhone = '+447700900188';
  const jobId = await tenantRepair(tenantPhone, '+447700900189');
  const api = app();
  const checked = await previewOf(api, jobId, inputs);
  await writes(tenantPhone, 'sms', new Date(NOW.getTime() - 1_000));
  const send = (previewKey: string) =>
    api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey }));
  expect((await send(checked.previewKey)).status).toBe(409);
  expect(await startOf(api, jobId)).toMatchObject({ versionId: null, tenant: null });
  expect(await sendLinks(jobId)).toBe(0);
  const readAgain = await previewOf(api, jobId, inputs);
  expect(await (await send(readAgain.previewKey)).json()).toMatchObject({
    created: true,
    held: 'tenant_days',
  });
});

// Intent: the approved plan's "Send does it, by text or email where WhatsApp cannot", held threads too.
it('texts the approved quote-ready words as Ben’s own message to a customer who texts, in a thread he holds', async () => {
  await vettedHandyman();
  const phone = '+447700900180';
  const { partyId, jobId } = await customerAt('phone_e164', phone);
  await writes(phone, 'sms', new Date(NOW.getTime() - 3_600_000));
  await takeOver(partyId);
  const { providers, send } = await checkedSend(jobId);
  const result = await send();
  expect(result.delivery).toBe('sent');
  expect(providers.messaging.sent.map((wire) => [wire.channel, wire.body])).toEqual([
    ['sms', expect.stringContaining(result.link!)],
  ]);
  expect(await quoteTurns(jobId)).toEqual([
    { approver: partyActor(seeded.first.parties.operator), template_id: null },
  ]);
});

// Intent: as above, where WhatsApp turns the number away only as the message goes.
it('texts Ben’s held-thread quote where WhatsApp turns the number away', async () => {
  await vettedHandyman();
  const phone = '+447700900181';
  const { partyId, jobId } = await customerAt('phone_e164', phone);
  await writes(phone, 'sms', new Date(NOW.getTime() - 4 * 86_400_000));
  await writes(phone, 'whatsapp', new Date(NOW.getTime() - 3 * 86_400_000));
  await takeOver(partyId);
  const { providers, send } = await checkedSend(jobId);
  providers.messaging.failNext('whatsapp', phone, 63003);
  providers.messaging.lineTypes.set(phone, 'mobile');
  expect((await send()).delivery).toBe('sent');
  expect(providers.messaging.sent.map((wire) => wire.channel)).toEqual(['sms']);
  // The one turn is the WhatsApp template's, carried by text once WhatsApp refused the number.
  expect(await quoteTurns(jobId)).toEqual([
    { approver: partyActor(seeded.first.parties.operator), template_id: expect.any(String) },
  ]);
});

// Intent: as above, where WhatsApp reports after taking the message that the number is not on it.
it('texts Ben’s held-thread quote where WhatsApp reports later that it could not deliver it', async () => {
  await vettedHandyman();
  const phone = '+447700900183';
  const { partyId, jobId } = await customerAt('phone_e164', phone);
  await writes(phone, 'sms', new Date(NOW.getTime() - 4 * 86_400_000));
  await writes(phone, 'whatsapp', new Date(NOW.getTime() - 3 * 86_400_000));
  await takeOver(partyId);
  const { providers, send } = await checkedSend(jobId);
  expect((await send()).delivery).toBe('sent');
  const [taken] = providers.messaging.sent;
  expect(taken!.channel).toBe('whatsapp');
  expect(
    await deliveryReported(
      t.db,
      seeded.first,
      { deliveryId: taken!.id, status: 'failed', code: 63003 },
      { providers, now: () => NOW },
    ),
  ).toMatchObject({ outcome: 'fell_back' });
  expect(providers.messaging.sent.map((wire) => wire.channel)).toEqual(['whatsapp', 'sms']);
});

// Intent: the approved plan's "If it cannot be delivered, the card says why and keeps Send", and the
// approved plan for quotes to send themselves (December 2026): a send stopped only by an unread message
// is tried again once it is read, and a send a person pressed still goes past the earlier refusals.
it('names a message of the customer’s that stops a later press, and sends it once that is read', async () => {
  await vettedHandyman();
  const phone = '+447700900182';
  const { partyId, identifierId, jobId } = await customerAt('phone_e164', phone);
  const by = partyActor(seeded.first.parties.operator);
  // Her thread is the job's, as the desk leaves it once her enquiry is on a job.
  await withBusiness(t.db, seeded.first, async (scope) => {
    const { conversationId } = await ensureConversation(scope, partyId, by);
    await scope.tx
      .update(schema.conversations)
      .set({ jobId })
      .where(eq(schema.conversations.id, conversationId));
  });
  const stop = await withBusiness(t.db, seeded.first, (scope) =>
    recordOptOut(scope, { identifierId, partyId, scope: 'all', by }),
  );
  const { providers, send } = await checkedSend(jobId);
  expect(await send()).toMatchObject({ delivery: 'undeliverable' });
  await withBusiness(t.db, seeded.first, (scope) => liftOptOut(scope, { consentId: stop.consentId, by }));
  const asked = await writes(phone, 'whatsapp', NOW);
  await withBusiness(t.db, seeded.first, (scope) =>
    attributeTurnToJob(scope, { turnId: asked.turnId, jobId, by }),
  );
  expect(await send()).toMatchObject({ held: 'message_waiting', delivery: null, link: null });
  expect(providers.messaging.sent).toEqual([]);

  const { file } = openConversation(
    { personId: partyId, text: 'Hello, any news on the shelves?' },
    { newId: () => randomUUID(), now: () => NOW },
  );
  file.turns[0]!.id = asked.turnId;
  file.turns[0]!.handledBy = 'service';
  await withBusiness(t.db, seeded.first, (scope) =>
    createCaseFile(scope, { file, conversationId: asked.conversationId, partyId, jobId, by }),
  );
  const [queued] = await t.admin<{ payload: { jobId: string; quoteId: string; versionId: string } }>(
    "select payload from queue.jobs where payload->>'jobId' = $1 and dedupe_key like '%:unread:%'",
    [jobId],
  );
  expect(
    await retryApprovedQuoteLink(t.db, seeded.first, {
      ...queued!.payload,
      providers,
      publicSiteOrigin: ORIGIN,
      now: NOW,
    }),
  ).toBe('sent');
  expect(await quoteTurns(jobId)).toHaveLength(1);
});

it('says why a quote was refused, and sends it on a later press once that has gone', async () => {
  await vettedHandyman();
  const phone = '+447700900179';
  const { partyId, identifierId, jobId } = await customerAt('phone_e164', phone);
  const by = partyActor(seeded.first.parties.operator);
  const stop = await withBusiness(t.db, seeded.first, (scope) =>
    recordOptOut(scope, { identifierId, partyId, scope: 'all', by }),
  );
  const { providers, send } = await checkedSend(jobId);
  expect(await send()).toMatchObject({ delivery: 'undeliverable', refusal: 'opted_out' });
  expect(await quoteTurns(jobId)).toEqual([]);
  await withBusiness(t.db, seeded.first, (scope) => liftOptOut(scope, { consentId: stop.consentId, by }));
  // The cause is gone and the provider is down: the fresh try is queued again.
  for (const channel of ['whatsapp', 'sms'] as const) providers.messaging.failNext(channel, phone, null);
  expect(await send()).toMatchObject({ delivery: 'retrying' });
  const [queued] = await t.admin<{ payload: { jobId: string; quoteId: string; versionId: string } }>(
    "select payload from queue.jobs where payload->>'jobId' = $1 and payload->>'again' = 'true'",
    [jobId],
  );
  const back = createFakeProviders(`${jobId}:back`);
  expect(
    await retryApprovedQuoteLink(t.db, seeded.first, {
      ...queued!.payload,
      providers: back,
      publicSiteOrigin: ORIGIN,
      now: NOW,
    }),
  ).toBe('sent');
  expect(await quoteTurns(jobId)).toHaveLength(1);
});

it('holds a quote for a customer with no phone number or email address, and says so', async () => {
  await vettedHandyman();
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: await seedFixtureCustomer(t.db, seeded.first),
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
  const api = app();
  const priced = await previewOf(api, jobId, inputs);
  expect(priced).toMatchObject({ held: 'no_address', canSend: false });
  const response = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...inputs, previewKey: priced.previewKey }),
  );
  expect(response.status).toBe(409);
  expect(await sendLinks(jobId)).toBe(0);
});

it('tells a change held for Ben from a message still being read', async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const customerPartyId = seeded.first.parties.customer;
  await withBusiness(t.db, seeded.first, async (scope) => {
    const conversationId = randomUUID();
    const caseFileId = randomUUID();
    const record = (type: 'conversation.opened' | 'casefile.opened', subjectId: string, payload: object) =>
      appendEvent(scope, {
        type,
        actor: systemActor('test'),
        subjectId,
        payload: payload as never,
        idempotencyKey: `test:${type}:${subjectId}`,
        jobId,
      });
    await scope.tx
      .insert(schema.conversations)
      .values({ id: conversationId, businessId: scope.businessId, partyId: customerPartyId, jobId });
    await record('conversation.opened', conversationId, { partyId: customerPartyId });
    await scope.tx.insert(schema.caseFiles).values({
      id: caseFileId,
      businessId: scope.businessId,
      conversationId,
      partyId: customerPartyId,
      jobId,
      stage: 'scoping',
      openedAt: NOW,
      record: { held: [{ id: 'held_1', reason: `scope_changed:${randomUUID()}: possible amendment` }] },
    });
    await record('casefile.opened', caseFileId, { conversationId, partyId: customerPartyId });
  });
  expect(await previewOf(app(), jobId, inputs)).toMatchObject({ held: 'change_held', canSend: false });
});

it("costs the same by hand as in Handy's draft of the same work, time and parts", async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const drafted = await draftAgentQuote(t.db, seeded.first, handyDraft(jobId), NOW);
  const version = await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, drafted.versionId),
  );
  const api = app();
  const start = await startOf(api, jobId);
  expect(start.jobs.map((job) => [job.title, job.minutes, job.materials.length])).toEqual([
    ['Put up shelves', 120, 2],
    ['Replace a kitchen tap', 60, 0],
  ]);
  const priced = await previewOf(api, jobId, { jobs: start.jobs });
  expect(priced.totalPence).toBe(version!.totalPence);
  expect(priced.jobs.map((job) => job.amountPence)).toEqual(version!.lines.map((line) => line.linePence));
});

it('refuses a typed price below the profit floor, and keeps one above it when she takes a job off or picks a day', async () => {
  // A town of its own, so his days are offered here and nowhere another test books.
  const town = milesNorth(60);
  await vettedHandyman({ base: town });
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
    location: town,
  });
  const api = app();
  const tap = work('tap', 'Replace a kitchen tap', 'plumbing_minor', 60);
  const low = { jobs: [{ ...shelves, typedPricePence: 100 }, tap] };
  const refused = await previewOf(api, jobId, low);
  expect(refused.canSend).toBe(false);
  expect(refused.jobs[0]).toMatchObject({ typed: true, tooLow: true });
  const least = refused.jobs[0]!.leastPence!;
  expect(least).toBeGreaterThan(100);
  const forced = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...low, previewKey: refused.previewKey }),
  );
  expect(forced.status).toBe(400);
  expect(await forced.text()).toContain('A price is too low to make a profit.');
  expect(await sendLinks(jobId)).toBe(0);

  // A pound under the least is still refused; the least itself is accepted.
  const under = await previewOf(api, jobId, { jobs: [{ ...shelves, typedPricePence: least - 100 }, tap] });
  expect(under.jobs[0]!.tooLow).toBe(true);
  const typed = { jobs: [{ ...shelves, typedPricePence: least }, tap] };
  const priced = await previewOf(api, jobId, typed);
  expect(priced.canSend).toBe(true);
  expect(priced.jobs[0]!.amountPence).toBe(least);
  const sent = ManualQuoteSent.parse(
    await (
      await api.fetch(request('deskManualQuoteSend', jobId, { ...typed, previewKey: priced.previewKey }))
    ).json(),
  );
  const version = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, sent.versionId));
  expect(version!.lines[0]!.linePence).toBe(least);
  expect((await startOf(api, jobId)).jobs[0]!.typedPricePence).toBe(least);
  const link = await withBusiness(t.db, seeded.first, (scope) =>
    createQuoteLink(scope, { quoteId: version!.quoteId, by: systemActor('test') }),
  );
  const page = app(undefined, {
    quotePage: {
      payments: createFakePaymentProvider({ now: () => NOW }),
      documents: createFakeDocumentStore(),
      notices: { providers: createFakeProviders(`${jobId}:typed`), now: () => NOW },
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: ORIGIN,
      webBaseUrl: 'https://app.example.invalid',
    },
  });
  const without = await page.fetch(
    new Request(ORIGIN + QUOTE_PAGE_ROUTES.price.replace(':token', link.token), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ declined: ['tap'] }),
    }),
  );
  expect(without.status).toBe(200);
  const crossedOff = QuoteChoicePrice.parse(await without.json());
  expect(crossedOff.lines).toEqual([{ key: 'shelves', pricePence: least }]);
  const day = crossedOff.dateTiers!.find((tier) => tier.tier === 'pick_a_day')!.days[0]!.day;
  const dated = await page.fetch(
    new Request(ORIGIN + QUOTE_PAGE_ROUTES.price.replace(':token', link.token), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ declined: ['tap'], tier: 'pick_a_day', day }),
    }),
  );
  expect(dated.status).toBe(200);
  expect(QuoteChoicePrice.parse(await dated.json()).lines).toEqual([{ key: 'shelves', pricePence: least }]);
});

it("sends Ben's quote over one Handy drafted while Ben worked, once Ben has checked again", async () => {
  await vettedHandyman();
  const jobId = await newJob();
  const api = app();
  const early = await previewOf(api, jobId, inputs);
  const drafted = await draftAgentQuote(t.db, seeded.first, handyDraft(jobId), NOW);
  const stale = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...inputs, previewKey: early.previewKey }),
  );
  expect(stale.status).toBe(409);
  const checked = await previewOf(api, jobId, inputs);
  expect(checked.replaces).toMatchObject({ versionId: drafted.versionId, byHandy: true });
  const sent = ManualQuoteSent.parse(
    await (
      await api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey: checked.previewKey }))
    ).json(),
  );
  const rows = await t.admin<{ id: string; status: string }>(
    `select v.id, v.status from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
      where q.job_id = $1 order by v.version_no`,
    [jobId],
  );
  expect(rows).toEqual([
    { id: drafted.versionId, status: 'superseded' },
    { id: sent.versionId, status: 'approved' },
  ]);
});

it('prices an emergency at the published attendance rate, never a multiplier, and keeps it through an edit', async () => {
  const jobId = await newJob();
  const api = app();
  const start = await api.fetch(request('deskManualQuote', jobId));
  expect((await start.json()) as Record<string, unknown>).toMatchObject({
    emergencyRate: null,
  });
  for (const route of ['deskManualQuotePreview', 'deskManualQuoteSend'] as const) {
    const response = await api.fetch(
      request(route, jobId, {
        ...inputs,
        emergency: true,
        ...(route === 'deskManualQuoteSend' ? { previewKey: 'a'.repeat(64) } : {}),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Set the emergency attendance rate in settings first');
  }
  // The business publishes its own rate: £84 an hour, at least £120.
  await withBusiness(t.db, seeded.first, (scope) =>
    setQuotingSetting(
      scope,
      'quoting.emergency_rate',
      { version: 2, hourlyPence: 8400, minimumChargePence: 12_000 },
      systemActor('test'),
    ),
  );
  const leak: ManualQuoteRequest = { jobs: [work('leak', 'Stop a leak', 'plumbing_minor', 120)] };
  const standard = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, leak))).json(),
  );
  expect(standard.emergencyRate).toBeUndefined();
  const emergency = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, { ...leak, emergency: true }))).json(),
  );
  // Two hours at £84: £168, over the least. Nothing else moves it.
  expect(emergency.emergencyRate).toEqual({ version: 2, hourlyPence: 8400, minimumChargePence: 12_000 });
  expect(emergency.jobs[0]!.amountPence).toBe(16_800);
  expect(emergency.dates).toEqual([]);
  expect(emergency.previewKey).not.toBe(standard.previewKey);
  // Half an hour is topped up to the least an emergency is charged.
  const short = ManualQuotePreview.parse(
    await (
      await api.fetch(
        request('deskManualQuotePreview', jobId, {
          jobs: [work('leak', 'Stop a leak', 'plumbing_minor', 30)],
          emergency: true,
        }),
      )
    ).json(),
  );
  expect(short.totalPence).toBe(12_000);
  // A send must say emergency too: the preview it names was priced as one.
  expect(
    (await api.fetch(request('deskManualQuoteSend', jobId, { ...leak, previewKey: emergency.previewKey })))
      .status,
  ).toBe(409);
  const sent = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...leak, emergency: true, previewKey: emergency.previewKey }),
  );
  expect(sent.status).toBe(200);
  const version = await withBusiness(
    t.db,
    seeded.first,
    async (scope) => (await loadQuoteForJob(scope, jobId))!.current!,
  );
  expect(version.totalPence).toBe(16_800);
  expect(version.pricing).toMatchObject({
    emergencyRate: { version: 2, hourlyPence: 8400 },
    signals: { urgency: 'emergency' },
  });
  expect(version.lines[0]).toMatchObject({ priceBasis: 'scaled', aiLabourPence: 16_800 });
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: version.id,
    byPartyId: seeded.first.parties.operator,
    edit: {
      lines: [
        { lineKey: 'leak', minutes: 30 },
        { lineKey: 'extra', add: { title: 'Secure pipe', category: 'plumbing_minor', minutes: 30 } },
      ],
    },
  });
  const edited = await withBusiness(
    t.db,
    seeded.first,
    async (scope) => (await loadQuoteForJob(scope, jobId))!.current!,
  );
  expect(edited.totalPence).toBe(12_000);
  expect(edited.lines.map((line) => line.labourPence)).toEqual([4200, 4200]);
  expect(edited.lines.reduce((sum, line) => sum + line.adjustmentPence, 0)).toBe(3600);
});

it('checks operator permission at the route and writer and keeps jobs in their business', async () => {
  const jobId = await newJob();
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, { partyId: handyman, provider: 'clerk', subject: handyman, by: systemActor('test') }),
  );
  const api = app(handyman);
  for (const key of ['deskManualQuote', 'deskManualQuotePreview', 'deskManualQuoteSend'] as const)
    expect(
      (await api.fetch(request(key, jobId, key === 'deskManualQuote' ? undefined : inputs, 'handyman')))
        .status,
    ).toBe(403);
  await expect(
    previewManualQuote(t.db, seeded.first, { jobId, byPartyId: handyman, request: inputs }),
  ).rejects.toThrow('approvals.decide');
  await expect(
    startManualQuote(t.db, seeded.first, {
      jobId,
      byPartyId: handyman,
      request: inputs,
      previewKey: 'a'.repeat(64),
    }),
  ).rejects.toThrow('approvals.decide');
  for (const key of ['deskManualQuote', 'deskManualQuotePreview', 'deskManualQuoteSend'] as const)
    expect(
      (
        await api.fetch(
          request(
            key,
            jobId,
            key === 'deskManualQuote'
              ? undefined
              : key === 'deskManualQuoteSend'
                ? { ...inputs, previewKey: 'a'.repeat(64) }
                : inputs,
            'operator',
            seeded.second.businessId,
          ),
        )
      ).status,
    ).toBe(404);
});

it('refuses a part the price list does not hold, and asks for another check when prices change', async () => {
  const jobId = await newJob();
  const api = app();
  for (const material of [
    { skuCode: 'unknown', quantity: 1 },
    { name: 'Sealant', receiptDocumentId: randomUUID(), receiptUnitPence: 100, quantity: 1 },
  ])
    expect(
      (
        await api.fetch(
          request('deskManualQuotePreview', jobId, { jobs: [{ ...shelves, materials: [material] }] }),
        )
      ).status,
    ).toBe(400);
  const priced = await previewOf(api, jobId, inputs);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await writeSetting(scope, {
      key: 'pricing.materials_margin_percent',
      value: 80,
      by: systemActor('test'),
    });
  });
  expect(
    (await api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey: priced.previewKey })))
      .status,
  ).toBe(409);
});

it('uses existing job receipts, not foreign or pending ones, and asks an assigned handyman nothing', async () => {
  const jobId = await newJob();
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const receiptId = randomUUID();
  await withBusiness(t.db, seeded.first, async (scope) => {
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: handyman,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: handyman, role: 'lead' },
      jobId,
      idempotencyKey: `test:assignment:${assignmentId}`,
    });
    await scope.tx.insert(schema.documents).values({
      id: receiptId,
      businessId: scope.businessId,
      jobId,
      kind: 'receipt',
      storageKey: `receipt/${receiptId}`,
      durability: 'stored',
      retentionClass: 'job_record',
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: systemActor('test'),
      subjectId: receiptId,
      payload: { kind: 'receipt' },
      jobId,
      idempotencyKey: `test:document:${receiptId}`,
    });
  });
  const api = app();
  const withReceipt = {
    jobs: [
      {
        ...shelves,
        materials: [{ name: 'Shop tape', quantity: 2, receiptUnitPence: 450, receiptDocumentId: receiptId }],
      },
    ],
  };
  const otherJob = await newJob();
  expect((await api.fetch(request('deskManualQuotePreview', otherJob, withReceipt))).status).toBe(400);
  const preview = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, withReceipt))).json(),
  );
  const sent = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...withReceipt, previewKey: preview.previewKey }),
  );
  expect(sent.status).toBe(200);
  const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
  expect(quote?.current?.lines[0]).toMatchObject({
    timeSource: 'operator',
    aiMinutes: 120,
    materials: [{ receiptDocumentId: receiptId, unitCostPence: 450, quantity: 2 }],
  });
  const notices = await t.admin<{ count: number }>(
    "select count(*)::int as count from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1",
    [jobId],
  );
  expect(notices[0]?.count).toBe(0);
  const exceptions = await t.admin<{ count: number }>(
    "select count(*)::int as count from exceptions where business_id = $1 and job_id = $2 and kind = 'receipt_to_check'",
    [seeded.first.businessId, jobId],
  );
  expect(exceptions[0]?.count).toBe(1);
});

it('plays the V1 manual quote journey under customer picks: Ben prices it, she books it, and it is booked to Sam', async () => {
  const journey = loadV1Journeys().journeys.find((j) => j.id === 'ben-manual-quote-to-deposit');
  expect(journey).toBeDefined();
  const providers = createFakeProviders();
  const payments = createFakePaymentProvider({ now: () => NOW });
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: handyman,
      provider: 'clerk',
      subject: handyman,
      by: systemActor('test'),
    });
    // The address is on the map, so the quote is worked out for the handyman near it and offers his days.
    await scope.tx
      .update(schema.properties)
      .set(TEST_CENTRE)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: systemActor('test'),
      subjectId: seeded.first.propertyId,
      payload: {},
      idempotencyKey: `test:manual-quote-place:${seeded.first.propertyId}`,
    });
    // Sam is approved by Ben, insured and does the job's trades.
    const [property] = await scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await setContractorProfile(
      scope,
      {
        partyId: handyman,
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'general'],
        radiusMiles: 10,
        base:
          property?.latitude != null && property.longitude != null
            ? { latitude: property.latitude, longitude: property.longitude }
            : null,
        by: systemActor('test'),
      },
      new Date(NOW.getTime() + 60_000),
    );
    await vetHandyman(
      scope,
      { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    );
  });
  const api = app(handyman, {
    delivery: { providers, publicSiteOrigin: ORIGIN, now: () => NOW },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      notices: { providers, now: () => NOW },
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: ORIGIN,
      webBaseUrl: 'https://app.example.invalid',
    },
  });
  const jobId = await newJob();
  // This journey books the visit, so use the seed's complete service address.
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: seeded.first.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:manual-quote-address:${jobId}`,
      jobId,
    });
  });
  let versionId = '';
  let token = '';
  let quoted = false;
  let booked = false;
  let quoteLines: BeatObservation['quoteLines'] = [];
  const page = async () => {
    const response = await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.view.replace(':token', token)));
    expect(response.status).toBe(200);
    return QuotePageView.parse(await response.json());
  };
  const door: JourneyDoor = {
    prepare: async () => {},
    play: async (beat) => {
      const sentBefore = providers.messaging.sent.length;
      if (beat.do === 'ben_manual_quote') {
        const previewResponse = await api.fetch(
          request('deskManualQuotePreview', jobId, { jobs: beat.jobs }),
        );
        expect(previewResponse.status).toBe(200);
        const preview = ManualQuotePreview.parse(await previewResponse.json());
        const sent = await api.fetch(
          request('deskManualQuoteSend', jobId, { jobs: beat.jobs, previewKey: preview.previewKey }),
        );
        expect(sent.status).toBe(200);
        versionId = ((await sent.json()) as { versionId: string }).versionId;
        // His price goes out as Handy's: the system approves it and the worker sends its link.
        const queued = await t.admin<{
          id: string;
          payload: { jobId: string; quoteId: string; versionId: string };
        }>(
          `select id, payload from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'versionId' = $2`,
          [seeded.first.businessId, versionId],
        );
        expect(queued).toHaveLength(1);
        await retryApprovedQuoteLink(t.db, seeded.first, {
          ...queued[0]!.payload,
          providers,
          now: NOW,
          publicSiteOrigin: ORIGIN,
        });
        const links = await t.admin<{ token: string }>(
          'select token from quote_links where business_id = $1 and quote_id = (select id from quotes where business_id = $1 and job_id = $2)',
          [seeded.first.businessId, jobId],
        );
        token = links[0]!.token;
        quoted = true;
        await withBusiness(t.db, seeded.first, async (scope) => {
          if ((await postJobToFeed(scope, jobId, NOW)) === 'posted')
            await raiseIfNothingToBook(scope, jobId, NOW);
        });
      } else if (beat.do === 'open_quote') {
        const view = await page();
        quoteLines = view.quote!.lines.map((l) => ({ label: l.description, amountPence: l.pricePence }));
        expect(view.quote!.totalPence).toBeGreaterThan(0);
      } else if (beat.do === 'book') {
        const picks = QuotePicksView.parse(
          await (
            await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token)))
          ).json(),
        );
        expect(picks.instant).not.toBeNull();
        const earliest = new Date(NOW.getTime() + (beat.daysAhead ?? 0) * 86_400_000)
          .toISOString()
          .slice(0, 10);
        // A day of Pick a Day, as the page offers it: the nearest days are Priority's.
        const priceFor = async (body: unknown) =>
          QuoteChoicePrice.parse(
            await (
              await api.fetch(
                new Request(ORIGIN + QUOTE_PAGE_ROUTES.price.replace(':token', token), {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(body),
                }),
              )
            ).json(),
          );
        const day = (await priceFor({}))
          .dateTiers!.find((tier) => tier.tier === 'pick_a_day')!
          .days.find((d) => d.day >= earliest)!;
        expect(day).toBeDefined();
        const chosen = await priceFor({ tier: 'pick_a_day', day: day.day });
        const checkout = await api.fetch(
          new Request(ORIGIN + QUOTE_PAGE_ROUTES.bookInstant.replace(':token', token), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              tier: 'pick_a_day',
              day: day.day,
              slot: day.slots[0],
              paymentOption: 'deposit_then_balance',
            }),
          }),
        );
        expect([checkout.status, checkout.status === 200 ? null : await checkout.clone().text()]).toEqual([
          200,
          null,
        ]);
        const started = QuoteCheckoutStarted.parse(await checkout.json());
        const reference = started.payUrl.split('/').at(-1)!;
        payments.settlePayment(reference, NOW);
        const webhook = payments.webhookFor(reference, SECRET, NOW);
        const settled = await api.fetch(
          new Request(`${ORIGIN}/webhooks/payments/${seeded.first.businessId}`, {
            method: 'POST',
            body: webhook.rawBody,
            headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
          }),
        );
        expect(settled.status).toBe(200);
        const paid = await t.admin<{ amount: number }>(
          'select amount_pence as amount from payments where business_id = $1 and job_id = $2',
          [seeded.first.businessId, jobId],
        );
        expect(paid[0]?.amount).toBe(chosen.deposit.duePence);
        booked = true;
        // Accepted: the desk's card neither opens it for change nor sends over it.
        expect((await startOf(api, jobId)).available).toBe(false);
        expect(
          (await api.fetch(request('deskManualQuotePreview', jobId, { jobs: inputs.jobs }))).status,
        ).toBe(409);
      } else throw new Error(`unsupported manual quote beat ${beat.do}`);
      const messages = providers.messaging.sent
        .slice(sentBefore)
        .filter((m) => m.to.replace('whatsapp:', '') === seeded.first.customerPhone)
        .map((m) => m.body);
      const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
      const shown = token
        ? QuotePicksView.parse(
            await (
              await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token)))
            ).json(),
          )
        : null;
      const [lead] = await t.admin<{ party: string }>(
        `select contractor_party_id as party from assignments where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
        [seeded.first.businessId, jobId],
      );
      const [approved] = await t.admin<{ own: boolean }>(
        `select (v.pricing ? 'ownPrice') as own from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
            where q.business_id = $1 and q.job_id = $2 and v.status = 'approved' order by v.version_no desc limit 1`,
        [seeded.first.businessId, jobId],
      );
      return {
        ...(shown
          ? {
              pricePage: {
                offers: shown.instant
                  ? ('instant' as const)
                  : shown.mode === 'guide'
                    ? ('guide' as const)
                    : null,
                namedOffers: [],
                shown: '',
              },
            }
          : {}),
        heldBy: lead ? (lead.party === handyman ? 'Sam' : 'someone else') : null,
        payShareOf: lead ? (approved?.own ? ('own_price' as const) : ('handy_price' as const)) : null,
        received: messages,
        channel: messages.length ? 'sms' : null,
        template: null,
        elapsedMs: 0,
        quote: booked ? 'accepted' : quoted ? 'sent' : quote ? 'draft' : 'none',
        booked,
        forBen: false,
        notices: [],
        quoteLines,
        quoteAmounts: [],
        hasQuoteLink: messages.some((m) => m.includes('/q/')),
        recordedOnJob: false,
      };
    },
  };
  expect(await playJourney(door, { ...journey!, pending: undefined })).toEqual({
    id: journey!.id,
    pending: null,
    failures: [],
  });
  expect(
    journey!.pending,
    'ben-manual-quote-to-deposit plays green: remove its pending mark',
  ).toBeUndefined();
});

it('keeps the emergency minimum once through time edits, added lines and accepted extra work', async () => {
  const jobId = await newJob();
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await setQuotingSetting(
      scope,
      'quoting.emergency_rate',
      { version: 3, hourlyPence: 9000, minimumChargePence: 9000 },
      systemActor('test'),
    );
    const id = randomUUID();
    await scope.tx
      .insert(schema.assignments)
      .values({ id, businessId: scope.businessId, jobId, contractorPartyId: handyman, role: 'lead' });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: id,
      payload: { jobId, contractorPartyId: handyman, role: 'lead' },
      jobId,
      idempotencyKey: `test:assignment:${id}`,
    });
  });
  const quoteRequest = { jobs: [work('leak', 'Stop a leak', 'plumbing_minor', 30)], emergency: true };
  const preview = await previewManualQuote(t.db, seeded.first, {
    jobId,
    byPartyId: seeded.first.parties.operator,
    request: quoteRequest,
  });
  expect(preview.totalPence).toBe(9000);
  const sent = await startManualQuote(t.db, seeded.first, {
    jobId,
    byPartyId: seeded.first.parties.operator,
    request: quoteRequest,
    previewKey: preview.previewKey,
  });
  const approved = await approveOrEditQuote(t.db, seeded.first, {
    versionId: sent.versionId,
    byPartyId: seeded.first.parties.operator,
    edit: { lines: [{ lineKey: 'leak', minutes: 60 }] },
  });
  const load = (id: string) => withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, id));
  expect((await load(approved.versionId))!.totalPence).toBe(9000);
  const short = await approveOrEditQuote(t.db, seeded.first, {
    versionId: approved.versionId,
    byPartyId: seeded.first.parties.operator,
    edit: { lines: [{ lineKey: 'leak', minutes: 30 }] },
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    decideQuoteLines(scope, { versionId: short.versionId, declined: [], by: systemActor('test') }),
  );
  const extra = await approveOrEditQuote(t.db, seeded.first, {
    versionId: short.versionId,
    byPartyId: seeded.first.parties.operator,
    kind: 'extra_work',
    edit: {
      lines: [{ lineKey: 'extra', add: { title: 'Secure pipe', category: 'plumbing_minor', minutes: 30 } }],
    },
  });
  const offered = (await load(extra.versionId))!;
  expect(offered.totalPence).toBe(9000);
  expect(offered.lines.map((line) => [line.labourPence, line.adjustmentPence])).toEqual([
    [4500, 4500],
    [4500, -4500],
  ]);
});

it.each([false, true, 'extra'] as const)(
  'preserves emergency adjustments through selection and checkout (reissue: %s)',
  async (reissue) => {
    const jobId = await newJob();
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setQuotingSetting(
        scope,
        'quoting.emergency_rate',
        { version: 4, hourlyPence: 9000, minimumChargePence: 9000 },
        systemActor('test'),
      );
      const id = randomUUID();
      await scope.tx
        .insert(schema.assignments)
        .values({ id, businessId: scope.businessId, jobId, contractorPartyId: handyman, role: 'lead' });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: handyman, role: 'lead' },
        jobId,
        idempotencyKey: `test:assignment:${id}`,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: seeded.first.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: systemActor('test'),
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:address:${jobId}`,
        jobId,
      });
    });
    const input = {
      jobId,
      byPartyId: seeded.first.parties.operator,
      request: {
        jobs: (reissue === 'extra' ? ['leak'] : ['leak', 'pipe']).map((lineKey) =>
          work(lineKey, 'Stop a leak', 'plumbing_minor', reissue === 'extra' ? 60 : 30),
        ),
        emergency: true,
      },
    };
    const preview = await previewManualQuote(t.db, seeded.first, input);
    expect(preview.totalPence).toBe(9000);
    expect(preview.jobs.map((job) => job.amountPence)).toEqual(reissue === 'extra' ? [9000] : [4500, 4500]);
    const sent = await startManualQuote(t.db, seeded.first, { ...input, previewKey: preview.previewKey });
    const link = await withBusiness(t.db, seeded.first, (scope) =>
      createQuoteLink(scope, { quoteId: sent.quoteId, by: systemActor('test') }),
    );
    let testNow = NOW;
    const payments = createFakePaymentProvider({ now: () => testNow });
    const api = app(
      handyman,
      {
        quotePage: {
          payments,
          documents: createFakeDocumentStore(),
          notices: { providers: createFakeProviders(`${jobId}:checkout`), now: () => NOW },
          paymentWebhookSecretFor: () => SECRET,
          publicBaseUrl: ORIGIN,
          webBaseUrl: 'https://app.example.invalid',
        },
      },
      () => testNow,
    );
    const post = (route: keyof typeof QUOTE_PAGE_ROUTES, body: unknown) =>
      api.fetch(
        new Request(ORIGIN + QUOTE_PAGE_ROUTES[route].replace(':token', link.token), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    let expected = 9000;
    if (reissue) {
      await post('open', {});
      testNow = new Date(NOW.getTime() + 49 * 60 * 60 * 1000);
      const refreshed = await post('refresh', {});
      expect(refreshed.status).toBe(200);
      expect(QuotePageView.parse(await refreshed.json()).quote!.totalPence).toBe(9500);
      const version = await withBusiness(
        t.db,
        seeded.first,
        async (scope) => (await loadQuoteForJob(scope, jobId))!.current!,
      );
      expect(version.totalPence).toBe(9500);
      expect(version.lines.reduce((sum, line) => sum + line.linePence, 0)).toBe(9500);
      const full = QuoteChoicePrice.parse(await (await post('price', {})).json());
      expect(full.totalPence).toBe(9500);
      if (reissue === 'extra') expected = 9500;
      else expected += version.lines.find((line) => line.lineKey === 'leak')!.adjustmentPence;
    }
    const declined = reissue === 'extra' ? [] : ['pipe'];
    const pricedResponse = await post('price', { declined });
    expect(pricedResponse.status).toBe(200);
    const priced = QuoteChoicePrice.parse(await pricedResponse.json());
    expect(priced.totalPence).toBe(expected);
    const day = priced.dates![0]!;
    const checkout = await post('checkout', {
      declined,
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(checkout.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await checkout.json());
    expect(started.amountPence).toBe(priced.deposit.duePence);
    const reference = started.payUrl.split('/').at(-1)!;
    payments.settlePayment(reference, testNow);
    const webhook = payments.webhookFor(reference, SECRET, testNow);
    const settled = await api.fetch(
      new Request(`${ORIGIN}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: webhook.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
      }),
    );
    expect(await settled.json()).toEqual({ ok: true, outcome: 'booked' });
    const invoices = await t.admin<{ total_gross_pence: number }>(
      'select total_gross_pence from invoices where job_id = $1',
      [jobId],
    );
    expect(invoices[0]!.total_gross_pence).toBe(expected);
    if (reissue === 'extra') {
      const notices = { providers: createFakeProviders(`${jobId}:progress`), now: () => testNow };
      await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
      for (const step of ['on_my_way', 'arrived'] as const)
        await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
      const proposed = await proposeExtraWork(
        t.db,
        seeded.first,
        {
          jobId,
          byPartyId: handyman,
          line: { title: 'Secure pipe', category: 'plumbing_minor', minutes: 30 },
        },
        { ...notices, quoteLinkUrl: () => 'https://app.example.invalid/quote' },
      );
      expect(proposed.status).toBe('proposed');
      const offered = await withBusiness(t.db, seeded.first, (scope) =>
        pendingExtraWork(scope, jobId, testNow),
      );
      expect(offered!.totalPence).toBe(14000);
      expect(offered!.pricePence).toBe(4500);
      expect(offered!.version.pricing).toMatchObject({
        emergencyMinimum: { leak: 0, [offered!.version.lines[1]!.lineKey]: 0 },
      });
    }
  },
);

// "Matching customers with their area and latest contact": what Who is it for? reads.
it('lists each job with when the customer was last in touch', async () => {
  const jobId = await newJob();
  const turnId = randomUUID();
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: seeded.first.conversationId,
      direction: 'inbound',
      channel: 'sms',
      status: 'received',
      body: 'Is Friday any good?',
      // Later than the seeded conversation, whose turns carry the clock of the run.
      occurredAt: new Date('2099-10-09T09:15:00Z'),
      retentionClass: 'conversation',
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: systemActor('test'),
      subjectId: turnId,
      payload: { conversationId: seeded.first.conversationId, direction: 'inbound', channel: 'sms' },
      idempotencyKey: `test:turn:${turnId}`,
    });
  });
  const response = await app().fetch(
    new Request(ORIGIN + API_ROUTES.deskJobs.path, {
      headers: { authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId },
    }),
  );
  const listed = API_ROUTES.deskJobs.response.parse(await response.json()).jobs;
  expect(listed.find((job) => job.jobId === jobId)?.lastContactAt).toBe('2099-10-09T09:15:00.000Z');
});
