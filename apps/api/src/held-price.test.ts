/**
 * A price held from before, on the desk's routes ("Ben checks Handy's price first, then the link goes
 * out"; the founder's rulings 159 and 251). Nothing new is held, and the unsent-quote sweep passes
 * one still waiting; until it does, his queue shows what waits and why, he changes it and sends the
 * one he saw, and the job list badges it. A stand-in login provider, an embedded Postgres, no
 * model call. Invented people only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DeskJobsView,
  exceptionKey,
  ExceptionsView,
  systemActor,
  type ApiRouteKey,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { feedPicksOf, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { draftAgentQuote, loadQuoteVersion } from '@handy-os/quoting';
import { holdAsBefore } from '@handy-os/quoting/testing';
import { createApp } from './app';
import type { Auth } from './auth';

const NOW = new Date('2026-11-04T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const PEOPLE = { operator: 'user_heldoperator', handyman: 'user_heldhandyman' } as const;

let t: TestDatabase;
let business: SeededBusiness;
let auth: Auth;
let reset: () => Promise<void>;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, async (scope) => {
    for (const [partyId, subject] of [
      [business.parties.operator, PEOPLE.operator],
      [business.parties.contractor, PEOPLE.handyman],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
  });
  // A carpenter near the held job, so its price has someone to go to once Ben sends it.
  const carpenter = await addTestHandyman(t.db, business, { skills: ['carpentry'], days: [], now: NOW });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(
      scope,
      { partyId: carpenter, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    ),
  );
  const identity = (subject: string) => ({
    provider: 'clerk' as const,
    subject,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: identity(PEOPLE.operator),
      handyman: identity(PEOPLE.handyman),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
  reset = await snapshotTestDatabase(t);
}, 180_000);
beforeEach(() => reset());
afterAll(() => t.close());

const call = (
  key: ApiRouteKey,
  params: Record<string, string> = {},
  body?: unknown,
  as: keyof typeof PEOPLE = 'operator',
) => {
  let path: string = API_ROUTES[key].path;
  for (const [name, value] of Object.entries(params))
    path = path.replace(`:${name}`, encodeURIComponent(value));
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: business.businessId,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};

/**
 * A job nobody holds whose price waits for Ben, as it needs a survey: by default two lines of 220 minutes. `option`
 * offers a replacement door instead of one of them.
 */
async function heldPrice({
  minutes = [220, 220],
  option,
}: { minutes?: number[]; option?: { insteadOf: string; minutes: number } } = {}) {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    postcode: 'NG7 2RD',
    skills: ['carpentry'],
  });
  const { versionId } = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: null,
    lines: [
      ...minutes.map((lineMinutes, i) => ({
        lineKey: `line-${i + 1}`,
        description: `Rehang internal door ${i + 1}`,
        category: 'carpentry' as const,
        minutes: lineMinutes,
        materials: [],
        confidence: 0.9,
        assumptions: ['The frame is sound'],
      })),
      ...(option
        ? [
            {
              lineKey: `line-${minutes.length + 1}`,
              insteadOf: option.insteadOf,
              description: `Replace internal door ${option.insteadOf.slice('line-'.length)}`,
              category: 'carpentry' as const,
              minutes: option.minutes,
              materials: [],
              confidence: 0.9,
              assumptions: ['The frame is sound'],
            },
          ]
        : []),
    ],
    openQuestions: [],
    explanation: 'We will rehang both doors.',
    flexDays: {},
    attemptKey: `test:${jobId}:${randomUUID()}`,
    scopeConfident: true,
    scopeNote: 'Two doors to rehang.',
    // A survey is what holds a price: its size alone does not.
    surveyNeeded: true,
    awaitingAnswers: true,
  });
  await holdAsBefore(t.db, business, versionId, NOW);
  return { jobId, versionId, key: exceptionKey.quoteReview(jobId) };
}

const queued = async (jobId: string) =>
  (
    await t.admin<{ type: string }>(
      `select type from queue.jobs where business_id = $1 and payload->>'jobId' = $2`,
      [business.businessId, jobId],
    )
  ).map((row) => row.type);

/** What the job's Feed post offers a handyman of the business; null while it shows no price or picks. */
const picksOf = (jobId: string) =>
  withBusiness(t.db, business, (scope) =>
    feedPicksOf(scope, { jobId }, { partyId: business.parties.contractor, plays: true }, NOW),
  );

const cardOf = async (key: string) => {
  const view = ExceptionsView.parse(await (await call('deskExceptions')).json());
  return view.items.find((item) => item.id === key);
};

const versionOf = async (versionId: string) =>
  (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId)))!;

it('shows what waits and why, and badges the job as complex', async () => {
  const { jobId, versionId, key } = await heldPrice();
  const version = await versionOf(versionId);
  const card = await cardOf(key);
  expect(card).toMatchObject({
    kind: 'held',
    reason: 'quote_review',
    review: {
      versionId,
      reasons: ['survey_needed'],
      lines: [
        { lineKey: 'line-1', description: 'Rehang internal door 1', minutes: 220 },
        { lineKey: 'line-2', description: 'Rehang internal door 2', minutes: 220 },
      ],
    },
  });
  // Nobody holds this job, so the figure is Handy's instant price: the lines, and no fee on a sure scope.
  expect(card).toMatchObject({ review: { totalPence: version.totalPence } });
  expect(card).not.toHaveProperty('review.dearestTotalPence');
  const { jobs } = DeskJobsView.parse(await (await call('deskJobs')).json());
  expect(jobs.find((job) => job.jobId === jobId)?.keepAnEye).toEqual(['complex']);
});

// Either-or quote lines: his pass sends both options, so the card names the one the total leaves out.
it('lists an either-or option after the lines, and takes his change to its time', async () => {
  const { versionId, key } = await heldPrice({ option: { insteadOf: 'line-2', minutes: 300 } });
  expect(await cardOf(key)).toMatchObject({
    review: {
      lines: [
        { lineKey: 'line-1', description: 'Rehang internal door 1', minutes: 220 },
        { lineKey: 'line-2', description: 'Rehang internal door 2', minutes: 220 },
        { lineKey: 'line-3', description: 'Or: Replace internal door 2', minutes: 300 },
      ],
    },
  });
  const changed = await call(
    'deskHeldPriceChange',
    { exceptionId: key },
    { versionId, lines: [{ lineKey: 'line-3', minutes: 240 }] },
  );
  expect(changed.status).toBe(200);
  expect(await cardOf(key)).toMatchObject({
    review: {
      lines: [{ lineKey: 'line-1' }, { lineKey: 'line-2' }, { lineKey: 'line-3', minutes: 240 }],
    },
  });
});

// Either-or quote lines meet "Ben checks Handy's price first": a price can wait for its option alone.
it('gives what keeping the dearer option costs beside a price that waits for that option', async () => {
  const { key } = await heldPrice({ minutes: [90], option: { insteadOf: 'line-1', minutes: 440 } });
  // Carpentry is £72 an hour on the price card: £108 for the counted 90 minutes. The 440 come to £528,
  // less 5% off labour for four hours or more (£26 in whole pounds).
  expect(await cardOf(key)).toMatchObject({
    review: { reasons: ['survey_needed'], totalPence: 10_800, dearestTotalPence: 50_200 },
  });
});

it('opens nothing to handymen while the price waits', async () => {
  const { jobId } = await heldPrice();
  expect(await picksOf(jobId)).toBeNull();
  expect(await queued(jobId)).not.toContain('quote.send_link');
});

it('sends the price Ben saw on his approval, and opens the job to handymen', async () => {
  const { jobId, versionId, key } = await heldPrice();
  const response = await call(
    'resolveException',
    { exceptionId: key },
    { resolution: 'approved', versionId },
  );
  expect([response.status, await response.json()]).toEqual([200, { id: key, outcome: 'resolved' }]);
  expect((await versionOf(versionId)).status).toBe('approved');
  expect(await queued(jobId)).toContain('quote.send_link');
  expect(await picksOf(jobId)).not.toBeNull();
  expect(await cardOf(key)).toBeUndefined();
});

it('writes his change as a new held price, and refuses an approval of the one it replaced', async () => {
  const { jobId, versionId, key } = await heldPrice();
  const changed = await call(
    'deskHeldPriceChange',
    { exceptionId: key },
    { versionId, lines: [{ lineKey: 'line-2', minutes: 100 }] },
  );
  expect(changed.status).toBe(200);
  const next = (await changed.json()) as { versionId: string; totalPence: number };
  expect(next.versionId).not.toBe(versionId);
  expect(next.totalPence).toBeLessThan((await versionOf(versionId)).totalPence);
  expect(await cardOf(key)).toMatchObject({ review: { versionId: next.versionId } });
  expect(await queued(jobId)).not.toContain('quote.send_link');

  const stale = await call('resolveException', { exceptionId: key }, { resolution: 'approved', versionId });
  expect(stale.status).toBe(409);
  const staleChange = await call(
    'deskHeldPriceChange',
    { exceptionId: key },
    { versionId, lines: [{ lineKey: 'line-1', minutes: 100 }] },
  );
  expect(staleChange.status).toBe(409);
  expect(await queued(jobId)).not.toContain('quote.send_link');

  const sent = await call(
    'resolveException',
    { exceptionId: key },
    { resolution: 'approved', versionId: next.versionId },
  );
  expect(sent.status).toBe(200);
  expect(await queued(jobId)).toContain('quote.send_link');
});

// "Remove Close, so Ben either sends or changes the price" (the founder's answer, 30 Nov 2026).
it('sends nothing without the version he saw or for a handyman, and lets nobody close the card', async () => {
  const { jobId, versionId, key } = await heldPrice();
  expect((await call('resolveException', { exceptionId: key }, { resolution: 'approved' })).status).toBe(400);
  for (const response of [
    await call('resolveException', { exceptionId: key }, { resolution: 'approved', versionId }, 'handyman'),
    await call(
      'deskHeldPriceChange',
      { exceptionId: key },
      { versionId, lines: [{ lineKey: 'line-1', minutes: 100 }] },
      'handyman',
    ),
  ])
    expect(response.status).toBe(403);
  for (const resolution of ['cleared', 'declined'] as const) {
    const closed = await call(
      'resolveException',
      { exceptionId: key },
      { resolution, note: 'Ringing them first.' },
    );
    expect(closed.status, resolution).toBe(400);
  }
  expect(await cardOf(key)).toMatchObject({ review: { versionId } });
  expect((await versionOf(versionId)).status).toBe('draft');
  expect(await queued(jobId)).not.toContain('quote.send_link');
});
