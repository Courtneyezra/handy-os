// Intent (the approved desk quoting plan, "A quote for someone new"): Ben quotes a person who has never
// been in touch, or starts a new job for a past customer, by name, phone and postcode. A number already
// held opens that customer and never makes a second record; a postcode outside the service area says so
// before anything is built; and the first message goes by the approved quote message on WhatsApp, or by
// text where WhatsApp cannot deliver.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DeskStartQuoteResult,
  ManualQuotePreview,
  ManualQuoteSent,
  ManualQuoteStartView,
  systemActor,
  type DeskStartQuoteRequest,
  type ManualQuoteRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { openEnquiryJob, startDeskQuote } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin, partyForTypedPhone } from '@handy-os/identity';
import { memoryObjectStore, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { createApp } from './app';
import { seedFixtureHandyman } from './quote-fixtures';

const NOW = new Date('2026-10-09T10:00:00Z');
const ORIGIN = 'https://api.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
let sam: string;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, { partyId: sam, provider: 'clerk', subject: sam, by: systemActor('test') }),
  );
  const general = await addTestHandyman(t.db, seeded.first, { skills: ['shelving'], now: NOW });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(
      scope,
      { partyId: general, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    ),
  );
}, 120_000);
afterAll(() => t.close());

const files = memoryObjectStore({ durability: 'stored' });
function app(extras: Partial<Parameters<typeof createApp>[0]> = {}) {
  return createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date('2099-01-01'),
        },
        handyman: { provider: 'clerk', subject: sam, expiresAt: new Date('2099-01-01') },
      }),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    photos: files,
    ...extras,
  });
}
const call = (path: string, body?: unknown, who = 'operator') =>
  new Request(ORIGIN + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${who}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const start = async (request: DeskStartQuoteRequest, api = app()) => {
  const response = await api.fetch(call(API_ROUTES.deskStartQuote.path, request));
  expect(response.status).toBe(200);
  return DeskStartQuoteResult.parse(await response.json());
};
const started = async (request: DeskStartQuoteRequest, api = app()) => {
  const result = await start(request, api);
  if (result.outcome !== 'started') throw new Error(`not started: ${JSON.stringify(result)}`);
  return result.jobId;
};
const refusal = (reason: string) => ({ outcome: 'refused', reason });
const someone = (name: string, phone: string, postcode = 'NG5 1AA') =>
  ({ who: 'new', name, phone, postcode }) as const;

/** Everything starting a quote may write, counted. */
const written = async () =>
  (
    await t.admin<Record<string, number>>(
      `select (select count(*)::int from parties) as parties, (select count(*)::int from jobs) as jobs,
        (select count(*)::int from properties) as properties, (select count(*)::int from events) as events`,
    )
  )[0]!;
const holders = async (phone: string) =>
  (
    await t.admin<{ party_id: string }>('select party_id from party_identifiers where value = $1', [phone])
  ).map((row) => row.party_id);
const jobRow = async (jobId: string) =>
  (
    await t.admin<{
      customer_party_id: string;
      stage: string;
      title: string;
      name: string;
      postcode: string;
      location_source: string;
      property_id: string;
    }>(
      `select j.customer_party_id, j.stage, o.title, p.display_name as name, r.postcode, r.location_source,
        j.property_id from jobs j join objectives o on o.id = j.objective_id
        join parties p on p.id = j.customer_party_id left join properties r on r.id = j.property_id
        where j.id = $1`,
      [jobId],
    )
  )[0]!;

const shelves: ManualQuoteRequest = {
  jobs: [
    {
      lineKey: 'shelves',
      title: 'Put up shelves',
      category: 'shelving',
      minutes: 120,
      materials: [],
      steps: [],
      assumptions: [],
      notIncluded: [],
    },
  ],
};

/** Check the shelves and send them through the desk's routes, with the message carried at once. */
const quoteShelves = async (jobId: string, providers = createFakeProviders(`${jobId}:wire`)) => {
  const api = app({ delivery: { providers, publicSiteOrigin: ORIGIN, now: () => NOW } });
  const path = (key: 'deskManualQuotePreview' | 'deskManualQuoteSend') =>
    API_ROUTES[key].path.replace(':jobId', jobId);
  const checked = ManualQuotePreview.parse(
    await (await api.fetch(call(path('deskManualQuotePreview'), shelves))).json(),
  );
  const sent = ManualQuoteSent.parse(
    await (
      await api.fetch(call(path('deskManualQuoteSend'), { ...shelves, previewKey: checked.previewKey }))
    ).json(),
  );
  if (sent.held) throw new Error(`held: ${sent.held} ${JSON.stringify(sent)}`);
  return { checked, sent, providers };
};

it('opens a job for someone never in touch, placed in their district, and sends nothing', async () => {
  const jobId = await started(someone('Quinn Example', '07700 900951', 'ng51aa'));
  expect(await jobRow(jobId)).toMatchObject({
    stage: 'enquiry',
    name: 'Quinn Example',
    postcode: 'NG5 1AA',
    location_source: 'district',
  });
  expect(await holders('+447700900951')).toEqual([(await jobRow(jobId)).customer_party_id]);
  const view = ManualQuoteStartView.parse(
    await (await app().fetch(call(API_ROUTES.deskManualQuote.path.replace(':jobId', jobId)))).json(),
  );
  expect(view).toMatchObject({
    available: true,
    quote: 'none',
    customer: { name: 'Quinn Example' },
    openedFor: 'new',
  });
  expect(await t.admin('select id from turns where job_id = $1', [jobId])).toEqual([]);
});

it('opens the customer who holds a number, and never makes a second record or job for it', async () => {
  const phone = '+447700900952';
  const jobId = await started(someone('Priya Example', phone));
  const before = await written();
  // The same number written another way, under another name.
  expect(await start(someone('P Example', '07700 900 952'))).toEqual({
    outcome: 'open_jobs',
    name: 'Priya Example',
    jobs: [{ jobId, title: 'New enquiry', stage: 'enquiry' }],
  });
  expect(await written()).toEqual(before);
  expect(await holders(phone)).toHaveLength(1);
});

it('makes one record and one job of two presses at once', async () => {
  const phone = '+447700900953';
  const results = await Promise.all([
    start(someone('Noor Example', phone)),
    start(someone('Noor Example', phone)),
  ]);
  expect(results.map((result) => result.outcome).sort()).toEqual(['open_jobs', 'started']);
  const [partyId] = await holders(phone);
  expect(await t.admin('select id from jobs where customer_party_id = $1', [partyId])).toHaveLength(1);
});

it('says a postcode is outside the area before anything is made', async () => {
  const before = await written();
  expect(await start(someone('Far Example', '07700 900954', 'LS1 4AP'))).toEqual({
    outcome: 'outside_area',
    district: 'LS1',
  });
  expect(await written()).toEqual(before);
});

it('refuses a number or postcode that does not read as one, a teammate’s number, and one staging does not list', async () => {
  const before = await written();
  expect(await start(someone('A Example', 'ring me'))).toEqual(refusal('phone_invalid'));
  expect(await start(someone('A Example', '07700 900955', 'NG5'))).toEqual(refusal('postcode_invalid'));
  expect(await start(someone('Sam Sample', seeded.first.contractorPhone))).toEqual(refusal('not_a_customer'));
  const staging = app({ stagingAllowlist: { phones: ['+447700900956'], emails: [] } });
  expect(await start(someone('A Example', '07700 900955'), staging)).toEqual(
    refusal('not_allowed_in_staging'),
  );
  expect(await written()).toEqual(before);
  await started(someone('Listed Example', '07700 900956'), staging);
});

/** The job is finished: what makes its customer a past one. */
const finish = (jobId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'done' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: 'enquiry', to: 'done' },
      idempotencyKey: `test:done:${jobId}`,
      jobId,
    });
  });

it('starts a new job for a past customer at the home on record, picked or typed again', async () => {
  const first = await started(someone('Martin Example', '07700 900957'));
  const { customer_party_id: partyId, property_id: home } = await jobRow(first);
  await finish(first);
  const second = await started({ who: 'past', partyId });
  expect(second).not.toBe(first);
  expect(await jobRow(second)).toMatchObject({ customer_party_id: partyId, property_id: home });
  await finish(second);
  // Typed in as new, with another postcode: the same person, and a job there.
  const third = await started(someone('Martin Example', '07700 900957', 'NG7 4DU'));
  expect(await jobRow(third)).toMatchObject({ customer_party_id: partyId, postcode: 'NG7 4DU' });
  const view = await app().fetch(call(API_ROUTES.deskManualQuote.path.replace(':jobId', third)));
  expect(ManualQuoteStartView.parse(await view.json()).openedFor).toBe('past');
  expect(await holders('+447700900957')).toEqual([partyId]);
});

it('asks for a postcode where a past customer has none on record', async () => {
  const partyId = await withBusiness(t.db, seeded.first, async (scope) => {
    const by = systemActor('test');
    const made = await partyForTypedPhone(scope, {
      phone: '+447700900971',
      name: 'Ash Example',
      createdFrom: 'staff',
      by,
    });
    return made.partyId;
  });
  const { jobId } = await withBusiness(t.db, seeded.first, (scope) =>
    openEnquiryJob(scope, { customerPartyId: partyId, by: systemActor('test') }),
  );
  await finish(jobId);
  const before = await written();
  expect(await start({ who: 'past', partyId })).toEqual(refusal('postcode_needed'));
  expect(await written()).toEqual(before);
});

it('refuses to start a job for another business’s customer', async () => {
  expect(await start({ who: 'past', partyId: seeded.second.parties.customer })).toEqual(
    refusal('not_a_customer'),
  );
});

it('keeps starting a quote to those who decide approvals, at the route and the writer', async () => {
  const before = await written();
  const response = await app().fetch(
    call(API_ROUTES.deskStartQuote.path, someone('A Example', '07700 900958'), 'handyman'),
  );
  expect(response.status).toBe(403);
  await expect(
    withBusiness(t.db, seeded.first, (scope) =>
      startDeskQuote(scope, { request: someone('A Example', '07700 900958'), byPartyId: sam }),
    ),
  ).rejects.toThrow('approvals.decide');
  expect(await written()).toEqual(before);
});

it('sends someone who has never written the approved quote message on WhatsApp, naming the work', async () => {
  const jobId = await started(someone('Wren Example', '07700 900959', 'NG1 1AA'));
  const { checked, sent, providers } = await quoteShelves(jobId);
  expect(checked.message).toContain('Your quote for the put up shelves is ready.');
  expect(sent.delivery).toBe('sent');
  expect(providers.messaging.sent.map((wire) => [wire.channel, wire.to])).toEqual([
    ['whatsapp', expect.stringContaining('+447700900959')],
  ]);
  expect(
    await t.admin<{ template_id: string | null }>(
      "select template_id from turns where job_id = $1 and direction = 'outbound' and status = 'sent'",
      [jobId],
    ),
  ).toEqual([{ template_id: expect.any(String) }]);
  expect((await jobRow(jobId)).title).toBe('Put up shelves');
});

it('texts someone new the quote where WhatsApp turns the number away', async () => {
  const phone = '+447700900960';
  const jobId = await started(someone('Tess Example', phone, 'NG1 1AA'));
  const providers = createFakeProviders(`${jobId}:wire`);
  providers.messaging.failNext('whatsapp', phone, 63003);
  providers.messaging.lineTypes.set(phone, 'mobile');
  const { sent } = await quoteShelves(jobId, providers);
  expect(sent.delivery).toBe('sent');
  expect(providers.messaging.sent.map((wire) => [wire.channel, wire.body])).toEqual([
    ['sms', expect.stringContaining(sent.link!)],
  ]);
});
