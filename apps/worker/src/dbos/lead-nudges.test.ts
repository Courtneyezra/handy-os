/**
 * The nudge schedule on a private real PostgreSQL (WORK-PACKAGES.md WP3): the nudges of a schedule
 * run in order, each once; a reply stops the rest; the same agent message cannot start a second
 * schedule; a worker that restarts during a wait resumes it and sends the next nudge exactly once;
 * stopping a schedule that does not exist does nothing. The working-hours count is a pure function,
 * tested at fixed instants either side of the October clock change.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realPostgres, type RealPostgres } from '@handy-os/db/testing';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Pool } from 'pg';
import {
  leadNudgesWorkflowId,
  registerLeadNudges,
  workingHoursDelayMs,
  type LeadNudgeDue,
  type LeadNudges,
  type LeadNudgesDeps,
  type LeadNudgesInput,
} from './lead-nudges';
import { configureDbos, launchDbos, shutdownDbos } from './runtime';

vi.setConfig({ testTimeout: 120_000 });

let t: RealPostgres;
/** The runtime's own pool, as the worker gives it one (openSystemPool). */
let system: Pool;
const systemDisconnected: Promise<void>[] = [];
let nudges: LeadNudges;

/** Every nudge run, as `<fromTurnId>:<nudge>`, in the order `due` ran them. */
const ran: string[] = [];
/** Messages whose nudges `due` declines. */
const declined = new Set<string>();
const due = async ({ fromTurnId, nudge }: LeadNudgeDue) => {
  ran.push(`${fromTurnId}:${nudge}`);
  return declined.has(fromTurnId) ? ('skipped' as const) : ('sent' as const);
};
/** A minute is 2ms here: a 5-minute nudge is due 10ms on, a 2000-minute one 4s on. */
const deps: LeadNudgesDeps = { due, minuteMs: 2 };

const configure = () => configureDbos({ pool: system, name: 'handy-worker-test', logLevel: 'error' });
const BUSINESS = randomUUID();

beforeAll(async () => {
  t = await realPostgres('handy_dbos_nudges');
  system = new Pool({ connectionString: t.url, max: 5 });
  system.on('connect', (client) => {
    // DBOS removes the notification client's listeners when it releases it.
    systemDisconnected.push(new Promise<void>((resolve) => client.connection.once('end', resolve)));
  });
  configure();
  nudges = registerLeadNudges(deps);
  await launchDbos();
}, 180_000);
afterAll(async () => {
  await shutdownDbos();
  await system.end();
  // Pool.end() can resolve before its clients' sockets have closed.
  await Promise.all(systemDisconnected);
  await t.close();
});

const schedule = (...afterMinutes: number[]): LeadNudgesInput => ({
  businessId: BUSINESS,
  caseFileId: randomUUID(),
  fromTurnId: randomUUID(),
  sentAt: new Date().toISOString(),
  nudges: afterMinutes.map((m) => ({ afterMinutes: m, workingHoursOnly: false })),
});
const ranFor = (input: LeadNudgesInput) =>
  ran.filter((r) => r.startsWith(`${input.fromTurnId}:`)).map((r) => Number(r.split(':')[1]));
const idOf = (input: LeadNudgesInput) =>
  leadNudgesWorkflowId(input.businessId, input.caseFileId, input.fromTurnId);
const workflowStatus = async (id: string) =>
  (
    await t.admin<{ status: string }>('select status from dbos.workflow_status where workflow_uuid = $1', [
      id,
    ])
  )[0]?.status;

describe('lead.nudges', () => {
  it('runs each nudge of the schedule once, in order', async () => {
    const input = schedule(5, 5);
    const result = await (await nudges.start(input)).getResult();
    expect(result).toEqual({ outcome: 'finished', sent: 2 });
    expect(ranFor(input)).toEqual([1, 2]);
    expect(
      (await DBOS.listWorkflowSteps(idOf(input)))
        ?.map((s) => s.name)
        .filter((name) => name.startsWith('nudge:')),
    ).toEqual(['nudge:1', 'nudge:2']);
    // The schedule has finished: a late stop finds nothing to stop.
    await expect(
      nudges.cancel(input.businessId, input.caseFileId, input.fromTurnId, 'reply'),
    ).resolves.toBeUndefined();
  });

  it('resumes after an approved nudge without repeating it or renumbering the next step', async () => {
    const input = { ...schedule(2000, 5), afterNudge: 1 };
    const result = await (await nudges.start(input)).getResult();
    expect(result).toEqual({ outcome: 'finished', sent: 1 });
    expect(ranFor(input)).toEqual([2]);
    expect((await DBOS.listWorkflowSteps(idOf(input)))?.map((step) => step.name)).toContain('nudge:2');
  });

  it('stops at a reply: the nudges after it are not sent', async () => {
    const input = schedule(5, 2000);
    const handle = await nudges.start(input);
    await vi.waitFor(() => expect(ranFor(input)).toEqual([1]), { timeout: 30_000 });
    await nudges.cancel(input.businessId, input.caseFileId, input.fromTurnId, 'reply');
    expect(await handle.getResult()).toEqual({ outcome: 'cancelled', reason: 'reply', after: 1 });
    expect(ranFor(input)).toEqual([1]);
  });

  it('stops before the first nudge when the case closes first', async () => {
    const input = schedule(2000);
    const handle = await nudges.start(input);
    await nudges.cancel(input.businessId, input.caseFileId, input.fromTurnId, 'closed');
    expect(await handle.getResult()).toEqual({ outcome: 'cancelled', reason: 'closed', after: 0 });
    expect(ranFor(input)).toEqual([]);
  });

  it('ends the schedule when a nudge is declined', async () => {
    const input = schedule(5, 5);
    declined.add(input.fromTurnId);
    expect(await (await nudges.start(input)).getResult()).toEqual({ outcome: 'skipped', at: 1 });
    expect(ranFor(input)).toEqual([1]);
  });

  it('starts one schedule per agent message: the second start is the first', async () => {
    const input = schedule(5);
    const first = await nudges.start(input);
    const second = await nudges.start(input);
    expect(second.workflowID).toBe(first.workflowID);
    expect(await first.getResult()).toEqual({ outcome: 'finished', sent: 1 });
    expect(await second.getResult()).toEqual({ outcome: 'finished', sent: 1 });
    expect(ranFor(input)).toEqual([1]);
  });

  it('resumes a wait after a worker restart and sends the next nudge exactly once', async () => {
    const input = schedule(5, 2000);
    await nudges.start(input);
    try {
      // The callback runs before its step is checkpointed. Wait for the second recv's
      // durable timeout instead, so shutdown cannot race with entering that recv.
      await vi.waitFor(
        async () => {
          const steps = await DBOS.listWorkflowSteps(idOf(input));
          const firstNudge = steps?.find((step) => step.name === 'nudge:1');
          expect(firstNudge).toBeDefined();
          // The first 10ms deadline may already have elapsed when recv starts,
          // in which case DBOS has no first sleep to record.
          expect(
            steps?.some((step) => step.name === 'DBOS.sleep' && step.functionID > firstNudge!.functionID),
          ).toBe(true);
          expect(ranFor(input)).toEqual([1]);
        },
        { timeout: 30_000 },
      );

      await shutdownDbos();
      expect(await workflowStatus(idOf(input))).toBe('PENDING');
    } finally {
      // Restore the shared runtime even if the interrupted-workflow assertion fails.
      if (!DBOS.isInitialized()) {
        configure();
        await launchDbos();
      }
    }

    // Recovery resumes the wait at the deadline it recorded.
    expect(await nudges.handle(input.businessId, input.caseFileId, input.fromTurnId).getResult()).toEqual({
      outcome: 'finished',
      sent: 2,
    });
    expect(ranFor(input)).toEqual([1, 2]);
    expect(await workflowStatus(idOf(input))).toBe('SUCCESS');
  });

  it('defers recovered working-hours work until the next opening', async () => {
    const input = schedule(5);
    input.sentAt = '2026-10-16T15:00:00Z';
    input.nudges[0]!.workingHoursOnly = true;
    let attempts = 0;
    deps.now = () => new Date(attempts < 2 ? '2026-10-23T22:00:00Z' : '2026-10-26T08:00:00Z');
    deps.onStep = async () => {
      attempts++;
    };
    try {
      const handle = await nudges.start(input);
      await vi.waitFor(() => expect(attempts).toBe(1), { timeout: 30_000 });
      expect(ranFor(input)).toEqual([]);
      expect(await handle.getResult()).toEqual({ outcome: 'finished', sent: 1 });
      expect(attempts).toBe(2);
      expect(ranFor(input)).toEqual([1]);
    } finally {
      delete deps.now;
      delete deps.onStep;
    }
  });

  it('treats a stop for a schedule that does not exist as nothing to do', async () => {
    await expect(nudges.cancel(BUSINESS, randomUUID(), randomUUID(), 'held')).resolves.toBeUndefined();
  });
});

describe('workingHoursDelayMs', () => {
  const HOUR = 3_600_000;
  const MINUTE = 60_000;
  // British Summer Time ends at 02:00 on Sunday 25 October 2026.
  const at = (iso: string) => new Date(iso);

  it('counts plain minutes inside 8 AM to 8 PM', () => {
    expect(workingHoursDelayMs(at('2026-10-19T09:00:00Z'), 30)).toBe(30 * MINUTE); // Mon 10:00 BST
    expect(workingHoursDelayMs(at('2026-10-19T09:00:30Z'), 30)).toBe(30 * MINUTE);
  });

  it('carries the rest over to the next morning', () => {
    // Mon 19:30 BST + 60: 30 on Monday, 30 from Tuesday 08:00, so Tuesday 08:30 BST.
    expect(workingHoursDelayMs(at('2026-10-19T18:30:00Z'), 60)).toBe(13 * HOUR);
  });

  it('sends a nudge due at closing at the next opening', () => {
    // Mon 19:00 BST + 60 falls at 20:00; it goes at Tuesday 08:00 BST.
    expect(workingHoursDelayMs(at('2026-10-19T18:00:00Z'), 60)).toBe(13 * HOUR);
  });

  // A review of the follow-ups: the desk answers every day, so a reminder's wait counts the weekend too.
  it('counts the weekend, and the clock change', () => {
    // A question on Friday at 16:52 BST + 240: 188 on Friday, 52 from Saturday 08:00, so 08:52 BST.
    expect(workingHoursDelayMs(at('2026-10-23T15:52:00Z'), 240)).toBe(16 * HOUR);
    // Sat 19:00 BST + 120: 60 on Saturday, 60 from Sunday 08:00 GMT, so Sunday 09:00 GMT.
    expect(workingHoursDelayMs(at('2026-10-24T18:00:00Z'), 120)).toBe(15 * HOUR);
  });

  it('counts from the opening when started before it', () => {
    // Tue 06:30 BST + 10: Tuesday 08:10 BST.
    expect(workingHoursDelayMs(at('2026-10-20T05:30:00Z'), 10)).toBe(HOUR + 40 * MINUTE);
  });
});
