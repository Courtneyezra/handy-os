// Intent (the founder, 7 Dec 2026): Ben raises the price of a quote the customer has not opened, and saves
// it without sending a second message; the link shows one consistent price; and no cheaper choice offers
// a day Priority charges extra for (HAO-579: reproduced; HAO-577: the fix).
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  ManualQuotePreview,
  QuotePageView,
  QuotePicksView,
  ManualQuoteSent,
  ManualQuoteStartView,
  QUOTE_PAGE_ROUTES,
  systemActor,
  type ManualQuoteJob,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { memoryObjectStore, setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { loadQuoteVersion, recordQuoteOpened, retryApprovedQuoteLink } from '@handy-os/quoting';
import { createCaseFile, holdItem, loadCaseFile, missingFor, saveCaseFile } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { resolveDeskException } from './actions/exceptions';
import { createApp } from './app';
import { seedFixtureHandyman, useEachTaskMinimum } from './quote-fixtures';

const NOW = new Date('2026-12-06T18:58:00Z');
const ORIGIN = 'https://api.example.invalid';
const SECRET = 'manual_quote_test_secret';
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await useEachTaskMinimum(t.db, seeded.first);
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
const newJob = () =>
  addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
/** A tree enquiry held for Ben's hand price on the job, with its card on his queue. */
async function treeHoldOn(jobId: string) {
  const { file } = openConversation(
    { personId: seeded.first.parties.customer, text: 'Tree work: please take down the sycamore at the back' },
    { newId: () => randomUUID() },
  );
  return withBusiness(t.db, seeded.first, async (scope) => {
    const created = await createCaseFile(scope, {
      file,
      conversationId: seeded.first.conversationId,
      partyId: seeded.first.parties.customer,
      jobId,
      by: systemActor('test'),
    });
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Tree work: please take down the sycamore at the back',
      reason: 'tree_work_priced_by_hand: the enquiry is marked as tree work; Ben prices it by hand',
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, created, { by: systemActor('test') });
    return {
      fileId: created.file.id,
      itemId: held.value.id,
      key: `held:tree_work_priced_by_hand:${held.value.id}`,
    };
  });
}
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
const previewOf = async (api: ReturnType<typeof app>, jobId: string, body: unknown) => {
  const response = await api.fetch(request('deskManualQuotePreview', jobId, body));
  expect(response.status).toBe(200);
  return ManualQuotePreview.parse(await response.json());
};
const startOf = async (api: ReturnType<typeof app>, jobId: string) =>
  ManualQuoteStartView.parse(await (await api.fetch(request('deskManualQuote', jobId))).json());

it('saving a raised price of an unopened quote sends nothing again, prices the link consistently and keeps cheaper days out of Priority', async () => {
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

  const show = (_label: string, _value: unknown) => undefined;
  const linkOf = async () =>
    (
      await t.admin<{ token: string }>(
        'select token from quote_links where business_id = $1 and quote_id = (select id from quotes where business_id = $1 and job_id = $2)',
        [seeded.first.businessId, jobId],
      )
    ).map((r) => r.token);
  const deliver = async (versionId: string) => {
    const queued = await t.admin<{
      id: string;
      payload: { jobId: string; quoteId: string; versionId: string };
    }>(
      `select id, payload from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'versionId' = $2`,
      [seeded.first.businessId, versionId],
    );
    show('queued sends for ' + versionId, queued.length);
    for (const q of queued)
      await retryApprovedQuoteLink(t.db, seeded.first, {
        ...q.payload,
        providers,
        now: NOW,
        publicSiteOrigin: ORIGIN,
      });
  };
  const jobs1 = [shelves, work('tap', 'Replace a kitchen tap', 'plumbing_minor', 60)];
  // 1. The first quote at Handy's prices, sent and not opened.
  const p1 = await previewOf(api, jobId, { jobs: jobs1 });
  show('preview 1 (Handy prices)', {
    total: p1.totalPence,
    deposit: p1.depositPence,
    jobs: p1.jobs.map((j) => [j.lineKey, j.amountPence]),
    dates: p1.dates,
  });
  const s1 = await api.fetch(
    request('deskManualQuoteSend', jobId, { jobs: jobs1, previewKey: p1.previewKey }),
  );
  const sent1 = ManualQuoteSent.parse(await s1.json());
  show('send 1', sent1);
  await deliver(sent1.versionId);
  const start = await startOf(api, jobId);
  show('desk card opens on', {
    quote: start.quote,
    versionId: start.versionId,
    jobs: start.jobs.map((j) => [j.lineKey, j.typedPricePence ?? null]),
  });
  // 2. Ben raises the first job's price by £20.
  const raised = start.jobs.map((j, i) =>
    i === 0 ? { ...j, typedPricePence: p1.jobs[0]!.amountPence + 2000 } : j,
  );
  const p2 = await previewOf(api, jobId, { jobs: raised });
  show('preview 2 (raised)', {
    total: p2.totalPence,
    deposit: p2.depositPence,
    canSend: p2.canSend,
    held: p2.held,
    replaces: p2.replaces,
    jobs: p2.jobs.map((j) => [j.lineKey, j.amountPence, j.handyAmountPence, j.typed]),
    dates: p2.dates,
    message: p2.message,
  });
  expect(start.unopened).toBe(true);
  const s2 = await api.fetch(
    request('deskManualQuoteSend', jobId, { jobs: raised, previewKey: p2.previewKey, save: true }),
  );
  show('send 2 status', s2.status);
  const sent2 = ManualQuoteSent.parse(await s2.json());
  expect(sent2.saved).toBe(true);
  expect(sent2.delivery).toBeNull();
  show('send 2', sent2);
  // A saved price queues no send of its own: a tree hold's close reads this to tell it from a send that failed.
  expect(
    await t.admin(`select count(*)::int as n from queue.jobs where business_id = $1 and dedupe_key like $2`, [
      seeded.first.businessId,
      `quote.send_link:${sent2.versionId}%`,
    ]),
  ).toEqual([{ n: 0 }]);
  // Pressing Save again returns the same version and leaves one record of it: a repeat cannot fail on the record.
  const again2 = await api.fetch(
    request('deskManualQuoteSend', jobId, { jobs: raised, previewKey: p2.previewKey, save: true }),
  );
  expect(again2.status).toBe(200);
  expect(ManualQuoteSent.parse(await again2.json()).versionId).toBe(sent2.versionId);
  expect(
    await t.admin(`select count(*)::int as n from events where business_id = $1 and idempotency_key = $2`, [
      seeded.first.businessId,
      `quote.version_saved_under_link:${sent2.versionId}`,
    ]),
  ).toEqual([{ n: 1 }]);
  await deliver(sent2.versionId);
  show('links on the quote', await linkOf());
  show(
    'messages to the customer',
    providers.messaging.sent.map((m) => ({
      to: m.to,
      channel: m.channel,
      body: (m as { body?: string }).body ?? m,
    })),
  );
  const token = (await linkOf())[0]!;
  const view = QuotePageView.parse(
    await (await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.view.replace(':token', token)))).json(),
  );
  show('page view', {
    total: view.quote!.totalPence,
    lines: view.quote!.lines.map((l) => [l.key, l.description, l.pricePence]),
    dateTiers: view.quote!.dateTiers?.map((t) => ({
      tier: t.tier,
      total: t.totalPence,
      days: t.days.map((d) => d.day),
    })),
    dates: view.dates?.map((d) => d.day),
  });
  const picks = QuotePicksView.parse(
    await (await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token)))).json(),
  );
  show('picks view', {
    mode: picks.mode,
    held: picks.held,
    instant: picks.instant && { ...picks.instant, days: picks.instant.days.map((d) => d.day) },
  });
  const priceFor = async (label: string, body: unknown) => {
    const r = await api.fetch(
      new Request(ORIGIN + QUOTE_PAGE_ROUTES.price.replace(':token', token), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const j = (await r.json()) as Record<string, unknown> & {
      dateTiers?: Array<{
        tier: string;
        totalPence: number;
        days: Array<{ day: string; totalPence?: number }>;
      }>;
    };
    show('price ' + label, {
      status: r.status,
      totalPence: j.totalPence,
      discountPence: j.discountPence,
      premiumPence: j.premiumPence,
      routeBandPence: j.routeBandPence,
      lines: j.lines,
      deposit: j.deposit,
      payInFull: j.payInFull,
      dateTiers: j.dateTiers?.map((t) => ({
        tier: t.tier,
        total: t.totalPence,
        days: t.days.map((d) => [d.day, d.totalPence]),
      })),
    });
  };
  await priceFor('{}', {});
  await priceFor('pick_a_day first day', {
    tier: 'pick_a_day',
    day: view.quote!.dateTiers!.find((x) => x.tier === 'pick_a_day')!.days[0]!.day,
  });
  await priceFor('priority', { tier: 'priority' });
  await priceFor('relax', { tier: 'relax' });
  await priceFor('declined tap', { declined: ['tap'] });
  await priceFor('declined tap, pick_a_day', {
    declined: ['tap'],
    tier: 'pick_a_day',
    day: view.quote!.dateTiers!.find((x) => x.tier === 'pick_a_day')!.days[0]!.day,
  });
  const kept = await api.fetch(
    new Request(ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token) + '?declined=tap'),
  );
  const keptJ = (await kept.json()) as { instant?: unknown };
  show('picks declined tap', { status: kept.status, instant: keptJ.instant });
  show('page view quote keys', Object.keys(view.quote!));
  show('page view top', {
    payInFull: (view.quote as Record<string, unknown>).payInFull,
    deposit: (view.quote as Record<string, unknown>).deposit,
    depositPence: (view.quote as Record<string, unknown>).depositPence,
    adjustments: (view.quote as Record<string, unknown>).adjustments,
    lineKeys: view.quote!.lines.map((l) => Object.keys(l)),
  });
  const versions = await t.admin(
    'select v.version_no, v.status, v.created_by, v.approved_by, v.total_pence, v.deposit_pence from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id where q.job_id=$1 order by v.version_no',
    [jobId],
  );
  show('versions', versions);
  // The three faults as the captain reported them, as checks that should pass and do not.
  const pick = view.quote!.dateTiers!.find((x) => x.tier === 'pick_a_day')!;
  const priority = view.quote!.dateTiers!.find((x) => x.tier === 'priority')!;
  const relax = view.quote!.dateTiers!.find((x) => x.tier === 'relax');
  const flexible =
    picks.instant?.flexible?.days.map((d) => (typeof d === 'string' ? d : (d as { day: string }).day)) ?? [];
  const priorityDays = priority.days.map((d) => d.day);
  const checks = {
    'customer messages after one edit': providers.messaging.sent.length,
    'quote total': view.quote!.totalPence,
    'pick a day prices': pick.days.map((d) => [d.day, (d as { totalPence?: number }).totalPence]),
    'priority days': priorityDays,
    'let us pick days inside priority reach': (relax?.days ?? [])
      .map((d) => d.day)
      .filter((d) => priorityDays.includes(d)),
    'flexible days inside priority reach': flexible.filter((d) => priorityDays.includes(d)),
  };
  show('CHECKS', checks);
  // 1. Ben's raised price is kept as one quote: the customer has one quote message, not a second with the same link.
  expect.soft(providers.messaging.sent.length, 'fault 1: the edit went out as a second message').toBe(1);
  // 2. Pick a Day's price is what its cheapest date costs, route band included: not a base no date has.
  const dayTotals = pick.days.map((d) => (d as { totalPence?: number }).totalPence!);
  expect
    .soft(pick.totalPence, 'fault 2: Pick a Day shows a price no date costs')
    .toBe(Math.min(...dayTotals));
  // 3a. Every tier's price is its jobs, its saving, Priority, fees and route charge, so the page's receipt adds up.
  const jobsPence = view.quote!.lines.reduce((sum, line) => sum + line.pricePence, 0);
  for (const tier of view.quote!.dateTiers!)
    expect
      .soft(
        jobsPence -
          tier.discountPence +
          (tier.premiumPence ?? 0) +
          (tier.fastTrackPence ?? 0) +
          (tier.routeBandPence ?? 0),
        `receipt: ${tier.tier} rows add up to its total`,
      )
      .toBe(tier.totalPence);
  // 3. A cheaper choice offers no day Priority charges extra for.
  expect
    .soft(checks['let us pick days inside priority reach'], 'fault 3: Let us pick inside the 48 hours')
    .toEqual([]);
  expect
    .soft(checks['flexible days inside priority reach'], 'fault 3: flexible days inside the 48 hours')
    .toEqual([]);
  // Once the customer opens it, the price is locked for them: a save is refused, not made under their feet.
  await withBusiness(t.db, seeded.first, async (scope) => {
    const version = (await loadQuoteVersion(scope, sent2.versionId))!;
    await recordQuoteOpened(scope, version, NOW);
  });
  expect((await startOf(api, jobId)).unopened).toBe(false);
  const again = await previewOf(api, jobId, { jobs: raised });
  const late = await api.fetch(
    request('deskManualQuoteSend', jobId, { jobs: raised, previewKey: again.previewKey, save: true }),
  );
  expect(late.status).toBe(409);
  // Last, because marking the job as tree work takes its instant days off the page.
  // The enquiry was a tree job held for Ben's hand price. Saving under the delivered link is the price going out: the real close releases the hold.
  const hold = await treeHoldOn(jobId);
  await resolveDeskException(
    t.db,
    {
      businessId: seeded.first.businessId,
      partyId: seeded.first.parties.operator,
      roles: ['operator' as const],
    },
    hold.key,
    'cleared',
    NOW,
    'Priced it',
  );
  expect(
    (await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, hold.fileId)))!.file.held.some(
      (item) => item.id === hold.itemId,
    ),
  ).toBe(false);
}, 120_000);
