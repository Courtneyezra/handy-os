import { randomUUID } from 'node:crypto';
import { openConversation } from './testing';
import { createCaseFile, openEnquiryJob } from './database-store';
/**
 * The autonomy ladder as a query over the decision log (WP9 done-when: "ladder promotion is a query
 * over the decision log with a test"; PRD.md requirement 27 and section 10; EVALS.md sections 5 and
 * 8). Decisions and verdicts are written through the decision log; the ladder reads them back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autonomySettingKey, LAUNCH_AUTONOMY, partyActor, type DecisionVerdict } from '@handy-os/contracts';
import { withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { readDecisionLog, recordAgentDecision, reviewAgentDecision } from './decision-log';
import {
  autonomyLevel,
  demoteAction,
  demoteOnRegression,
  promoteAction,
  readLadder,
  readLadderDecisions,
} from './ladder';
import { readReviewByAction, readReviewSample, readReviewThread, recordReview } from './review-capture';

let t: TestDatabase;
let seeded: SeededBusinesses;
// An action the launch ladder does not name starts at approve, which promotion per segment needs.
const ACTION = 'propose_close';
let start: number;
const minute = 60_000;
let n = 0;

// Stand-ins for actions a runtime caller reads at approve first: today none exists but catalogue
// auto-send, which is promoted per item, so pooled promotion is exercised on named stand-ins.
const POOL_STAND_INS = [
  'pool_action',
  'pool_action_more',
  'pool_action_legacy',
  'pool_action_blocked',
  'segment_only',
];

beforeAll(async () => {
  for (const action of POOL_STAND_INS) (LAUNCH_AUTONOMY as Record<string, string>)[action] = 'approve';
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const [decision] = await t.admin<{ at: string }>(
    `select occurred_at::text as at from events where business_id = $1 and type = 'agent.decided'`,
    [seeded.first.businessId],
  );
  start = Date.parse(decision!.at);
});
afterAll(async () => {
  for (const action of POOL_STAND_INS) delete (LAUNCH_AUTONOMY as Record<string, string>)[action];
  await t.close();
});

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const ben = () => partyActor(seeded.first.parties.operator);
const founder = () => partyActor(seeded.first.parties.owner);

/** Decisions on the seeded case, each reviewed half an hour after it was made. */
async function decide(
  scope: BusinessScope,
  o: {
    count: number;
    action?: string;
    segment: string | null;
    verdicts: (i: number) => DecisionVerdict;
    distinct?: boolean;
  },
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < o.count; i++) {
    n += 1;
    const at = new Date(start + n * 2 * minute);
    let caseFileId = seeded.first.caseFileId;
    if (o.distinct) {
      const { file } = openConversation(
        { personId: seeded.first.parties.tenant, text: 'A leaking tap.' },
        { newId: () => randomUUID() },
      );
      const { jobId } = await openEnquiryJob(scope, {
        customerPartyId: seeded.first.parties.tenant,
        by: ben(),
      });
      const stored = await createCaseFile(scope, {
        file,
        jobId,
        conversationId: seeded.first.conversationId,
        partyId: seeded.first.parties.tenant,
        by: ben(),
      });
      caseFileId = stored.file.id;
    }
    const decided = await recordAgentDecision(scope, {
      caseFileId,
      agent: 'lead',
      action: o.action ?? ACTION,
      arguments: o.segment === null ? {} : { category: o.segment },
      rationale: 'The job is outside what the business does.',
      autonomy: 'approve',
      at,
      idempotencyKey: `ladder-test:${n}`,
    });
    ids.push(decided.id);
    const verdict = o.verdicts(i);
    if (verdict !== 'unreviewed')
      await reviewAgentDecision(scope, {
        caseFileId,
        decisionEventId: decided.id,
        verdict,
        by: ben(),
        at: new Date(at.getTime() + 30 * minute),
      });
  }
  return ids;
}

describe('the autonomy ladder, read from the decision log', () => {
  it('starts every action at its launch level', async () => {
    await inFirst(async (scope) => {
      expect(await autonomyLevel(scope, 'send_message', null)).toBe('auto');
      // The owner's approved plan: the desk declines work we do not do itself.
      expect(await autonomyLevel(scope, 'transition.not_serviceable', null)).toBe('auto');
      expect(await autonomyLevel(scope, ACTION, 'plumbing_minor')).toBe('approve');
      expect(await autonomyLevel(scope, 'price.set', null)).toBe('never');
      expect(await autonomyLevel(scope, 'something_new', null)).toBe('approve');
    });
  });

  it('refuses promotion until 100 consecutive reviewed cases are unedited at 90%', async () => {
    await inFirst((scope) =>
      decide(scope, {
        count: 99,
        distinct: true,
        segment: 'plumbing_minor',
        verdicts: (i) => (i % 20 === 0 ? 'edited' : 'approved'),
      }),
    );
    await expect(
      inFirst((scope) => promoteAction(scope, { action: ACTION, segment: 'plumbing_minor', by: founder() })),
    ).rejects.toMatchObject({
      code: 'promotion_not_held',
      reason: '99 of 100 consecutive reviewed cases',
    });

    await inFirst((scope) =>
      decide(scope, { count: 1, distinct: true, segment: 'plumbing_minor', verdicts: () => 'approved' }),
    );
    const rung = (await inFirst(readLadder)).find(
      (r) => r.action === ACTION && r.segment === 'plumbing_minor',
    );
    expect(rung).toMatchObject({
      level: 'approve',
      decisions: 100,
      reviewed: 100,
      agreementRate: 1,
      uneditedRate: 0.95,
      editRate: 0.05,
      approvalMinutesMedian: 30,
      promotion: { holds: true, reason: 'unedited 95% over the last 100 reviewed cases' },
      canPromote: true,
    });

    const moved = await inFirst((scope) =>
      promoteAction(scope, { action: ACTION, segment: 'plumbing_minor', by: founder() }),
    );
    expect(moved).toEqual({ from: 'approve', to: 'auto' });
    const changes = await t.admin<{ type: string; actor: string; payload: unknown }>(
      `select e.type, e.actor, e.payload from events e join settings s on s.id = e.subject_id
        where s.key = $1 order by e.seq`,
      [autonomySettingKey(ACTION, 'plumbing_minor')],
    );
    expect(changes).toEqual([
      {
        type: 'setting.changed',
        actor: founder(),
        payload: { key: autonomySettingKey(ACTION, 'plumbing_minor'), version: 1 },
      },
      {
        type: 'autonomy.level_changed',
        actor: founder(),
        payload: {
          action: ACTION,
          segment: 'plumbing_minor',
          from: 'approve',
          to: 'auto',
          cause: 'promoted',
        },
      },
    ]);
    await inFirst(async (scope) => {
      expect(await autonomyLevel(scope, ACTION, 'plumbing_minor')).toBe('auto');
      // The level is per segment: the rest of the action is where it was.
      expect(await autonomyLevel(scope, ACTION, 'tv_mounting')).toBe('approve');
      expect(await autonomyLevel(scope, ACTION, null)).toBe('approve');
    });
  });

  it('reads per segment: a segment under 90% does not promote, whatever the other does', async () => {
    await inFirst((scope) =>
      decide(scope, {
        count: 100,
        distinct: true,
        segment: 'tv_mounting',
        verdicts: (i) => (i < 11 ? 'edited' : 'approved'),
      }),
    );
    const rung = (await inFirst(readLadder)).find((r) => r.action === ACTION && r.segment === 'tv_mounting');
    expect(rung).toMatchObject({
      promotion: { holds: false, reason: 'unedited 89%, under 90%' },
      canPromote: false,
    });
    await expect(
      inFirst((scope) => promoteAction(scope, { action: ACTION, segment: 'tv_mounting', by: founder() })),
    ).rejects.toMatchObject({ code: 'promotion_not_held' });
    const all = (await inFirst(readLadder)).find((r) => r.action === ACTION && r.segment === null);
    expect(all).toMatchObject({ decisions: 200, reviewed: 200, promotion: { holds: false } });
  });

  it('never promotes an action that is never agentic', async () => {
    await expect(
      inFirst((scope) => promoteAction(scope, { action: 'price.set', segment: 'fencing', by: founder() })),
    ).rejects.toMatchObject({ code: 'never_agentic' });
    const rung = (await inFirst(readLadder)).find((r) => r.action === 'price.set');
    expect(rung).toMatchObject({ level: 'never', launchLevel: 'never', canPromote: false, canDemote: false });
  });

  // HAO-1300: the founder approves every growth draft for good, however clean the record.
  it('never promotes a growth draft past approve, per category or for all, nor reads a saved auto as auto', async () => {
    for (const action of ['draft_page', 'draft_offer']) {
      await inFirst((scope) =>
        decide(scope, {
          count: 100,
          action,
          distinct: true,
          segment: 'plumbing_minor',
          verdicts: () => 'approved',
        }),
      );
      for (const segment of ['plumbing_minor', null])
        await expect(
          inFirst((scope) => promoteAction(scope, { action, segment, by: founder() })),
        ).rejects.toMatchObject({ code: 'closed_at_approve' });
      await inFirst((scope) =>
        writeSetting(scope, { key: autonomySettingKey(action, null), value: 'auto', by: founder() }),
      );
      const rung = (await inFirst(readLadder)).find((r) => r.action === action && r.segment === null);
      expect(rung).toMatchObject({ level: 'approve', canPromote: false, canDemote: false, fixed: true });
      await inFirst(async (scope) => {
        expect(await autonomyLevel(scope, action, null)).toBe('approve');
        expect(await autonomyLevel(scope, action, 'plumbing_minor')).toBe('approve');
      });
    }
  });

  // HAO-1300: the growth levels are fixed in the service, not only hidden in the page.
  it('refuses to demote a growth action, and reads a stored lower level as the fixed one', async () => {
    for (const [action, fixed] of [
      ['draft_page', 'approve'],
      ['draft_offer', 'approve'],
      ['read_growth', 'auto'],
    ] as const) {
      for (const segment of ['plumbing_minor', null])
        await expect(
          inFirst((scope) => demoteAction(scope, { action, segment, by: founder() })),
        ).rejects.toMatchObject({ code: 'fixed_level' });
      await inFirst((scope) =>
        writeSetting(scope, { key: autonomySettingKey(action, null), value: 'never', by: founder() }),
      );
      await inFirst(async (scope) => {
        expect(await autonomyLevel(scope, action, null)).toBe(fixed);
        expect(await autonomyLevel(scope, action, 'plumbing_minor')).toBe(fixed);
      });
      const rung = (await inFirst(readLadder)).find((r) => r.action === action && r.segment === null);
      expect(rung).toMatchObject({ level: fixed, canDemote: false, fixed: true });
      // The stored lower level is never read as a place to climb from: no promotion, and no event.
      const changes = () =>
        t.admin<{ n: string }>(
          `select count(*)::text as n from events where business_id = $1 and type = 'autonomy.level_changed' and payload ->> 'action' = $2`,
          [seeded.first.businessId, action],
        );
      const before = (await changes())[0]!.n;
      for (const segment of ['plumbing_minor', null])
        await expect(
          inFirst((scope) => promoteAction(scope, { action, segment, by: founder() })),
        ).rejects.toMatchObject({ code: action === 'read_growth' ? 'fixed_level' : 'closed_at_approve' });
      expect(
        await inFirst((scope) =>
          demoteOnRegression(
            scope,
            { action, segment: 'plumbing_minor', verdict: 'rejected', highSeverity: true },
            ben(),
          ),
        ),
      ).toBe(false);
      expect((await changes())[0]!.n).toBe(before);
    }
  });

  it('demotes on its own when a review is a regression on an action at auto', async () => {
    const [eventId] = await inFirst((scope) =>
      decide(scope, { count: 1, segment: 'plumbing_minor', verdicts: () => 'unreviewed' }),
    );
    const result = await inFirst((scope) =>
      recordReview(scope, {
        decisionEventId: eventId!,
        verdict: 'rejected',
        tags: ['should_have_escalated'],
        by: ben(),
        at: new Date('2026-11-04T10:00:00.000Z'),
      }),
    );
    expect(result.demoted).toBe(true);
    await inFirst(async (scope) => {
      expect(await autonomyLevel(scope, ACTION, 'plumbing_minor')).toBe('approve');
      const entry = (await readLadderDecisions(scope)).find((d) => d.eventId === eventId);
      expect(entry).toMatchObject({
        verdict: 'rejected',
        tags: ['should_have_escalated'],
        segment: 'plumbing_minor',
      });
    });
    const [last] = await t.admin<{ actor: string; payload: unknown }>(
      `select actor, payload from events where type = 'autonomy.level_changed' order by seq desc limit 1`,
    );
    expect(last).toEqual({
      actor: ben(),
      payload: {
        action: ACTION,
        segment: 'plumbing_minor',
        from: 'auto',
        to: 'approve',
        cause: 'auto_demoted',
      },
    });
    // A rejection now, with the action at approve, moves nothing.
    const [again] = await inFirst((scope) =>
      decide(scope, { count: 1, segment: 'plumbing_minor', verdicts: () => 'unreviewed' }),
    );
    expect(
      (
        await inFirst((scope) =>
          recordReview(scope, { decisionEventId: again!, verdict: 'rejected', by: ben() }),
        )
      ).demoted,
    ).toBe(false);
  });

  it('demotes a send_message segment at auto on a high-severity approval', async () => {
    const [eventId] = await inFirst((scope) =>
      decide(scope, { count: 1, action: 'send_message', segment: 'fencing', verdicts: () => 'unreviewed' }),
    );
    const result = await inFirst((scope) =>
      recordReview(scope, { decisionEventId: eventId!, verdict: 'approved', highSeverity: true, by: ben() }),
    );
    expect(result.demoted).toBe(true);
    await inFirst(async (scope) => {
      expect(await autonomyLevel(scope, 'send_message', 'fencing')).toBe('approve');
      expect(await autonomyLevel(scope, 'send_message', null)).toBe('auto');
    });
  });

  describe('pooled promotion of the all-categories row', () => {
    // Hand-worked: 40 + 39 + 21 = 100 reviewed cases in named categories, 4 + 4 + 2 = 10 edited,
    // so 90 of 100 unedited, which no one category reaches the 100 cases for.
    const POOLED = 'pool_action';
    const row = async (segment: string | null, action = POOLED) =>
      (await inFirst(readLadder)).find((r) => r.action === action && r.segment === segment)!;
    const spread = (segment: string | null, count: number, edited: number, action = POOLED) =>
      inFirst((scope) =>
        decide(scope, {
          count,
          action,
          distinct: true,
          segment,
          verdicts: (i) => (i < edited ? 'edited' : 'approved'),
        }),
      );
    const reject = async (segment: string | null, action = POOLED) => {
      const [eventId] = await inFirst((scope) =>
        decide(scope, { count: 1, action, distinct: true, segment, verdicts: () => 'unreviewed' }),
      );
      return inFirst((scope) =>
        recordReview(scope, { decisionEventId: eventId!, verdict: 'rejected', by: ben() }),
      );
    };

    it('promotes on cases across categories, then a rare category rides the pool until its first rejection', async () => {
      await spread('plumbing_minor', 40, 4);
      await spread('tv_mounting', 39, 4);
      // Cases with no category are no job category: they neither count toward the pool nor block it.
      await spread(null, 30, 0);
      expect(await row(null)).toMatchObject({
        toward: { reviewed: 79, of: 100, scope: 'pooled' },
        promotion: { holds: false, reason: '79 of 100 consecutive reviewed cases' },
        canPromote: false,
        levelSource: 'launch',
      });
      await expect(
        inFirst((scope) => promoteAction(scope, { action: POOLED, segment: null, by: founder() })),
      ).rejects.toMatchObject({ code: 'promotion_not_held', reason: '79 of 100 consecutive reviewed cases' });
      await spread('fencing', 21, 2);
      expect(await row('fencing')).toMatchObject({
        toward: { reviewed: 21, of: 100, scope: 'category' },
        canPromote: false,
      });
      expect(await row(null)).toMatchObject({
        toward: { reviewed: 100, of: 100, scope: 'pooled' },
        promotion: { holds: true, reason: 'unedited 90% over the last 100 reviewed cases' },
        canPromote: true,
      });
      expect(
        await inFirst((scope) => promoteAction(scope, { action: POOLED, segment: null, by: founder() })),
      ).toEqual({ from: 'approve', to: 'auto' });
      const [changed] = await t.admin<{ payload: unknown }>(
        `select payload from events where type = 'autonomy.level_changed' order by seq desc limit 1`,
      );
      expect(changed!.payload).toEqual({
        action: POOLED,
        segment: null,
        from: 'approve',
        to: 'auto',
        cause: 'promoted',
      });
      await inFirst(async (scope) => {
        expect(await autonomyLevel(scope, POOLED, 'fencing')).toBe('auto');
        expect(await autonomyLevel(scope, POOLED, 'roofing')).toBe('auto');
        // A case with no category rides nothing: it stays at launch.
        expect(await autonomyLevel(scope, POOLED, null)).toBe('approve');
      });
      expect(await row('fencing')).toMatchObject({ level: 'auto', levelSource: 'pooled' });
      expect(await row(null)).toMatchObject({ level: 'auto', levelSource: 'pooled', canPromote: false });

      // A rejection on a case with no category moves no level: not the pool, not a category.
      expect((await reject(null)).demoted).toBe(false);
      expect(await row(null)).toMatchObject({ level: 'auto' });
      expect(await row('plumbing_minor')).toMatchObject({ level: 'auto' });

      // The rare category's first rejection demotes that category alone, and the pool does not lift it.
      expect((await reject('fencing')).demoted).toBe(true);
      await inFirst(async (scope) => {
        expect(await autonomyLevel(scope, POOLED, 'fencing')).toBe('approve');
        expect(await autonomyLevel(scope, POOLED, 'plumbing_minor')).toBe('auto');
      });
      expect(await row('fencing')).toMatchObject({ level: 'approve', levelSource: 'category' });
      expect(await row('plumbing_minor')).toMatchObject({ level: 'auto', levelSource: 'pooled' });

      // A person demoting the pooled row is the business-wide hold: every category goes to approve.
      expect(
        await inFirst((scope) => demoteAction(scope, { action: POOLED, segment: null, by: founder() })),
      ).toEqual({ from: 'auto', to: 'approve' });
      await inFirst(async (scope) => {
        expect(await autonomyLevel(scope, POOLED, 'plumbing_minor')).toBe('approve');
      });
      // With no row of its own the category is simply back at launch; the wildcard row holds nothing above it.
      expect(await row('plumbing_minor')).toMatchObject({ level: 'approve', levelSource: 'launch' });
    });

    it("lets Ben pull up one action's unreviewed threads beyond the first-50 sample, to build its 100 cases", async () => {
      const MORE = 'pool_action_more';
      await inFirst((scope) =>
        decide(scope, {
          count: 2,
          action: MORE,
          distinct: true,
          segment: 'fencing',
          verdicts: () => 'approved',
        }),
      );
      const open = await inFirst((scope) =>
        decide(scope, {
          count: 3,
          action: MORE,
          distinct: true,
          segment: 'tiling',
          verdicts: () => 'unreviewed',
        }),
      );
      // Cases with no category cannot count toward the pooled window, so they are not offered.
      await inFirst((scope) =>
        decide(scope, {
          count: 2,
          action: MORE,
          distinct: true,
          segment: null,
          verdicts: () => 'unreviewed',
        }),
      );
      await inFirst((scope) =>
        decide(scope, {
          count: 2,
          action: 'pool_action_other',
          distinct: true,
          segment: 'tiling',
          verdicts: () => 'unreviewed',
        }),
      );
      const threads = await inFirst((scope) => readReviewByAction(scope, MORE));
      expect(await inFirst((scope) => readReviewByAction(scope, 'price.set'))).toEqual([]);
      expect(await inFirst((scope) => readReviewByAction(scope, 'quote.auto_send'))).toEqual([]);
      // Only the three threads with an unreviewed decision of this action, oldest first.
      expect(threads).toHaveLength(3);
      expect(threads.every((th) => th.segment === 'tiling' && th.reviewed === 0)).toBe(true);
      const events = await t.admin<{ id: string; subject_id: string }>(
        `select id, subject_id from events where id = any($1::uuid[])`,
        [open],
      );
      expect(new Set(threads.map((th) => th.caseFileId))).toEqual(new Set(events.map((e) => e.subject_id)));
    });

    it('lets the founder qualify a saved all-categories auto over the pooled log without a hold first', async () => {
      const LEGACY = 'pool_action_legacy';
      await inFirst((scope) =>
        writeSetting(scope, { key: autonomySettingKey(LEGACY, null), value: 'auto', by: founder() }),
      );
      await spread('plumbing_minor', 50, 0, LEGACY);
      await spread('fencing', 50, 0, LEGACY);
      // Saved but never promoted: no category rides it until the founder's promotion is recorded.
      expect(await inFirst((scope) => autonomyLevel(scope, LEGACY, 'fencing'))).toBe('approve');
      expect(await row(null, LEGACY)).toMatchObject({ level: 'auto', canPromote: true });
      expect(
        await inFirst((scope) => promoteAction(scope, { action: LEGACY, segment: null, by: founder() })),
      ).toEqual({ from: 'auto', to: 'auto' });
      expect(await inFirst((scope) => autonomyLevel(scope, LEGACY, 'fencing'))).toBe('auto');
      expect(await row(null, LEGACY)).toMatchObject({ levelSource: 'pooled', canPromote: false });
      await expect(
        inFirst((scope) => promoteAction(scope, { action: LEGACY, segment: null, by: founder() })),
      ).rejects.toMatchObject({ code: 'already_there' });
    });

    it('offers pooled promotion only for an action the ladder enforces and starts at approve', async () => {
      // A launch-auto action and logged outcomes no runtime caller reads a level for, each with
      // unreviewed named-category decisions, so an empty result proves the filter, not a lack of work.
      const logged = ['nudge', 'turn.date_picker', 'send_message.refused'];
      for (const action of logged)
        await inFirst((scope) =>
          decide(scope, {
            count: 2,
            action,
            distinct: true,
            segment: 'fencing',
            verdicts: () => 'unreviewed',
          }),
        );
      for (const action of logged) {
        expect(await inFirst((scope) => readReviewByAction(scope, action))).toEqual([]);
        expect((await row(null, action)).toward).toBeUndefined();
        expect(await row(null, action)).toMatchObject({ canPromote: false });
        await expect(
          inFirst((scope) => promoteAction(scope, { action, segment: null, by: founder() })),
        ).rejects.toMatchObject({ code: action === 'nudge' ? 'already_there' : 'not_a_segment' });
      }
      // The same decisions on an action it does enforce at approve are offered.
      await inFirst((scope) =>
        decide(scope, {
          count: 2,
          action: 'pool_action_more',
          distinct: true,
          segment: 'fencing',
          verdicts: () => 'unreviewed',
        }),
      );
      expect(await inFirst((scope) => readReviewByAction(scope, 'pool_action_more'))).not.toHaveLength(0);
    });

    it('shows no count toward promotion where there is no promotion path', async () => {
      await spread('fencing', 1, 0, 'price.set');
      expect((await row('fencing', 'price.set')).toward).toBeUndefined();
      expect(await row(null, 'price.set')).toMatchObject({
        promotion: { holds: false, reason: 'price.set is never agentic' },
      });
      expect(await row(null, 'quote.auto_send')).toMatchObject({
        promotion: { holds: false, reason: 'Promoted one catalogue item at a time' },
      });
    });

    it('is blocked by a high-severity mark in any one category', async () => {
      const BLOCKED = 'pool_action_blocked';
      await spread('plumbing_minor', 60, 0, BLOCKED);
      const ids = await inFirst((scope) =>
        decide(scope, {
          count: 40,
          action: BLOCKED,
          distinct: true,
          segment: 'tv_mounting',
          verdicts: () => 'unreviewed',
        }),
      );
      for (const [i, id] of ids.entries())
        await inFirst((scope) =>
          recordReview(scope, { decisionEventId: id, verdict: 'approved', highSeverity: i === 0, by: ben() }),
        );
      expect(await row(null, BLOCKED)).toMatchObject({
        toward: { reviewed: 100, of: 100, scope: 'pooled' },
        promotion: { holds: false, reason: '1 high-severity failures in the window' },
        canPromote: false,
      });
      await expect(
        inFirst((scope) => promoteAction(scope, { action: BLOCKED, segment: null, by: founder() })),
      ).rejects.toMatchObject({ code: 'promotion_not_held' });
    });

    it('refuses a never action and catalogue auto-send, and ignores a saved wildcard no founder promotion made', async () => {
      await expect(
        inFirst((scope) => promoteAction(scope, { action: 'price.set', segment: null, by: founder() })),
      ).rejects.toMatchObject({ code: 'never_agentic' });
      await expect(
        inFirst((scope) => promoteAction(scope, { action: 'quote.auto_send', segment: null, by: founder() })),
      ).rejects.toMatchObject({ code: 'not_a_segment' });
      expect(await row(null, 'price.set')).toMatchObject({ canPromote: false });
      expect((await row(null, 'price.set')).toward).toBeUndefined();
      expect((await row(null, 'quote.auto_send')).toward).toBeUndefined();
      // A wildcard written straight into settings (not by the founder's promotion) lifts nothing.
      await inFirst((scope) =>
        writeSetting(scope, { key: autonomySettingKey('price.set', null), value: 'auto', by: founder() }),
      );
      await inFirst(async (scope) => {
        expect(await autonomyLevel(scope, 'price.set', 'fencing')).toBe('never');
      });
    });
  });

  it('lets a person demote, and climb back from never without the threshold', async () => {
    expect(
      await inFirst((scope) => demoteAction(scope, { action: 'nudge', segment: null, by: founder() })),
    ).toEqual({ from: 'auto', to: 'approve' });
    expect(
      await inFirst((scope) => demoteAction(scope, { action: 'nudge', segment: null, by: founder() })),
    ).toEqual({ from: 'approve', to: 'never' });
    await expect(
      inFirst((scope) => demoteAction(scope, { action: 'nudge', segment: null, by: founder() })),
    ).rejects.toMatchObject({ code: 'already_there' });
    expect(await inFirst((scope) => autonomyLevel(scope, 'nudge', 'fencing'))).toBe('never');
    await inFirst((scope) =>
      demoteAction(scope, { action: 'segment_recovery', segment: 'fencing', by: founder() }),
    );
    expect(
      await inFirst((scope) =>
        promoteAction(scope, { action: 'segment_recovery', segment: 'fencing', by: founder() }),
      ),
    ).toEqual({ from: 'never', to: 'approve' });
    await expect(
      inFirst((scope) =>
        promoteAction(scope, { action: 'segment_recovery', segment: 'fencing', by: founder() }),
      ),
    ).rejects.toMatchObject({ code: 'promotion_not_held' });
  });

  it("sees none of another business's decisions or levels", async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      // Its own seeded decision only.
      const own = await readLadderDecisions(scope);
      expect(own.map((d) => d.caseId)).toEqual([seeded.second.caseFileId]);
      expect(own.some((d) => d.action === ACTION)).toBe(false);
      expect(await autonomyLevel(scope, ACTION, 'plumbing_minor')).toBe('approve');
      expect(await autonomyLevel(scope, 'nudge', null)).toBe('auto');
      expect((await readReviewSample(scope)).map((r) => r.caseFileId)).toEqual([seeded.second.caseFileId]);
    });
  });
});

describe("Ben's review of the first 50 threads", () => {
  it('lists the threads the agents worked with how much of each is reviewed, and reads one', async () => {
    const sample = await inFirst(readReviewSample);
    expect(sample).toHaveLength(50);
    expect(sample[0]).toMatchObject({
      caseFileId: seeded.first.caseFileId,
      jobId: seeded.first.jobId,
      // The seed's own decision, unreviewed, and the 203 above, all reviewed.
      decisions: 4,
      reviewed: 3,
      failures: 3,
    });
    const thread = await inFirst((scope) => readReviewThread(scope, seeded.first.caseFileId));
    expect(thread?.decisions).toHaveLength(4);
    expect(await inFirst((scope) => readReviewThread(scope, seeded.second.caseFileId))).toBeNull();
  });

  it('refuses to review what is not an agent decision', async () => {
    await expect(
      inFirst((scope) =>
        recordReview(scope, {
          decisionEventId: '00000000-0000-4000-8000-000000000000',
          verdict: 'approved',
          by: ben(),
        }),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

it('keeps deliberate re-reviews latest and deduplicates a retry of an earlier operation', async () => {
  const [eventId] = await inFirst((scope) =>
    decide(scope, {
      count: 1,
      action: 'review_test',
      segment: 'review_test',
      verdicts: () => 'unreviewed',
    }),
  );
  const submit = (
    operationId: string,
    verdict: 'approved' | 'rejected',
    tags: ['too_many_questions'] | [] = [],
  ) =>
    inFirst((scope) =>
      recordReview(scope, { decisionEventId: eventId!, operationId, verdict, tags, by: ben() }),
    );
  await submit('review-one', 'approved');
  const rejected = await submit('review-two', 'rejected');
  await submit('review-three', 'approved');
  await submit('review-four', 'approved', ['too_many_questions']);
  await submit('review-five', 'approved');
  expect((await submit('review-two', 'rejected')).reviewEventId).toBe(rejected.reviewEventId);
  await inFirst(async (scope) => {
    const log = (await readDecisionLog(scope, seeded.first.caseFileId)).find(
      (decision) => decision.eventId === eventId,
    );
    const ladder = (await readLadderDecisions(scope)).find((decision) => decision.eventId === eventId);
    expect(log).toMatchObject({ verdict: 'approved', tags: [] });
    expect(ladder).toMatchObject({ verdict: 'approved' });
  });
});

it('does not promote a single case with one hundred approved decisions', async () => {
  await inFirst((scope) =>
    decide(scope, { count: 100, action: 'single_case', segment: 'fencing', verdicts: () => 'approved' }),
  );
  await expect(
    inFirst((scope) => promoteAction(scope, { action: 'single_case', segment: 'fencing', by: founder() })),
  ).rejects.toMatchObject({ code: 'promotion_not_held', reason: '1 of 100 consecutive reviewed cases' });
});

it('keeps each category on its own cases while the pooled row reads the newest cases across categories', async () => {
  await inFirst((scope) =>
    decide(scope, {
      count: 100,
      distinct: true,
      action: 'segment_only',
      segment: 'fencing',
      verdicts: (i) => (i < 11 ? 'edited' : 'approved'),
    }),
  );
  await inFirst((scope) =>
    decide(scope, {
      count: 100,
      distinct: true,
      action: 'segment_only',
      segment: 'plumbing_minor',
      verdicts: () => 'approved',
    }),
  );
  await expect(
    inFirst((scope) => promoteAction(scope, { action: 'segment_only', segment: 'fencing', by: founder() })),
  ).rejects.toMatchObject({ code: 'promotion_not_held' });
  await inFirst((scope) =>
    promoteAction(scope, { action: 'segment_only', segment: 'plumbing_minor', by: founder() }),
  );
  await inFirst(async (scope) => {
    expect(await autonomyLevel(scope, 'segment_only', 'fencing')).toBe('approve');
    expect(await autonomyLevel(scope, 'segment_only', 'plumbing_minor')).toBe('auto');
    const rungs = await readLadder(scope);
    // The newest 100 reviewed cases across categories are all plumbing approvals: the pool holds.
    expect(rungs.find((r) => r.action === 'segment_only' && r.segment === null)).toMatchObject({
      canPromote: true,
      promotion: { holds: true },
    });
    expect(rungs.find((r) => r.action === 'segment_only' && r.segment === 'fencing')).toMatchObject({
      level: 'approve',
      canPromote: false,
    });
  });
});

it('does not inherit a stored global auto setting and still permits global demotion', async () => {
  await inFirst(async (scope) => {
    const key = autonomySettingKey('legacy_global', null);
    await writeSetting(scope, { key, value: 'auto', by: founder() });
    expect(await autonomyLevel(scope, 'legacy_global', 'fencing')).toBe('approve');
    await decide(scope, {
      count: 1,
      action: 'legacy_global',
      segment: 'fencing',
      verdicts: () => 'approved',
    });
    expect(
      (await readLadder(scope)).find((r) => r.action === 'legacy_global' && r.segment === 'fencing'),
    ).toMatchObject({ level: 'approve' });
    expect(await demoteAction(scope, { action: 'legacy_global', segment: null, by: founder() })).toEqual({
      from: 'auto',
      to: 'approve',
    });
    expect(await autonomyLevel(scope, 'legacy_global', 'fencing')).toBe('approve');
    expect(await demoteAction(scope, { action: 'legacy_global', segment: null, by: founder() })).toEqual({
      from: 'approve',
      to: 'never',
    });
    expect(await autonomyLevel(scope, 'legacy_global', 'fencing')).toBe('never');
  });
});

it('lifts a business-wide hold back to the launch level without the threshold, and no further', async () => {
  const action = 'offer_call';
  await inFirst(async (scope) => {
    expect((await readLadder(scope)).find((r) => r.action === action && r.segment === null)).toMatchObject({
      level: 'auto',
      canPromote: false,
      canDemote: true,
    });
    await demoteAction(scope, { action, segment: null, by: founder() });
    await demoteAction(scope, { action, segment: null, by: founder() });
    expect((await readLadder(scope)).find((r) => r.action === action && r.segment === null)).toMatchObject({
      level: 'never',
      canPromote: true,
    });
    expect(await promoteAction(scope, { action, segment: null, by: founder() })).toEqual({
      from: 'never',
      to: 'approve',
    });
    expect(await autonomyLevel(scope, action, 'fencing')).toBe('approve');
    expect(await promoteAction(scope, { action, segment: null, by: founder() })).toEqual({
      from: 'approve',
      to: 'auto',
    });
    expect(await autonomyLevel(scope, action, null)).toBe('auto');
    expect(await autonomyLevel(scope, action, 'fencing')).toBe('auto');
  });
  // An action already at auto has nothing to lift.
  await expect(
    inFirst((scope) => promoteAction(scope, { action, segment: null, by: founder() })),
  ).rejects.toMatchObject({ code: 'already_there' });
  await expect(
    inFirst((scope) =>
      promoteAction(scope, { action: 'transition.not_serviceable', segment: null, by: founder() }),
    ),
  ).rejects.toMatchObject({ code: 'already_there' });
  await expect(
    inFirst((scope) => promoteAction(scope, { action: 'price.set', segment: null, by: founder() })),
  ).rejects.toMatchObject({ code: 'never_agentic' });
});

it('caps a promoted segment immediately on global demotion', async () => {
  await inFirst((scope) =>
    decide(scope, {
      count: 100,
      distinct: true,
      action: ACTION,
      segment: 'plumbing_minor',
      verdicts: () => 'approved',
    }),
  );
  await inFirst(async (scope) => {
    expect(await promoteAction(scope, { action: ACTION, segment: 'plumbing_minor', by: founder() })).toEqual({
      from: 'approve',
      to: 'auto',
    });
    expect(await autonomyLevel(scope, ACTION, 'plumbing_minor')).toBe('auto');
    expect(await autonomyLevel(scope, ACTION, 'unpromoted')).toBe('approve');
    expect(
      (await readLadder(scope)).find((r) => r.action === ACTION && r.segment === 'plumbing_minor'),
    ).toMatchObject({ level: 'auto' });
    expect(await demoteAction(scope, { action: ACTION, segment: null, by: founder() })).toEqual({
      from: 'approve',
      to: 'never',
    });
    expect(await autonomyLevel(scope, ACTION, 'plumbing_minor')).toBe('never');
    expect(await autonomyLevel(scope, ACTION, 'unpromoted')).toBe('never');
    expect(
      (await readLadder(scope)).find((r) => r.action === ACTION && r.segment === 'plumbing_minor'),
    ).toMatchObject({ level: 'never' });
  });
});

it.each(['never', 'approve'] as const)(
  'refuses promotions capped at the global %s level without writing events',
  async (cap) => {
    const action = `cap_${cap}`;
    await inFirst(async (scope) => {
      if (cap === 'never') await demoteAction(scope, { action, segment: null, by: founder() });
      else {
        const key = autonomySettingKey(action, null);
        await writeSetting(scope, { key, value: cap, by: founder() });
      }
      await decide(scope, { count: 1, action, segment: 'fencing', verdicts: () => 'approved' });
    });
    const before = await t.admin<{ count: number }>('select count(*)::integer count from events');
    for (let i = 0; i < 2; i++) {
      await expect(
        inFirst((scope) => promoteAction(scope, { action, segment: 'fencing', by: founder() })),
      ).rejects.toMatchObject({ code: 'capped_by_global', reason: 'Capped by the business-wide level' });
    }
    expect(await t.admin('select count(*)::integer count from events')).toEqual(before);
    await inFirst(async (scope) => {
      expect(await autonomyLevel(scope, action, 'fencing')).toBe(cap);
      expect(
        (await readLadder(scope)).find((r) => r.action === action && r.segment === 'fencing'),
      ).toMatchObject({
        level: cap,
        canPromote: false,
        promotion: { holds: false, reason: 'Capped by the business-wide level' },
      });
    });
  },
);

it('demotes SKU auto-send when edits push its last 50 reviewed cases below 90%', async () => {
  const action = 'quote.auto_send';
  const segment = 'sku_regression';
  await inFirst((scope) =>
    decide(scope, {
      count: 50,
      action,
      segment,
      distinct: true,
      verdicts: (i) => (i >= 45 ? 'edited' : 'approved'),
    }),
  );
  await inFirst((scope) => promoteAction(scope, { action, segment, by: founder() }));
  const ids = await inFirst((scope) =>
    decide(scope, { count: 1, action, segment, distinct: true, verdicts: () => 'unreviewed' }),
  );
  const result = await inFirst((scope) =>
    recordReview(scope, {
      decisionEventId: ids[0]!,
      verdict: 'edited',
      by: ben(),
      at: new Date(start + (n + 1) * 2 * minute),
    }),
  );
  expect(result.demoted).toBe(true);
  expect(await inFirst((scope) => autonomyLevel(scope, action, segment))).toBe('approve');
});
