/**
 * Intent: HAO-1774 slice 2, "one commitment record written only by orchestration through appendEvent,
 * with HAO-1117's job owners as the holders, and Ben's exceptions folded in rather than a second
 * list". Real migrations on an embedded Postgres, two businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exceptionKey, partyActor, ScreenObligation, systemActor, type JobOwner } from '@handy-os/contracts';
import {
  raiseComplaint,
  raiseException,
  reassignException,
  recordJobOwner,
  resolveException,
} from '@handy-os/desk';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { foldCard } from './commitment-sync';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { closeCommitment } from './commitments';
import * as orchestration from './index';
import {
  acknowledgeCommitment,
  CommitmentRuleError,
  holdCommitment,
  moveCommitment,
  openCommitment,
  readCommitments,
  reviseCommitment,
  COMMITMENTS_ACTIVE_FROM,
  syncCommitments,
  toScreenObligation,
} from './index';

let t: TestDatabase;
let seeded: SeededBusinesses;
const BY = systemActor('test');
const T0 = new Date('2026-10-06T10:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const first = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

/** A real card of the business, resolved, and the evidence its resolution makes. */
const resolvedCard = async (at: Date) => {
  const key = `held:real:${randomUUID()}`;
  const card = await first(async (scope) => {
    const raised = await raiseException(scope, {
      jobId: seeded.first.jobId,
      kind: 'held',
      reason: 'lead_flag_x',
      context: {},
      key,
      by: BY,
      at,
    });
    await resolveException(scope, { key, resolution: 'cleared', by: BY, at });
    return raised;
  });
  return { sourceKey: `card:${card.id}`, evidence: `card:${card.id}:resolved:cleared` };
};

const slot = (from: number) => ({
  callback: { startsAt: minutes(from).toISOString(), endsAt: minutes(from + 30).toISOString() },
});

const base = () => ({
  sourceKey: `card:${randomUUID()}`,
  kind: 'card' as const,
  jobId: seeded.first.jobId,
  accountableRole: 'operator' as const,
  holder: 'seat:calls' as const,
  dueAt: minutes(30),
  dueBasis: 'agreed' as const,
  nextAction: 'call_back' as const,
  at: T0,
});

describe('the commitment record', () => {
  it('opens once, holds the ScreenObligation fields, and records one event', async () => {
    const input = base();
    const opened = await first((scope) => openCommitment(scope, input));
    const again = await first((scope) => openCommitment(scope, { ...input, dueAt: minutes(500) }));
    expect(opened.opened).toBe(true);
    expect(again).toEqual({ commitmentId: opened.commitmentId, opened: false });

    const [row] = (await first(readCommitments)).filter((r) => r.id === opened.commitmentId);
    expect(row!.originalDueAt).toEqual(minutes(30));
    expect(row!.dueAt).toEqual(minutes(30));
    // A seat keeps it for people, so someone must still say they have it.
    expect(row!.acknowledgement).toBe('pending');
    expect(toScreenObligation(row!)).toEqual(
      ScreenObligation.parse({
        subjects: [{ business: seeded.first.businessId, id: seeded.first.jobId }],
        accountableRole: 'operator',
        holder: { kind: 'system', id: 'seat:calls' },
        dueAt: minutes(30).toISOString(),
        nextAction: { id: 'call_back', label: 'Call the customer back' },
        acknowledgement: { state: 'pending' },
        state: 'open',
      }),
    );
    const events = await t.admin<{ type: string; payload: Record<string, unknown> }>(
      `select type, payload from events where business_id = $1 and subject_id = $2`,
      [seeded.first.businessId, opened.commitmentId],
    );
    expect(events).toEqual([
      {
        type: 'commitment.opened',
        payload: {
          kind: 'card',
          sourceKey: input.sourceKey,
          holder: 'seat:calls',
          dueAt: minutes(30).toISOString(),
          dueBasis: 'agreed',
        },
      },
    ]);
  });

  it('refuses a commitment about nothing, and a closing with no evidence', async () => {
    await expect(first((scope) => openCommitment(scope, { ...base(), jobId: null }))).rejects.toThrow(
      CommitmentRuleError,
    );
    const { commitmentId } = await first((scope) => openCommitment(scope, base()));
    for (const evidence of ['  ', 'cleared', 'card:resolved:cleared'])
      await expect(
        first((scope) => closeCommitment(scope, { commitmentId, evidence, at: minutes(31) })),
      ).rejects.toThrow(/call or|record/);
    // A well-formed reference to no record of this commitment closes nothing: a made-up call, a card
    // that is not its own, and a resolution the card was not closed with.
    const own = await resolvedCard(minutes(5));
    const { commitmentId: ownId } = await first((scope) =>
      openCommitment(scope, { ...base(), sourceKey: own.sourceKey }),
    );
    for (const [id, evidence] of [
      [commitmentId, `card:${randomUUID()}:resolved:cleared`],
      [commitmentId, own.evidence],
      [ownId, own.evidence.replace('cleared', 'approved')],
    ] as const)
      await expect(
        first((scope) => closeCommitment(scope, { commitmentId: id, evidence, at: minutes(31) })),
      ).rejects.toThrow(/not the resolution/);
  });

  it('the database refuses an open commitment with no due time or a closed one with no evidence', async () => {
    const { commitmentId } = await first((scope) => openCommitment(scope, base()));
    await expect(
      t.admin(`update commitments set due_at = null where id = $1`, [commitmentId]),
    ).rejects.toThrow();
    await expect(
      t.admin(`update commitments set state = 'closed' where id = $1`, [commitmentId]),
    ).rejects.toThrow(/commitments_closed_check/);
    await expect(
      t.admin(
        `update commitments set state = 'closed', closing_evidence = '  ', closed_at = now() where id = $1`,
        [commitmentId],
      ),
    ).rejects.toThrow(/commitments_evidence_check/);
  });

  it('hands over, takes, moves and closes, each with its event, and a closed one holds no more changes', async () => {
    const own = await resolvedCard(minutes(0));
    const { commitmentId } = await first((scope) =>
      openCommitment(scope, { ...base(), sourceKey: own.sourceKey }),
    );
    expect(
      await first((scope) =>
        holdCommitment(scope, { commitmentId, holder: 'seat:complaints', at: minutes(1) }),
      ),
    ).toEqual({ held: true });
    expect(
      await first((scope) =>
        holdCommitment(scope, { commitmentId, holder: 'seat:complaints', at: minutes(2) }),
      ),
    ).toEqual({ held: false });
    const ben = seeded.first.parties.operator;
    expect(
      await first((scope) =>
        acknowledgeCommitment(scope, { commitmentId, by: partyActor(ben), at: minutes(3) }),
      ),
    ).toEqual({ acknowledged: true });
    expect(
      await first((scope) =>
        acknowledgeCommitment(scope, { commitmentId, by: partyActor(ben), at: minutes(4) }),
      ),
    ).toEqual({ acknowledged: false });
    await first((scope) => moveCommitment(scope, { commitmentId, to: 'waiting', at: minutes(5) }));
    const call = own.evidence;
    await first((scope) => closeCommitment(scope, { commitmentId, evidence: call, at: minutes(40) }));

    const [row] = (await first(readCommitments)).filter((r) => r.id === commitmentId);
    expect(row).toMatchObject({
      holder: 'seat:complaints',
      holderPartyId: ben,
      acknowledgement: 'acknowledged',
      state: 'closed',
      closingEvidence: call,
    });
    expect(row!.dueAt).toEqual(row!.originalDueAt);
    const types = await t.admin<{ type: string }>(
      `select type from events where business_id = $1 and subject_id = $2 order by seq`,
      [seeded.first.businessId, commitmentId],
    );
    expect(types.map((e) => e.type)).toEqual([
      'commitment.opened',
      'commitment.held',
      'commitment.acknowledged',
      'commitment.moved',
      'commitment.closed',
    ]);
    await expect(
      first((scope) => holdCommitment(scope, { commitmentId, holder: 'rules', at: minutes(41) })),
    ).rejects.toThrow(/closed/);
  });

  it('offers no app or other package a way to close a commitment but the writer of the record that closed it', () => {
    expect(orchestration).not.toHaveProperty('closeCommitment');
    expect(orchestration).toHaveProperty('syncCommitments');
  });

  it('a business never reads or changes another business’s commitments', async () => {
    const { commitmentId } = await first((scope) => openCommitment(scope, base()));
    const theirs = await withBusiness(t.db, seeded.second, readCommitments);
    expect(theirs.map((row) => row.id)).not.toContain(commitmentId);
    await expect(
      withBusiness(t.db, seeded.second, (scope) =>
        closeCommitment(scope, {
          commitmentId,
          evidence: `card:${randomUUID()}:resolved:cleared`,
          at: minutes(1),
        }),
      ),
    ).rejects.toThrow(/no commitment/);
  });
});

describe('Ben’s queue and the commitments are one list', () => {
  it('opens a commitment for a card, held by the job’s recorded owner, and closes it with the card', async () => {
    const jobId = seeded.first.jobId;
    const subjectId = randomUUID();
    await first((scope) => raiseComplaint(scope, { jobId, subjectId, by: BY, at: T0 }));
    await first((scope) => recordJobOwner(scope, jobId, T0));
    const key = exceptionKey.complaint(subjectId);

    const first1 = await first((scope) => syncCommitments(scope, minutes(1)));
    expect(first1.opened).toBeGreaterThanOrEqual(1);
    expect(await first((scope) => syncCommitments(scope, minutes(2)))).toEqual({
      opened: 0,
      held: 0,
      closed: 0,
    });

    const [card] = await t.admin<{ id: string; urgency: number; raised_at: Date }>(
      `select id, urgency, raised_at from exceptions where business_id = $1 and public_key = $2`,
      [seeded.first.businessId, key],
    );
    const row = (await first(readCommitments)).find((r) => r.sourceKey === `card:${card!.id}`)!;
    // The complaint's seat is the owner HAO-1117 recorded on the job, so it is the holder.
    expect(row).toMatchObject({
      kind: 'card',
      holder: 'seat:complaints',
      accountableRole: 'operator',
      nextActionId: 'resolve_card',
      state: 'open',
    });
    // Urgency 90 is due within the hour of being raised.
    expect(row.dueAt).toEqual(new Date(card!.raised_at.getTime() + 60 * 60_000));
    expect(row.dueBasis).toBe('review_target');

    await first((scope) => resolveException(scope, { key, resolution: 'cleared', by: BY, at: minutes(10) }));
    expect(await first((scope) => syncCommitments(scope, minutes(11)))).toMatchObject({ closed: 1 });
    const closed = (await first(readCommitments)).find((r) => r.id === row.id)!;
    expect(closed).toMatchObject({ state: 'closed', closingEvidence: `card:${card!.id}:resolved:cleared` });
  });

  it('hands a card’s commitment to the job’s new owner, and leaves one a person took', async () => {
    const jobId = seeded.second.jobId;
    const inSecond = <T>(work: Parameters<typeof withBusiness<T>>[2]) =>
      withBusiness(t.db, seeded.second, work);
    const open = await inSecond((scope) =>
      raiseException(scope, {
        jobId,
        kind: 'unassigned',
        reason: 'offers_ran_out',
        context: {},
        key: exceptionKey.unassigned(jobId),
        by: BY,
        at: T0,
      }),
    );
    const setOwner = (owner: JobOwner, previous: JobOwner | null, n: number) =>
      inSecond((scope) =>
        appendEvent(scope, {
          type: 'job.owner_set',
          actor: systemActor('job_owners'),
          subjectId: jobId,
          jobId,
          payload: { owner, previous },
          idempotencyKey: `test:owner:${jobId}:${n}`,
        }),
      );
    await setOwner('booking', null, 1);
    await inSecond((scope) => syncCommitments(scope, T0));
    const read = async () =>
      (await inSecond(readCommitments)).find((r) => r.sourceKey === `card:${open.id}`)!;
    const opened = await read();
    expect(opened.holder).toBe('booking');

    await setOwner('seat:sign_offs', 'booking', 2);
    expect(await inSecond((scope) => syncCommitments(scope, minutes(5)))).toMatchObject({ held: 1 });
    expect((await read()).holder).toBe('seat:sign_offs');

    // Once Ben has it, a later change of the job's owner does not take it from him.
    const ben = seeded.second.parties.operator;
    await inSecond((scope) =>
      acknowledgeCommitment(scope, { commitmentId: opened.id, by: partyActor(ben), at: minutes(6) }),
    );
    await setOwner('booking', 'seat:sign_offs', 3);
    expect(await inSecond((scope) => syncCommitments(scope, minutes(7)))).toMatchObject({ held: 0 });
    expect(await read()).toMatchObject({ holder: 'seat:sign_offs', holderPartyId: ben });
  });

  it('opens nothing for a note, which asks nothing of a person', async () => {
    const conversationId = seeded.first.conversationId;
    const note = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'lead_flag',
        context: {},
        key: `held:note:${randomUUID()}`,
        by: BY,
        at: T0,
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(1)));
    expect((await first(readCommitments)).map((r) => r.sourceKey)).not.toContain(`card:${note.id}`);
  });

  // HAO-2130 (review-drafts): a low-star review's card is about no job, conversation or home visit, so the
  // record takes no commitment for it, and the sweep still opens the others.
  it('opens nothing for a Google review’s card, and the sweep goes on to the cards after it', async () => {
    const [review] = await t.admin<{ id: string }>(
      'select id from google_reviews where business_id = $1 limit 1',
      [seeded.first.businessId],
    );
    const card = await first((scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'google_review_reply',
        context: { googleReviewId: review!.id },
        googleReviewId: review!.id,
        key: `held:google_review:${randomUUID()}`,
        by: BY,
        at: T0,
      }),
    );
    const job = await first((scope) =>
      raiseException(scope, {
        jobId: seeded.first.jobId,
        kind: 'held',
        reason: 'lead_flag_x',
        context: {},
        key: `held:after-review:${randomUUID()}`,
        by: BY,
        at: minutes(1),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(2)));
    const sources = (await first(readCommitments)).map((r) => r.sourceKey);
    expect(sources).not.toContain(`card:${card.id}`);
    expect(sources).toContain(`card:${job.id}`);
  });

  it('a call card is a callback due when the card says, and keeps that time as a review target', async () => {
    const conversationId = seeded.second.conversationId;
    const due = minutes(30);
    const card = await withBusiness(t.db, seeded.second, (scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'call_task',
        context: { callTask: { dueAt: due.toISOString(), outOfHours: false, mediaCount: 0, formFields: [] } },
        key: exceptionKey.callTask(conversationId),
        by: BY,
        at: T0,
      }),
    );
    await withBusiness(t.db, seeded.second, (scope) => syncCommitments(scope, T0));
    const row = (await withBusiness(t.db, seeded.second, readCommitments)).find(
      (r) => r.sourceKey === `card:${card.id}`,
    )!;
    expect(row).toMatchObject({
      kind: 'callback',
      nextActionId: 'call_back',
      originalDueAt: due,
      dueAt: due,
      dueBasis: 'review_target',
    });
  });

  it('opens one commitment when two sweeps reach the same source together', async () => {
    const input = base();
    const both = await Promise.all([
      withBusiness(t.db, seeded.first, (scope) => openCommitment(scope, input)),
      withBusiness(t.db, seeded.first, (scope) => openCommitment(scope, input)),
    ]);
    expect(both[0].commitmentId).toBe(both[1].commitmentId);
    expect(both.filter((r) => r.opened)).toHaveLength(1);
  });

  it('lets each new holder say yes once, and a person who took it is never handed over automatically', async () => {
    const { commitmentId } = await first((scope) => openCommitment(scope, base()));
    const yes = (at: Date) =>
      first((scope) =>
        acknowledgeCommitment(scope, {
          commitmentId,
          by: systemActor('seat_calls'),
          at,
        }),
      );
    expect(await yes(minutes(1))).toEqual({ acknowledged: true });
    await first((scope) =>
      holdCommitment(scope, { commitmentId, holder: 'seat:complaints', at: minutes(2) }),
    );
    expect(await yes(minutes(3))).toEqual({ acknowledged: true });
    // The seat that handed it on takes it back in the same clock tick and says yes again.
    await first((scope) => holdCommitment(scope, { commitmentId, holder: 'seat:calls', at: minutes(3) }));
    expect(await yes(minutes(3))).toEqual({ acknowledged: true });
    const ben = seeded.first.parties.operator;
    await first((scope) =>
      holdCommitment(scope, { commitmentId, holder: 'seat:calls', holderPartyId: ben, at: minutes(4) }),
    );
    expect(
      await first((scope) =>
        holdCommitment(scope, { commitmentId, holder: 'seat:outreach', automatic: true, at: minutes(5) }),
      ),
    ).toEqual({ held: false });
  });

  it('opens and closes the commitment of a card raised and resolved between two sweeps', async () => {
    const jobId = seeded.first.jobId;
    const from = { activeFrom: minutes(0) };
    await first((scope) => syncCommitments(scope, minutes(1), from));
    const key = `held:between:${randomUUID()}`;
    const card = await first((scope) =>
      raiseException(scope, {
        jobId,
        kind: 'held',
        reason: 'lead_flag_x',
        context: {},
        key,
        by: BY,
        at: minutes(2),
      }),
    );
    await first((scope) =>
      resolveException(scope, {
        key,
        resolution: 'cleared',
        by: BY,
        at: minutes(3),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(4), from));
    const row = (await first(readCommitments)).find((r) => r.sourceKey === `card:${card.id}`)!;
    expect(row).toMatchObject({
      state: 'closed',
      closingEvidence: `card:${card.id}:resolved:cleared`,
    });
  });

  it('closes a card that resolved after the record began however late the sweep first sees it, and leaves cards closed before', async () => {
    const raiseAndResolve = (at: Date, afterMs = 60_000) => {
      const key = `held:late:${randomUUID()}`;
      return first(async (scope) => {
        const card = await raiseException(scope, {
          jobId: seeded.first.jobId,
          kind: 'held',
          reason: 'lead_flag_x',
          context: {},
          key,
          by: BY,
          at,
        });
        await resolveException(scope, {
          key,
          resolution: 'cleared',
          by: BY,
          at: new Date(at.getTime() + afterMs),
        });
        return card;
      });
    };
    const before = await raiseAndResolve(new Date(COMMITMENTS_ACTIVE_FROM.getTime() - 86_400_000));
    const after = await raiseAndResolve(new Date(COMMITMENTS_ACTIVE_FROM.getTime() + 3_600_000));
    // Open when the record began, resolved an hour after it: a standing card the sweep never saw.
    const straddling = await raiseAndResolve(
      new Date(COMMITMENTS_ACTIVE_FROM.getTime() - 86_400_000),
      86_400_000 + 3_600_000,
    );
    const weeksLater = new Date(COMMITMENTS_ACTIVE_FROM.getTime() + 45 * 86_400_000);
    await first((scope) => syncCommitments(scope, weeksLater));
    const rows = await first(readCommitments);
    expect(rows.find((r) => r.sourceKey === `card:${after.id}`)).toMatchObject({ state: 'closed' });
    expect(rows.find((r) => r.sourceKey === `card:${straddling.id}`)).toMatchObject({ state: 'closed' });
    expect(rows.find((r) => r.sourceKey === `card:${before.id}`)).toBeUndefined();
  });

  it('keeps the first booking’s commitment when the booking and its replacement both finish between sweeps', async () => {
    const conversationId = seeded.first.conversationId;
    const from = { activeFrom: minutes(0) };
    const bookedKey = `callback:${conversationId}:${randomUUID()}`;
    const booked = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: slot(60),
        key: bookedKey,
        by: BY,
        at: minutes(1),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(2), from));
    const original = (await first(readCommitments)).find((r) => r.sourceKey === `card:${booked.id}`)!;
    // The call is missed: the booking closes as the replacement is raised, and the replacement closes too, before any sweep.
    const replacementKey = `call_back_now:${conversationId}:${randomUUID()}`;
    const replacement = await first(async (scope) => {
      const raised = await raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'call_back_now',
        context: { ...slot(75), replaces: booked.id },
        key: replacementKey,
        by: BY,
        at: minutes(61),
      });
      await resolveException(scope, { key: bookedKey, resolution: 'cleared', by: BY, at: minutes(61) });
      await resolveException(scope, { key: replacementKey, resolution: 'cleared', by: BY, at: minutes(70) });
      return raised;
    });
    await first((scope) => syncCommitments(scope, minutes(71), from));
    const mine = (await first(readCommitments)).filter((r) => r.conversationId === conversationId);
    expect(mine.map((r) => r.id)).toContain(original.id);
    const kept = mine.find((r) => r.id === original.id)!;
    expect(kept).toMatchObject({
      state: 'closed',
      dueAt: minutes(60),
      dueBasis: 'agreed',
      closingEvidence: `card:${replacement.id}:resolved:cleared`,
    });
    expect(mine.filter((r) => r.sourceKey === `card:${booked.id}`)).toHaveLength(0);
  });

  it('keeps one commitment, its agreed time and holder when a missed callback booking is replaced', async () => {
    const conversationId = seeded.first.conversationId;
    const startsAt = minutes(30);
    const bookedKey = `callback:${conversationId}:${randomUUID()}`;
    const booked = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: { callback: { startsAt: startsAt.toISOString(), endsAt: minutes(60).toISOString() } },
        key: bookedKey,
        by: BY,
        at: minutes(1),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(2)));
    const before = (await first(readCommitments)).find((r) => r.sourceKey === `card:${booked.id}`)!;
    const missedAt = minutes(31);
    const next = await first(async (scope) => {
      const raised = await raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'call_back_now',
        context: { replaces: booked.id },
        key: `call_back_now:${randomUUID()}`,
        urgency: 95,
        by: BY,
        at: missedAt,
      });
      await resolveException(scope, { key: bookedKey, resolution: 'cleared', by: BY, at: missedAt });
      return raised;
    });
    await first((scope) => syncCommitments(scope, minutes(32)));
    const rows = (await first(readCommitments)).filter((r) => r.conversationId === conversationId);
    const live = rows.filter((r) => r.state !== 'closed');
    expect(live.map((r) => r.id)).toEqual([before.id]);
    expect(live[0]).toMatchObject({
      sourceKey: `card:${next.id}`,
      originalDueAt: startsAt,
      dueAt: startsAt,
      holder: before.holder,
    });
  });

  // Source: HAO-1780's review: overlapping sweeps leave one commitment for a missed callback, and a
  // sweep that read the booking before the replacement existed never takes the commitment back to it.
  it('keeps one commitment for a missed callback when sweeps overlap or one is stale', async () => {
    const conversationId = seeded.first.conversationId;
    const bookedKey = `callback:${conversationId}:${randomUUID()}`;
    const booked = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: slot(90),
        key: bookedKey,
        by: BY,
        at: minutes(1),
      }),
    );
    const replacement = await first(async (scope) => {
      const raised = await raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'call_back_now',
        context: { ...slot(95), replaces: booked.id },
        key: `call_back_now:${conversationId}:${randomUUID()}`,
        urgency: 95,
        by: BY,
        at: minutes(91),
      });
      await resolveException(scope, { key: bookedKey, resolution: 'cleared', by: BY, at: minutes(91) });
      return raised;
    });
    const mine = async () =>
      (await first(readCommitments)).filter(
        (r) => r.callbackKey === `callback:${booked.id}` && r.state !== 'closed',
      );
    await Promise.all([
      first((scope) => syncCommitments(scope, minutes(92))),
      first((scope) => syncCommitments(scope, minutes(93))),
      first((scope) => syncCommitments(scope, minutes(94))),
    ]);
    const [kept] = await mine();
    expect(await mine()).toHaveLength(1);
    expect(kept).toMatchObject({
      sourceKey: `card:${replacement.id}`,
      dueAt: minutes(90),
      dueBasis: 'agreed',
    });
    // The stale sweep folds the booking, as one that read it before the replacement existed would.
    await first((scope) =>
      openCommitment(scope, {
        ...base(),
        kind: 'callback',
        callbackKey: `callback:${booked.id}`,
        sourceKey: `card:${booked.id}`,
      }),
    );
    expect((await mine()).map((r) => r.id)).toEqual([kept!.id]);
    expect((await mine())[0]!.sourceKey).toBe(`card:${replacement.id}`);
  });

  // Source: HAO-1780's review: a sweep that read the booking before the replacement existed folds it
  // after the source has moved, and the source stays on the replacement.
  it('folds a stale read of the booking without moving the source back from the replacement', async () => {
    const conversationId = seeded.first.conversationId;
    const bookedKey = `callback:${conversationId}:${randomUUID()}`;
    const booked = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: slot(120),
        key: bookedKey,
        by: BY,
        at: minutes(1),
      }),
    );
    const stale = (
      await first((scope) =>
        scope.tx
          .select()
          .from(schema.exceptions)
          .where(
            and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, booked.id)),
          ),
      )
    )[0]!;
    const replacement = await first(async (scope) => {
      const raised = await raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'call_back_now',
        context: { ...slot(125), replaces: booked.id },
        key: `call_back_now:${conversationId}:${randomUUID()}`,
        urgency: 95,
        by: BY,
        at: minutes(121),
      });
      await resolveException(scope, { key: bookedKey, resolution: 'cleared', by: BY, at: minutes(121) });
      return raised;
    });
    await first((scope) => syncCommitments(scope, minutes(122)));
    const live = () =>
      first(readCommitments).then((rows) => rows.filter((r) => r.callbackKey === `callback:${booked.id}`));
    const [kept] = await live();
    expect(kept!.sourceKey).toBe(`card:${replacement.id}`);
    await first((scope) => foldCard(scope, stale, minutes(123), { opened: 0, held: 0, closed: 0 }));
    const after = await live();
    expect(after.map((r) => r.id)).toEqual([kept!.id]);
    expect(after[0]!.sourceKey).toBe(`card:${replacement.id}`);
  });

  it('brings a reassigned card into its commitment, and a revised next step and subject with it', async () => {
    const jobId = seeded.first.jobId;
    const key = `held:drift:${randomUUID()}`;
    const card = await first((scope) =>
      raiseException(scope, {
        jobId,
        kind: 'held',
        reason: 'lead_flag_x',
        context: {},
        key,
        by: BY,
        at: minutes(1),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(2)));
    await first((scope) => reassignException(scope, { key, to: 'founder', by: BY, at: minutes(3) }));
    await first((scope) => syncCommitments(scope, minutes(4)));
    const row = (await first(readCommitments)).find((r) => r.sourceKey === `card:${card.id}`)!;
    expect(row.accountableRole).toBe('owner');
    const otherJob =
      seeded.first.parties.contractor &&
      (
        await t.admin<{ id: string }>(`select id from jobs where business_id = $1 and id <> $2 limit 1`, [
          seeded.first.businessId,
          jobId,
        ])
      )[0]?.id;
    expect(
      await first((scope) =>
        reviseCommitment(scope, {
          commitmentId: row.id,
          nextAction: 'review_quote',
          ...(otherJob ? { jobId: otherJob } : {}),
          at: minutes(5),
        }),
      ),
    ).toEqual({ revised: true });
    const [moved] = (await first(readCommitments)).filter((r) => r.id === row.id);
    expect(moved).toMatchObject({ nextActionId: 'review_quote', ...(otherJob ? { jobId: otherJob } : {}) });
  });

  it('closes the commitment of a card that was raised before the record knew it and resolved after', async () => {
    const key = `held:old:${randomUUID()}`;
    const card = await first((scope) =>
      raiseException(scope, {
        jobId: seeded.first.jobId,
        kind: 'held',
        reason: 'lead_flag_x',
        context: {},
        key,
        by: BY,
        at: minutes(0),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(5)));
    await first((scope) => resolveException(scope, { key, resolution: 'cleared', by: BY, at: minutes(10) }));
    await first((scope) => syncCommitments(scope, minutes(11)));
    expect((await first(readCommitments)).find((r) => r.sourceKey === `card:${card.id}`)).toMatchObject({
      state: 'closed',
      closingEvidence: `card:${card.id}:resolved:cleared`,
    });
  });

  it("opens a commitment of its own, at its own agreed time, when a customer's better time replaces a booking", async () => {
    const conversationId = seeded.first.conversationId;
    const earlierKey = `callback:${conversationId}:${randomUUID()}`;
    const earlier = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: slot(120),
        key: earlierKey,
        by: BY,
        at: minutes(1),
      }),
    );
    await first((scope) => syncCommitments(scope, minutes(2)));
    const later = await first(async (scope) => {
      const raised = await raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: slot(180),
        key: `callback:${conversationId}:${randomUUID()}`,
        by: BY,
        at: minutes(3),
      });
      await resolveException(scope, { key: earlierKey, resolution: 'cleared', by: BY, at: minutes(3) });
      return raised;
    });
    await first((scope) => syncCommitments(scope, minutes(4)));
    const rows = await first(readCommitments);
    expect(rows.find((r) => r.sourceKey === `card:${earlier.id}`)).toMatchObject({ state: 'closed' });
    expect(rows.find((r) => r.sourceKey === `card:${later.id}`)).toMatchObject({
      state: 'open',
      dueAt: minutes(180),
      dueBasis: 'agreed',
    });
  });
});
