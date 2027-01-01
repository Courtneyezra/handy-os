/**
 * Intent: HAO-1113's team skill (piece 6), with the journeys the captain ticked on HAO-1128: a
 * handyman's paperwork kept as a status, and feedback and a quality score for each handyman. The cases
 * that would do harm are the ones tested hardest: free text outside a handyman's open WhatsApp window
 * (never sent), a second ask inside two weeks (never sent), a score from fewer than three jobs (none),
 * a score counting a verdict the handyman reported himself, and a founder who set a tool to never.
 * HAO-2037 (the follow-up filed from HAO-1122): a handyman who never writes in is reached by the ask's
 * and the feedback's approved template once his window has shut, and while no template is approved
 * nothing is tried, so the day's ask can still go when he writes in.
 * Every date, count, score and line is typed here, not read from the code.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { demoteAction, readClockActions } from '@handy-os/desk';
import { runTeam } from './team';
import { teamFixtures } from './team-fixtures';

const DAY = 24 * 60 * 60_000;
const BY = systemActor('test');
/** Content ids Twilio gives an approved template: `HX` and 32 hex digits. */
const ASK_SID = 'HX0123456789abcdef0123456789abcdef';
const FEEDBACK_SID = 'HXfedcba9876543210fedcba9876543210';
const NOW = new Date('2027-03-01T10:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * DAY);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;

beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // Every test here keeps the fixtures' clock at NOW.
  fixtures = teamFixtures(t, business, () => NOW);
});
afterEach(() => t.close());

const run = (now: Date) =>
  runTeam(t.db, business, { gate: { providers } }, { now }).then(
    ({ statusKept, asked, scored, feedbackGiven, failed }) => ({
      statusKept,
      asked,
      scored,
      feedbackGiven,
      failed,
    }),
  );
const nothing = { statusKept: 0, asked: 0, scored: 0, feedbackGiven: 0, failed: 0 };
const wires = () => providers.messaging.sent.map((message) => message.body);

let fixtures: ReturnType<typeof teamFixtures>;
const handymanWrites = (at: Date) => fixtures.handymanWrites(at);
const insuredUntil = (endsOn: string) => fixtures.insuredUntil(endsOn);
const completed = (...args: Parameters<typeof fixtures.completed>) => fixtures.completed(...args);
const complaintPassed = (daysAgo: number) => fixtures.complaintPassed(daysAgo);
const approve = (templates: Record<string, string>) =>
  withBusiness(t.db, business, (scope) =>
    writeSetting(scope, {
      key: 'comms.approved_templates',
      value: Object.fromEntries(
        Object.entries(templates).map(([name, id]) => [name, { id, approved: true }]),
      ),
      by: BY,
    }),
  );
const refusals = async () =>
  (
    await t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where business_id = $1 and type = 'send.refused'`,
      [business.businessId],
    )
  ).map((row) => row.payload);
const teamEvents = async (type: string) =>
  (
    await t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where business_id = $1 and type = $2 and actor = 'system:team' order by seq`,
      [business.businessId, type],
    )
  ).map((row) => row.payload);

describe('the paperwork status', () => {
  it('is kept once for a handyman whose papers are all in order, and asks him nothing', async () => {
    await handymanWrites(NOW);
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1 });
    expect(await teamEvents('team.paperwork_status')).toEqual([
      {
        status: 'clear',
        items: [
          { item: 'insurance', state: 'clear' },
          { item: 'tax_profile', state: 'clear' },
          { item: 'cis', state: 'clear' },
        ],
      },
    ]);
    expect(await run(day(1))).toEqual(nothing);
    expect(wires()).toEqual([]);
  });

  it('asks once for insurance that ends in 20 days, inside his window, and again only after 14 days', async () => {
    await insuredUntil('2027-03-21');
    await handymanWrites(NOW);
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1, asked: 1 });
    expect((await teamEvents('team.paperwork_status')).map((p) => p.status)).toEqual(['expiring']);
    expect(wires()).toEqual([
      "Hi Test, it's Handy Services. We need an up-to-date copy of your insurance certificate for your file. Please reply here with a photo and Ben will check what you send.",
    ]);
    expect(providers.messaging.sent[0]).not.toHaveProperty('template');
    // The same day and 13 days on: no second ask. On day 14 his window is shut, so none goes.
    expect(await run(NOW)).toEqual(nothing);
    await handymanWrites(day(13));
    expect(await run(day(13))).toEqual(nothing);
    await handymanWrites(day(14));
    expect(await run(day(14))).toEqual({ ...nothing, asked: 1 });
    expect(wires()).toHaveLength(2);
  });

  it('keeps the status but tries nothing while his window is shut and no template is approved', async () => {
    await insuredUntil('2027-02-28');
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1 });
    expect((await teamEvents('team.paperwork_status')).map((p) => p.status)).toEqual(['lapsed']);
    expect(wires()).toEqual([]);
    expect(await teamEvents('team.paperwork_asked')).toEqual([]);
    expect(await refusals()).toEqual([]);
    // Nothing was refused under the day's key, so when he writes in later that day he is asked.
    const later = new Date(NOW.getTime() + 2 * 60 * 60_000);
    await handymanWrites(later);
    expect(await run(later)).toEqual({ ...nothing, asked: 1 });
  });

  it('asks with the approved template while his window is shut', async () => {
    await approve({ team_paperwork_ask_v1: ASK_SID });
    await insuredUntil('2027-02-28');
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1, asked: 1 });
    expect(providers.messaging.sent).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: { id: ASK_SID, variables: { '1': 'Test', '2': 'insurance certificate' } },
      }),
    ]);
    expect(await teamEvents('team.paperwork_asked')).toEqual([{ items: ['insurance'] }]);
    // The record keeps the words the template carries.
    const [turn] = await t.admin<{ body: string }>(
      `select t.body from turns t join conversations c on c.business_id = t.business_id and c.id = t.conversation_id
        where t.business_id = $1 and t.direction = 'outbound' and c.party_id = $2`,
      [business.businessId, business.parties.contractor],
    );
    expect(turn?.body).toBe(
      "Hi Test, it's Handy Services. We need an up-to-date copy of your insurance certificate for your file. Please reply here with a photo and Ben will check what you send.",
    );
  });

  it('stands down when the founder sets the tools to never', async () => {
    await insuredUntil('2027-02-28');
    await handymanWrites(NOW);
    await withBusiness(t.db, business, async (scope) => {
      for (const action of ['keep_paperwork_status', 'ask_for_paperwork'] as const)
        await demoteAction(scope, { action, segment: null, by: BY, at: NOW });
    });
    expect(await run(NOW)).toEqual(nothing);
    expect(wires()).toEqual([]);
  });
});

describe('the quality score and feedback', () => {
  it('gives no score for two jobs', async () => {
    await completed(10, { verdict: 'happy', byCustomer: true });
    await completed(20, { verdict: 'happy', byCustomer: true });
    await handymanWrites(NOW);
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1 });
    expect(await teamEvents('team.quality_scored')).toEqual([]);
  });

  it('scores 3 jobs, one not happy and a complaint, as 42 and tells him the counts once', async () => {
    await completed(10, { verdict: 'happy', byCustomer: true });
    await completed(20, { verdict: 'happy', byCustomer: true });
    await completed(30, { verdict: 'not_happy', byCustomer: true });
    await complaintPassed(5);
    await handymanWrites(NOW);
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1, scored: 1, feedbackGiven: 1 });
    expect(await teamEvents('team.quality_scored')).toEqual([{ score: 42, band: 'watch', jobs: 3 }]);
    expect(wires()).toEqual([
      "Hi Test, it's Handy Services with your feedback from the last 90 days. You completed 3 jobs: 2 customers signed off happy, 1 not happy, and 1 complaint came in. Reply here if you want to talk any of it through.",
    ]);
    // Nothing new has come in, so a week later he is re-scored and told nothing.
    await handymanWrites(day(8));
    expect(await run(day(8))).toEqual({ ...nothing, scored: 1 });
    expect(wires()).toHaveLength(1);
  });

  it('counts a sign-off only when the customer gave it: the handyman’s own verdict is not feedback', async () => {
    await completed(10, { verdict: 'happy', byCustomer: false });
    await completed(20, { verdict: 'happy', byCustomer: true });
    await completed(30, { verdict: 'happy', byCustomer: true });
    await handymanWrites(NOW);
    await run(NOW);
    expect(wires()[0] ?? '').toContain('You completed 3 jobs: 2 customers signed off happy.');
  });

  it('puts a failed completion check a quarter against a job, and ignores jobs older than 90 days', async () => {
    await completed(10, { verdict: 'happy', byCustomer: true }, 'failed');
    await completed(20, { verdict: 'happy', byCustomer: true });
    await completed(30, { verdict: 'happy', byCustomer: true });
    await completed(120, { verdict: 'not_happy', byCustomer: true });
    await handymanWrites(NOW);
    await run(NOW);
    // 1 - 0.25 / 3 = 0.9167: 92, strong.
    expect(await teamEvents('team.quality_scored')).toEqual([{ score: 92, band: 'strong', jobs: 3 }]);
  });

  it('gives the feedback with its approved template while his window is shut', async () => {
    await approve({ team_feedback_v1: FEEDBACK_SID });
    await completed(10, { verdict: 'happy', byCustomer: true });
    await completed(20, { verdict: 'not_happy', byCustomer: true });
    await completed(30, { verdict: 'happy', byCustomer: false });
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1, scored: 1, feedbackGiven: 1 });
    expect(providers.messaging.sent).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: {
          id: FEEDBACK_SID,
          variables: { '1': 'Test', '2': '3', '3': '1 customer signed off happy, 1 not happy' },
        },
      }),
    ]);
  });

  it('sends no feedback while his window is shut and no template is approved, and stands down at never', async () => {
    await completed(10, { verdict: 'happy', byCustomer: true });
    await completed(20, { verdict: 'happy', byCustomer: true });
    await completed(30, { verdict: 'happy', byCustomer: true });
    expect(await run(NOW)).toEqual({ ...nothing, statusKept: 1, scored: 1 });
    expect(wires()).toEqual([]);
    await handymanWrites(day(1));
    await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'give_feedback', segment: null, by: BY, at: day(1) }),
    );
    expect(await run(day(1))).toEqual(nothing);
    expect(wires()).toEqual([]);
  });
});

describe('the decision record', () => {
  it('names the team skill and a reason for each action it took', async () => {
    await insuredUntil('2027-03-21');
    await completed(10, { verdict: 'happy', byCustomer: true });
    await completed(20, { verdict: 'happy', byCustomer: true });
    await completed(30, { verdict: 'happy', byCustomer: true });
    await handymanWrites(NOW);
    await run(NOW);
    const actions = await withBusiness(t.db, business, (scope) =>
      readClockActions(scope, { from: day(-1), to: day(1) }),
    );
    expect(
      actions.filter((a) => a.skill === 'team').map(({ type, skill, reason }) => ({ type, skill, reason })),
    ).toEqual([
      { type: 'team.paperwork_status', skill: 'team', reason: 'paperwork_checked' },
      { type: 'team.paperwork_asked', skill: 'team', reason: 'paperwork_asked' },
      { type: 'team.quality_scored', skill: 'team', reason: 'quality_scored' },
      { type: 'team.feedback_given', skill: 'team', reason: 'feedback_given' },
    ]);
  });
});
