/**
 * Intent: HAO-2038, from HAO-1122's unfinished list: each working handyman's paperwork status and
 * quality score, as the team skill kept them, shown on Oversee and in the 8am brief. A score the skill
 * no longer keeps is not shown as his score now, and a handyman of the other business never appears.
 *
 * The team events are written as the skill writes them: its actor, its event types, and payloads from
 * its own `paperworkOf` and `qualityOf` over facts typed here. Every person is invented.
 */
import {
  API_ROUTES,
  BUSINESS_HEADER,
  OverseeTeam,
  OverseeWork,
  paperworkOf,
  qualityOf,
  SKILLS,
  systemActor,
  type AgentTool,
  type PaperworkFacts,
  type QualityFacts,
} from '@handy-os/contracts';
import { appendEvent, withBusiness, type BusinessContext } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { demoteAction } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { TEAM_ACTOR } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { deskBrief } from './views/brief';

/** Tuesday 2 March 2027, 09:00 in the UK: the brief has opened. */
const NOW = new Date('2027-03-02T09:00:00Z');
const TODAY = '2027-03-02';
const DAY = 24 * 60 * 60_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('team-record-test');
const LOGINS = ['ben', 'handyman'] as const;
const TEAM_TOOLS = Object.keys(SKILLS.team.tools) as AgentTool[];
const inOrder: PaperworkFacts = { insuredUntil: '2027-12-31', gasCard: null, taxProfile: true, cis: true };

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
const handyman = { ravi: '', dee: '', cal: '', amy: '', other: '' };

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-04-30T00:00:00Z') },
          ]),
        ),
      ),
    },
  });
const get = (as: (typeof LOGINS)[number], path: string) =>
  app().request(`${ORIGIN}${path}`, {
    headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: seeded.first.businessId },
  });
const team = async () => {
  const response = await get('ben', API_ROUTES.deskOverseeTeam.path);
  expect(response.status).toBe(200);
  return OverseeTeam.parse(await response.json());
};
const teamItem = async () =>
  OverseeWork.parse(await (await get('ben', API_ROUTES.deskOverseeWork.path)).json()).items.find(
    (item) => item.kind === 'team',
  );
const teamLines = async () =>
  (
    await withBusiness(t.db, seeded.first, (scope) => deskBrief(scope, NOW, seeded.first.parties.operator))
  ).lines.filter((line) => /^(Paperwork|Quality)/.test(line));

let keyed = 0;
/** The skill keeping a paperwork status for him, from the facts given. */
const keepStatus = (business: BusinessContext, partyId: string, facts: PaperworkFacts, at: Date) =>
  withBusiness(t.db, business, (scope) => {
    const reading = paperworkOf(facts, TODAY);
    return appendEvent(scope, {
      type: 'team.paperwork_status',
      actor: TEAM_ACTOR,
      subjectId: partyId,
      partyId,
      payload: { status: reading.status, items: reading.items.map(({ item, state }) => ({ item, state })) },
      idempotencyKey: `test:team-record:status:${(keyed += 1)}`,
      occurredAt: at,
    });
  });
/** The skill keeping a quality score for him, from the counts given. */
const keepScore = (business: BusinessContext, partyId: string, facts: QualityFacts, at: Date) =>
  withBusiness(t.db, business, (scope) => {
    const { score, band } = qualityOf(facts);
    return appendEvent(scope, {
      type: 'team.quality_scored',
      actor: TEAM_ACTOR,
      subjectId: partyId,
      partyId,
      payload: { score: score!, band: band!, jobs: facts.jobs },
      idempotencyKey: `test:team-record:score:${(keyed += 1)}`,
      occurredAt: at,
    });
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handyman',
      by,
    });
  });
  for (const [key, displayName] of [
    ['ravi', 'Ravi Sample'],
    ['dee', 'Dee Sample'],
    ['cal', 'Cal Sample'],
    ['amy', 'Amy Sample'],
  ] as const)
    handyman[key] = await addTestHandyman(t.db, seeded.first, {
      skills: ['plumbing'],
      now: daysAgo(60),
      displayName,
    });
  handyman.other = await addTestHandyman(t.db, seeded.second, {
    skills: ['plumbing'],
    now: daysAgo(60),
    displayName: 'Otto Sample',
  });
  reset = await snapshotTestDatabase(t);
}, 300_000);
beforeEach(() => reset());
afterAll(() => t?.close());

/**
 * Ravi's insurance has lapsed and his CIS check is missing; Dee's Gas Safe card ends this month; Cal
 * and the seeded Test Handyman are clear, Cal after an earlier missing tax profile; nobody has checked
 * Amy. Ravi scores 42 and Dee 80 this week; Test Handyman's 50 was scored again as 100; Cal's 95 is
 * nine days old. The other business's Otto is lapsed with a score of 60.
 */
async function keepTheTeam() {
  const first = seeded.first;
  await keepStatus(first, handyman.ravi, { ...inOrder, insuredUntil: '2027-02-27', cis: false }, daysAgo(2));
  await keepStatus(
    first,
    handyman.dee,
    { ...inOrder, gasCard: { registrationEndsOn: '2027-03-20', checked: true } },
    daysAgo(3),
  );
  await keepStatus(first, handyman.cal, { ...inOrder, taxProfile: false }, daysAgo(20));
  await keepStatus(first, handyman.cal, inOrder, daysAgo(5));
  await keepStatus(first, first.parties.contractor, inOrder, daysAgo(30));
  await keepScore(
    first,
    handyman.ravi,
    { jobs: 3, happy: 2, notHappy: 1, complaints: 1, failedChecks: 0 },
    daysAgo(1),
  );
  await keepScore(
    first,
    handyman.dee,
    { jobs: 5, happy: 4, notHappy: 1, complaints: 0, failedChecks: 0 },
    daysAgo(1),
  );
  await keepScore(
    first,
    first.parties.contractor,
    { jobs: 4, happy: 2, notHappy: 2, complaints: 0, failedChecks: 0 },
    daysAgo(8),
  );
  await keepScore(
    first,
    first.parties.contractor,
    { jobs: 4, happy: 4, notHappy: 0, complaints: 0, failedChecks: 0 },
    daysAgo(1),
  );
  await keepScore(
    first,
    handyman.cal,
    { jobs: 20, happy: 19, notHappy: 1, complaints: 0, failedChecks: 0 },
    daysAgo(9),
  );
  await keepStatus(seeded.second, handyman.other, { ...inOrder, insuredUntil: '2027-01-31' }, daysAgo(2));
  await keepScore(
    seeded.second,
    handyman.other,
    { jobs: 5, happy: 3, notHappy: 2, complaints: 0, failedChecks: 0 },
    daysAgo(1),
  );
}

describe("Oversee's team record", () => {
  it('is not on Work by skill, and the brief says nothing of the team, before the skill has kept anything', async () => {
    expect(await teamItem()).toBeUndefined();
    expect(await teamLines()).toEqual([]);
  });

  it('lists each working handyman of this business with the status and score last kept for him', async () => {
    await keepTheTeam();
    const view = await team();
    // Which tools the team skill has is owned by the skills test; every one starts at approve.
    expect(view.tools).toEqual(TEAM_TOOLS.map((tool) => ({ tool, level: 'approve' })));
    expect(
      view.members.map(({ name, paperwork, quality }) => ({
        name,
        status: paperwork?.status ?? null,
        notClear: paperwork?.items.filter((one) => one.state !== 'clear') ?? null,
        score: quality
          ? { score: quality.score, band: quality.band, jobs: quality.jobs, stands: quality.stands }
          : null,
      })),
    ).toEqual([
      { name: 'Amy Sample', status: null, notClear: null, score: null },
      {
        name: 'Cal Sample',
        status: 'clear',
        notClear: [],
        score: { score: 95, band: 'strong', jobs: 20, stands: false },
      },
      {
        name: 'Dee Sample',
        status: 'expiring',
        notClear: [{ item: 'gas_safe', state: 'expiring' }],
        score: { score: 80, band: 'steady', jobs: 5, stands: true },
      },
      {
        name: 'Ravi Sample',
        status: 'lapsed',
        notClear: [
          { item: 'insurance', state: 'lapsed' },
          { item: 'cis', state: 'missing' },
        ],
        score: { score: 42, band: 'watch', jobs: 3, stands: true },
      },
      {
        name: 'Test Handyman',
        status: 'clear',
        notClear: [],
        score: { score: 100, band: 'strong', jobs: 4, stands: true },
      },
    ]);
  });

  it('is for the desk: a handyman may not read it', async () => {
    expect((await get('handyman', API_ROUTES.deskOverseeTeam.path)).status).toBe(403);
  });

  it('stands on Work by skill as the team skill running, and stopped once every team tool stands at never', async () => {
    await keepTheTeam();
    expect(await teamItem()).toMatchObject({
      title: 'Team record',
      skill: 'team',
      state: 'running',
      nextHolder: 'Handy · team',
      lastUpdate: daysAgo(1).toISOString(),
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const action of TEAM_TOOLS) await demoteAction(scope, { action, segment: null, by, at: NOW });
    });
    expect(await teamItem()).toMatchObject({ skill: null, state: 'stopped', nextHolder: null });
  });
});

describe("the 8am brief's team lines", () => {
  it('names whose paperwork is not clear, worst first, and lists every score that stands, lowest first', async () => {
    await keepTheTeam();
    expect(await teamLines()).toEqual([
      'Paperwork not clear: Ravi Sample (insurance lapsed, CIS check missing) and Dee Sample (Gas Safe card expiring). 2 others are clear. 1 handyman is not checked yet.',
      'Quality scores: Ravi Sample 42 (to watch), Dee Sample 80 and Test Handyman 100. 2 handymen have no current score.',
    ]);
  });

  it('counts the clear ones when every handyman checked is clear, and has no score line while no score stands', async () => {
    await keepStatus(seeded.first, seeded.first.parties.contractor, inOrder, daysAgo(30));
    await keepStatus(seeded.first, handyman.cal, inOrder, daysAgo(5));
    await keepScore(
      seeded.first,
      handyman.cal,
      { jobs: 20, happy: 19, notHappy: 1, complaints: 0, failedChecks: 0 },
      daysAgo(9),
    );
    expect(await teamLines()).toEqual(['Paperwork clear for 2 handymen. 3 handymen are not checked yet.']);
  });
});
