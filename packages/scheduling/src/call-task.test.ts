/**
 * Ben's call to a new lead (PRD.md requirements 5 and 8; WORK-PACKAGES.md WP2): due 15 working
 * minutes after the lead came in; out of hours or on a bank holiday, 15 minutes into the next working
 * morning; the business may set the target; one open task per conversation.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTestSetting } from '@handy-os/comms/testing';
import { exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, raiseException, resolveException } from '@handy-os/desk';
import { CALL_TASK_URGENCY, callHoursReopen, callTaskDue, outOfCallHours, raiseCallTask } from './call-task';

const at = (iso: string) => new Date(iso);

describe('when Ben’s call to a new lead is due', () => {
  it('is 15 minutes on inside working hours (a weekday, 08:00 to 18:00 UK time)', () => {
    // Tuesday 6 October 2026, 10:00 BST.
    expect(callTaskDue(at('2026-10-06T09:00:00Z'), 15).toISOString()).toBe('2026-10-06T09:15:00.000Z');
    expect(outOfCallHours(at('2026-10-06T09:00:00Z'))).toBe(false);
  });

  it('runs on into the next working morning when the lead comes in near the close', () => {
    // Tuesday 17:50 BST: ten minutes today, five tomorrow from 08:00 BST.
    expect(callTaskDue(at('2026-10-06T16:50:00Z'), 15).toISOString()).toBe('2026-10-07T07:05:00.000Z');
  });

  it('is 15 minutes into the next working morning out of hours: the evening, the night, the weekend', () => {
    expect(outOfCallHours(at('2026-10-06T19:30:00Z'))).toBe(true);
    // Tuesday 20:30 BST → Wednesday 08:15 BST.
    expect(callTaskDue(at('2026-10-06T19:30:00Z'), 15).toISOString()).toBe('2026-10-07T07:15:00.000Z');
    // Saturday 10 October 11:00 BST → Monday 12 October 08:15 BST.
    expect(outOfCallHours(at('2026-10-10T10:00:00Z'))).toBe(true);
    expect(callTaskDue(at('2026-10-10T10:00:00Z'), 15).toISOString()).toBe('2026-10-12T07:15:00.000Z');
  });

  it('skips holidays when working minutes cross closing time', () => {
    expect(callTaskDue(at('2026-12-24T17:50:00Z'), 15).toISOString()).toBe('2026-12-29T08:05:00.000Z');
    expect(callTaskDue(at('2026-12-24T17:50:00Z'), 10).toISOString()).toBe('2026-12-29T08:00:00.000Z');
  });

  it('skips an England bank holiday', () => {
    // Christmas Eve 2026 is a Thursday at 18:30 GMT; Christmas Day and Boxing Day (substitute Monday
    // 28 December) are holidays, so the call is due Tuesday 29 December at 08:15.
    expect(outOfCallHours(at('2026-12-25T10:00:00Z'))).toBe(true);
    expect(callTaskDue(at('2026-12-24T18:30:00Z'), 15).toISOString()).toBe('2026-12-29T08:15:00.000Z');
  });
});

describe('the call task on Ben’s list', () => {
  let t: TestDatabase;
  let business: SeededBusiness;
  let other: SeededBusiness;
  beforeAll(async () => {
    t = await createTestDatabase();
    ({ first: business, second: other } = await seedTestBusinesses(t.db));
    // The task on every new lead is off by default (the founder’s decision of 18 Nov 2026); these tests switch it back on.
    for (const seeded of [business, other]) await setTestSetting(t.db, seeded, 'call.task_on_new_lead', true);
  });
  afterAll(() => t.close());

  it('raises no call task unless the business switches call tasks on (the founder’s decision of 18 Nov 2026)', async () => {
    await setTestSetting(t.db, business, 'call.task_on_new_lead', false);
    const conversationId = await conversation();
    const raised = await withBusiness(t.db, business, (scope) =>
      raiseCallTask(scope, {
        conversationId,
        jobId: null,
        mediaCount: 0,
        at: new Date('2026-10-05T09:00:00Z'),
      }),
    );
    expect(raised).toBeNull();
    expect(
      (await withBusiness(t.db, business, listOpenExceptions)).filter((row) => row.reason === 'call_task'),
    ).toEqual([]);
    await setTestSetting(t.db, business, 'call.task_on_new_lead', true);
  });

  const conversation = async () => {
    const [row] = await t.admin<{ id: string }>(
      'select id from conversations where business_id = $1 limit 1',
      [business.businessId],
    );
    return row!.id;
  };

  it.each([false, true])(
    'supersedes callback cards when raising a task, existing task=%s',
    async (existing) => {
      const conversationId = await conversation();
      const by = systemActor('test');
      const key = exceptionKey.callTask(conversationId);
      await withBusiness(t.db, business, async (scope) => {
        await resolveException(scope, { key, resolution: 'cleared', by });
        const input = {
          conversationId,
          jobId: business.jobId,
          firstTurnId: randomUUID(),
          mediaCount: 0,
          at: at('2026-10-06T09:00:00Z'),
          by,
        };
        if (existing) await raiseCallTask(scope, input);
        for (let i = 0; i < 2; i++)
          await raiseException(scope, {
            kind: 'held',
            reason: 'call_back_now',
            key: `call_back_now:${randomUUID()}`,
            conversationId,
            jobId: business.jobId,
            context: {},
            by,
          });
        await raiseCallTask(scope, input);
        const cards = (await listOpenExceptions(scope)).filter(
          (card) => card.conversationId === conversationId,
        );
        expect(cards.filter((card) => card.reason === 'call_back_now')).toHaveLength(0);
        expect(cards.filter((card) => card.reason === 'call_task')).toHaveLength(1);
        await resolveException(scope, { key, resolution: 'cleared', by });
      });
    },
  );

  it('carries when it is due, whether it came in out of hours, the opening message, its media count and the form’s field names, once per conversation', async () => {
    const conversationId = await conversation();
    const firstTurnId = randomUUID();
    const raise = (when: Date) =>
      withBusiness(t.db, business, (scope) =>
        raiseCallTask(scope, {
          conversationId,
          jobId: business.jobId,
          firstTurnId,
          turnIds: [firstTurnId],
          mediaCount: 2,
          formFields: ['name', 'phone', 'postcode', 'message', 'Not A Field'],
          at: when,
          by: systemActor('test'),
        }),
      );
    expect(await raise(at('2026-10-06T19:30:00Z'))).toEqual({
      dueAt: at('2026-10-07T07:15:00Z'),
      outOfHours: true,
    });
    await raise(at('2026-10-06T19:40:00Z'));
    const open = (await withBusiness(t.db, business, listOpenExceptions)).filter(
      (row) => row.key === exceptionKey.callTask(conversationId),
    );
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      kind: 'held',
      reason: 'call_task',
      urgency: CALL_TASK_URGENCY.morning,
      context: {
        callTask: {
          dueAt: '2026-10-07T07:15:00.000Z',
          outOfHours: true,
          firstTurnId,
          turnIds: [firstTurnId],
          mediaCount: 2,
          formFields: ['name', 'phone', 'postcode', 'message'],
        },
      },
    });
  });

  it('never recreates a resolved task for the same lead, while allowing a new lead', async () => {
    const conversationId = await conversation();
    const key = exceptionKey.callTask(conversationId);
    const by = systemActor('test');
    const firstTurnId = randomUUID();
    const secondTurnId = randomUUID();
    const raise = (input: { firstTurnId?: string; turnIds?: string[]; at: Date }) =>
      withBusiness(t.db, business, (scope) =>
        raiseCallTask(scope, { conversationId, jobId: null, mediaCount: 0, ...input }),
      );
    const resolve = () =>
      withBusiness(t.db, business, (scope) => resolveException(scope, { key, resolution: 'cleared', by }));
    await resolve();
    const original = await raise({
      firstTurnId,
      turnIds: [firstTurnId, secondTurnId],
      at: at('2026-10-06T09:00:00Z'),
    });
    await resolve();
    const rows = () =>
      t.admin(
        'select id, context, resolved_at from exceptions where business_id=$1 and conversation_id=$2 and reason=$3 order by raised_at, id',
        [business.businessId, conversationId, 'call_task'],
      );
    const before = await rows();
    expect(await raise({ firstTurnId, at: at('2026-10-10T10:00:00Z') })).toEqual(original);
    expect(await raise({ turnIds: [secondTurnId], at: at('2026-10-10T10:00:00Z') })).toEqual(original);
    expect(await rows()).toEqual(before);
    expect(
      (await withBusiness(t.db, business, listOpenExceptions)).filter((item) => item.key === key),
    ).toEqual([]);
    await raise({ firstTurnId: randomUUID(), at: at('2026-10-07T09:00:00Z') });
    expect((await rows()).length).toBe(before.length + 1);
    expect(
      (await withBusiness(t.db, business, listOpenExceptions)).filter((item) => item.key === key),
    ).toHaveLength(1);
  });

  it('retains every coalesced lead and burst turn after the task is resolved', async () => {
    const conversationId = await conversation();
    const key = exceptionKey.callTask(conversationId);
    const resolve = () =>
      withBusiness(t.db, business, (scope) =>
        resolveException(scope, { key, resolution: 'cleared', by: systemActor('test') }),
      );
    await resolve();
    const first = randomUUID();
    const second = randomUUID();
    const photo = randomUUID();
    const raise = (firstTurnId: string, turnIds: string[] = []) =>
      withBusiness(t.db, business, (scope) =>
        raiseCallTask(scope, {
          conversationId,
          jobId: null,
          firstTurnId,
          turnIds,
          mediaCount: 0,
          at: at('2026-10-06T09:00:00Z'),
        }),
      );
    const original = await raise(first);
    expect(await raise(second)).toEqual(original);
    expect(await raise(second, [second, photo])).toEqual(original);
    const open = (await withBusiness(t.db, business, listOpenExceptions)).filter((row) => row.key === key);
    expect(open).toHaveLength(1);
    expect(open[0]!.context).toMatchObject({
      callTask: { firstTurnId: first, turnIds: [first, second, photo] },
    });
    await resolve();
    const rows = () =>
      t.admin(
        'select id, context, resolved_at from exceptions where business_id=$1 and conversation_id=$2 order by id',
        [business.businessId, conversationId],
      );
    const before = await rows();
    expect(await raise(second)).toEqual(original);
    expect(await raise(photo)).toEqual(original);
    expect(await rows()).toEqual(before);
    expect((await withBusiness(t.db, business, listOpenExceptions)).filter((row) => row.key === key)).toEqual(
      [],
    );
  });

  it('adds callback metadata and turns to an existing empty-context task', async () => {
    const conversationId = await conversation();
    const key = exceptionKey.callTask(conversationId);
    const by = systemActor('test');
    const firstTurnId = randomUUID();
    const photo = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      await resolveException(scope, { key, resolution: 'cleared', by });
      const existing = await raiseException(scope, {
        kind: 'held',
        reason: 'call_task',
        key,
        conversationId,
        jobId: null,
        context: {},
        by,
      });
      const due = await raiseCallTask(scope, {
        conversationId,
        jobId: null,
        firstTurnId,
        turnIds: [firstTurnId, photo],
        mediaCount: 1,
        formFields: ['message'],
        at: at('2026-10-06T09:00:00Z'),
      });
      expect(due).toEqual({ dueAt: at('2026-10-06T09:15:00Z'), outOfHours: false });
      const open = (await listOpenExceptions(scope)).filter((row) => row.key === key);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({
        id: existing.id,
        context: {
          callTask: {
            firstTurnId,
            turnIds: [firstTurnId, photo],
            mediaCount: 1,
            formFields: ['message'],
            dueAt: '2026-10-06T09:15:00.000Z',
            outOfHours: false,
          },
        },
      });
    });
  });

  it('takes the business’s own target in working minutes (call.callback_target_minutes)', async () => {
    await setTestSetting(t.db, other, 'call.callback_target_minutes', 30);
    const [row] = await t.admin<{ id: string }>(
      'select id from conversations where business_id = $1 limit 1',
      [other.businessId],
    );
    const due = await withBusiness(t.db, other, (scope) =>
      raiseCallTask(scope, {
        conversationId: row!.id,
        jobId: null,
        mediaCount: 0,
        at: at('2026-10-06T09:00:00Z'),
      }),
    );
    expect(due).toEqual({ dueAt: at('2026-10-06T09:30:00Z'), outOfHours: false });
  });
});

describe('when call hours reopen, for the closed line', () => {
  const at = (iso: string) => new Date(iso);
  it('is the next working morning, named by its day only when it is not tomorrow', () => {
    // Tuesday 21:00 UK time: Wednesday 08:00, said as "from 8am".
    expect(callHoursReopen(at('2026-10-13T20:00:00Z'))).toEqual({
      at: at('2026-10-14T07:00:00Z'),
      hour: 8,
      weekday: null,
    });
    // Saturday 02:30: Monday.
    expect(callHoursReopen(at('2026-10-17T01:30:00Z'))).toMatchObject({ hour: 8, weekday: 1 });
    // Monday 05:00 in winter time: this morning.
    expect(callHoursReopen(at('2026-10-26T05:00:00Z'))).toEqual({
      at: at('2026-10-26T08:00:00Z'),
      hour: 8,
      weekday: null,
    });
    // Christmas Eve evening: past Christmas Day and the Boxing Day holiday, to Tuesday.
    expect(callHoursReopen(at('2026-12-24T20:00:00Z'))).toMatchObject({
      at: at('2026-12-29T08:00:00Z'),
      weekday: 2,
    });
  });
});
