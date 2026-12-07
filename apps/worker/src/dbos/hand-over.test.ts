/**
 * A worker stopping during a deploy, on a private real PostgreSQL. Railway starts the new worker
 * before it stops the old one. The new worker's launch takes over every schedule the old one holds
 * then, but the old worker can still start a schedule after it, from a desk turn it is finishing, or
 * claim a taken-over one back from DBOS's queue. DBOS's shutdown notice names the schedules still
 * running in the old worker; each must reach a live worker and nudge once, so the notice reports no
 * failure and goes out as a warning (the production error sweep's brief for a fix,
 * docs/error-sweep.md).
 *
 * DBOS is one runtime per process, so the old worker is this test's process and the new one a child.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { realPostgres, type RealPostgres } from '@handy-os/db/testing';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Pool } from 'pg';
import {
  leadNudgesWorkflowId,
  registerLeadNudges,
  type LeadNudgesInput,
  type LeadNudges,
} from './lead-nudges';
import { configureDbos, dbosLogger, handOverDbos, launchDbos, shutdownDbos } from './runtime';

vi.setConfig({ testTimeout: 120_000 });

const NAME = 'handy-worker-hand-over';
/** A minute is 10ms in both workers: a 1000-minute nudge is due 10s on. */
const MINUTE_MS = 10;

let t: RealPostgres;
/** The old worker's runtime pool, as the worker opens one (openSystemPool). */
let system: Pool;
let nudges: LeadNudges;
/** Nudges the old worker (this process) ran, as `<fromTurnId>:<nudge>`. */
const ranHere: string[] = [];

beforeAll(async () => {
  t = await realPostgres('handy_dbos_hand_over');
  system = new Pool({ connectionString: t.url, max: 5 });
  // The production level, so the shutdown notice is written.
  configureDbos({ pool: system, name: NAME, logLevel: 'warn' });
  nudges = registerLeadNudges({
    due: async ({ fromTurnId, nudge }) => {
      ranHere.push(`${fromTurnId}:${nudge}`);
      return 'sent';
    },
    minuteMs: MINUTE_MS,
  });
  await launchDbos();
}, 180_000);
afterAll(async () => {
  await shutdownDbos();
  if (!system.ended) await system.end();
  await t.close();
});

/** The new worker: the same runtime and schedule, printing `ready` once launched and each nudge it runs. */
const NEXT_WORKER = `
  import { Pool } from 'pg';
  import { registerLeadNudges } from ${JSON.stringify(fileURLToPath(new URL('./lead-nudges.ts', import.meta.url)))};
  import { configureDbos, launchDbos, shutdownDbos } from ${JSON.stringify(fileURLToPath(new URL('./runtime.ts', import.meta.url)))};
  const system = new Pool({ connectionString: process.env.HAND_OVER_DATABASE_URL, max: 5 });
  configureDbos({ pool: system, name: ${JSON.stringify(NAME)}, logLevel: 'error' });
  registerLeadNudges({
    due: async ({ fromTurnId, nudge }) => {
      console.log('nudge ' + fromTurnId + ':' + nudge);
      return 'sent';
    },
    minuteMs: ${MINUTE_MS},
  });
  await launchDbos();
  console.log('ready');
  process.stdin.on('end', async () => {
    await shutdownDbos();
    await system.end();
    process.exit(0);
  });
  process.stdin.resume();
`;

function startNextWorker(): { worker: ChildProcess; ran: string[]; ready: Promise<void> } {
  const worker = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', NEXT_WORKER], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, HAND_OVER_DATABASE_URL: t.url },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const ran: string[] = [];
  const ready = new Promise<void>((resolve, reject) => {
    worker.once('exit', (code) => reject(new Error(`the new worker exited with ${code}`)));
    let buffered = '';
    worker.stdout!.on('data', (chunk: Buffer) => {
      buffered += chunk.toString();
      const lines = buffered.split('\n');
      buffered = lines.pop()!;
      for (const line of lines) {
        if (line === 'ready') resolve();
        const nudge = /^nudge (.+)$/.exec(line);
        if (nudge) ran.push(nudge[1]!);
      }
    });
  });
  return { worker, ran, ready };
}

const schedule = (afterMinutes: number): LeadNudgesInput => ({
  businessId: randomUUID(),
  caseFileId: randomUUID(),
  fromTurnId: randomUUID(),
  sentAt: new Date().toISOString(),
  nudges: [{ afterMinutes, workingHoursOnly: false }],
});
const idOf = (input: LeadNudgesInput) =>
  leadNudgesWorkflowId(input.businessId, input.caseFileId, input.fromTurnId);
const status = async (input: LeadNudgesInput) =>
  (
    await t.admin<{ status: string }>('select status from dbos.workflow_status where workflow_uuid = $1', [
      idOf(input),
    ])
  )[0]?.status;
/** Until the schedule's wait is recorded: the deadline a worker taking it over keeps. */
const waiting = (input: LeadNudgesInput) =>
  vi.waitFor(
    async () => {
      const steps = await DBOS.listWorkflowSteps(idOf(input));
      expect(steps?.some((step) => step.name === 'DBOS.sleep')).toBe(true);
    },
    { timeout: 30_000 },
  );
const callsNaming = (calls: unknown[][], text: string) =>
  calls.filter((call) => call.some((arg) => String(arg).includes(text)));

it('leaves no schedule behind when a worker stops during a deploy, so its notice is a warning', async () => {
  // Waiting before the new worker starts: its launch takes this one over.
  const before = schedule(2000);
  await nudges.start(before);
  await waiting(before);

  const next = startNextWorker();
  try {
    await next.ready;
    // Started by the old worker after the new one launched, as a desk turn it is finishing does.
    const after = schedule(1000);
    await nudges.start(after);
    await waiting(after);

    // The worker's stop (production.ts), with no wait: both schedules are hours from done.
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    let logged: unknown[][] = [];
    let warned: unknown[][] = [];
    try {
      await shutdownDbos();
    } finally {
      logged = [...log.mock.calls];
      warned = [...warn.mock.calls];
      log.mockRestore();
      warn.mockRestore();
    }
    await system.end();
    const handedOver = await handOverDbos(t.url);
    expect(handedOver).toContain(idOf(after));
    // `before` too, when the old worker claimed it back after the new worker's launch.
    expect([idOf(before), idOf(after)]).toEqual(expect.arrayContaining(handedOver));

    const [notice] = callsNaming(logged, 'Shutting down while');
    expect(notice).toBeDefined();
    expect(JSON.parse(String(notice?.[0]))).toMatchObject({ level: 'warn' });
    expect(String(notice?.[0])).toContain(idOf(before));
    expect(String(notice?.[0])).toContain(idOf(after));
    expect(callsNaming(warned, 'Shutting down while')).toEqual([]);

    await vi.waitFor(
      async () => {
        expect(await status(before)).toBe('SUCCESS');
        expect(await status(after)).toBe('SUCCESS');
      },
      { timeout: 60_000, interval: 250 },
    );
    // The old worker stopped before either nudge was due: the new worker sent each, once.
    expect(ranHere).toEqual([]);
    expect(next.ran).toEqual(expect.arrayContaining([`${before.fromTurnId}:1`, `${after.fromTurnId}:1`]));
    expect(next.ran).toHaveLength(2);
  } finally {
    const exited = new Promise((resolve) => next.worker.once('exit', resolve));
    next.worker.stdin!.end();
    await exited;
  }
});

it("keeps DBOS's other warnings and its errors on stderr", () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const logger = dbosLogger('warn');
    // Written by DBOS when a recovered workflow cannot start.
    const notStarted = `Could not execute workflow with id ${leadNudgesWorkflowId(randomUUID(), randomUUID(), randomUUID())}: workflow status not found`;
    logger.warn(notStarted);
    const failed = new Error('The system database has been shut down');
    logger.error(failed);
    expect(warn.mock.calls).toEqual([[notStarted]]);
    expect(error.mock.calls).toEqual([[failed]]);
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
  }
});
