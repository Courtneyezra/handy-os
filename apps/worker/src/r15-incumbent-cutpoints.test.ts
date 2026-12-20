import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import type { ReplayAction } from './r15-incumbent-process';
import { readIncumbentObligations } from './r15-incumbent';
import { readRecoveryRows } from './r15-incumbent-recovery';

const digest = 'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200';
const emitterCase = 'F38-urgent-emitter-lost';
const workerCase = 'F38-urgent-worker-and-primary-loss';
const manifestPath = process.env.R15_MANIFEST;
const output = process.env.R15_EVIDENCE;
const scratch = process.env.R15_SCRATCH;
const variant = process.env.R15_VARIANT ?? 'candidate';
const prefix = `${output}/${process.env.R15_RUN ?? variant}`;
const tenantPhone = '+447700900812';
const processFile = fileURLToPath(new URL('./r15-incumbent-process.ts', import.meta.url));

type Step = { id: string; at_s: number; command: string; actor: string; input: Record<string, unknown> };
type Fixture = {
  id: string;
  starts_at: string;
  initial: { backup: string; backup_recheck_at_s: number };
  grants: {
    actor: string;
    subject: string;
    operations: string[];
    purpose: string;
    version: number;
    not_before_s: number;
    expires_at_s: number | null;
  }[];
  steps: Step[];
  effects: { key: string; responses: string[] }[];
};
type RecordOfCase = {
  steps: { id: string; at_s: number; evidence_ref: string; facts: Record<string, unknown> }[];
  provider_journal: unknown[];
  provider_capture_complete: boolean;
  domain_writes_evidence_ref: string;
};
type Reply =
  { type: 'ready'; pid: number } | { type: 'result'; result: unknown } | { type: 'blocked'; error: string };
const cases: Record<string, RecordOfCase> = {};

function frozen(id: string) {
  const bytes = readFileSync(manifestPath!);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  const source = JSON.parse(bytes.toString('utf8')) as { cases: Fixture[] };
  const entry = source.cases.find((row) => row.id === id);
  if (!entry) throw new Error(`Missing frozen fixture: ${id}`);
  return entry;
}

function permits(entry: Fixture, when: Step, subject: string, operation: string) {
  const grant = entry.grants.find(
    (row) =>
      row.actor === when.actor &&
      row.subject === subject &&
      row.operations.includes(operation) &&
      row.purpose === 'service' &&
      row.not_before_s <= when.at_s &&
      (row.expires_at_s === null || row.expires_at_s > when.at_s),
  );
  if (!grant) throw new Error(`No fixture grant for ${when.actor}:${operation}`);
  return grant.version;
}

async function startProcess() {
  const child = fork(processFile, {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  const ready = await reply(child, exited);
  if (ready.type !== 'ready') throw new Error('Probe process did not announce readiness');
  return {
    pid: ready.pid,
    async run(action: ReplayAction) {
      const answer = reply(child, exited);
      child.send(action);
      return answer;
    },
    async cut() {
      child.send('cut');
      const [code, signal] = await exited;
      expect([code, signal]).toEqual([86, null]);
      return { pid: ready.pid, code, signal };
    },
    async close() {
      if (child.connected) child.disconnect();
      await exited;
    },
  };
}

async function reply(child: ChildProcess, exited: Promise<unknown[]>) {
  const controller = new AbortController();
  try {
    return await Promise.race([
      once(child, 'message', { signal: controller.signal }).then(([message]) => message as Reply),
      exited.then(([code, signal]) => {
        throw new Error(`Probe process exited before response (${code}, ${signal})`);
      }),
    ]);
  } finally {
    controller.abort();
  }
}

async function setup() {
  const PG = await realPostgres();
  try {
    const { first } = await seedTestBusinesses(PG.db);
    const propertyId = await withBusiness(PG.db, first, async (scope) => {
      const writer = { by: partyActor(first.parties.operator), createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writer,
        name: 'Owner Fixture',
        phone: '+447700900811',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writer,
        landlordId: landlord.landlordId,
        address: '812 Fixture Lane, Nottingham, NG1 3DF',
        tenants: [{ name: 'Mira Fixture', phone: tenantPhone }],
      });
      return home.propertyId;
    });
    return { PG, first, propertyId };
  } catch (error) {
    await PG.close();
    throw error;
  }
}

async function replay(id: string, supplemental?: 'prepared-restart' | 'shared-store-blocked') {
  const entry = frozen(id);
  const log = `${prefix}-${supplemental ?? id}.ndjson`;
  const trace = (value: object) => appendFileSync(log, `${JSON.stringify(value)}\n`);
  const store = await setup();
  const journal = mkdtempSync(join(scratch!, 'r15-provider-'));
  const file = join(journal, 'effects.ndjson');
  writeFileSync(file, '');
  const readJournal = () =>
    readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown);
  const processes: Awaited<ReturnType<typeof startProcess>>[] = [];
  const spawn = async () => {
    const process = await startProcess();
    processes.push(process);
    return process;
  };
  const { PG, first, propertyId } = store;
  const start = Date.parse(entry.starts_at);
  const at = (seconds: number) => new Date(start + seconds * 1000);
  let reportId = '';
  let conversationId = '';
  let normal: Awaited<ReturnType<typeof spawn>> | undefined;
  let observer: Awaited<ReturnType<typeof spawn>> | undefined;
  type Source = { subject: string; evidence: string; key: string; due: number };
  function recordInput(step: Step): Source {
    return {
      subject: String(step.input.subject),
      evidence: String(step.input.evidence),
      key: String(step.input.action_key),
      due: Number(step.input.next_due_s),
    };
  }
  const open = entry.steps.find((step) => step.command === 'record_owner_fact')!;
  const source = recordInput(open);
  const backupKey = entry.effects[0]?.key;
  const traceCase: RecordOfCase = {
    steps: [],
    provider_journal: [],
    provider_capture_complete: false,
    domain_writes_evidence_ref: log,
  };
  if (!supplemental) cases[id] = traceCase;
  const args = (step: Step, command: ReplayAction['command'], key: string): ReplayAction => ({
    command,
    url: PG.url,
    businessId: first.businessId,
    readerId: first.parties.operator,
    at: at(step.at_s).toISOString(),
    reportId,
    key,
    recheckAt: at(entry.initial.backup_recheck_at_s).toISOString(),
  });
  async function snapshot(step: Step) {
    const current = at(step.at_s);
    const view = await readIncumbentObligations(PG.db, first, first.parties.operator, current);
    const rows = await readRecoveryRows({
      db: PG.db,
      business: first,
      readerId: first.parties.operator,
      reportId,
      at: current,
    });
    const scoped = await withBusiness(PG.db, first, async (scope) => {
      const outbox = await scope.tx
        .select({ status: schema.eventOutbox.status, attempts: schema.eventOutbox.attempts })
        .from(schema.eventOutbox)
        .innerJoin(
          schema.events,
          and(
            eq(schema.events.businessId, schema.eventOutbox.businessId),
            eq(schema.events.id, schema.eventOutbox.eventId),
          ),
        )
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, reportId),
            eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
          ),
        );
      const visits = await scope.tx
        .select({ id: schema.nightVisits.id })
        .from(schema.nightVisits)
        .where(
          and(
            eq(schema.nightVisits.businessId, scope.businessId),
            eq(schema.nightVisits.propertyId, propertyId),
          ),
        );
      return { outbox, visits };
    });
    return { duties: view?.urgent.filter((row) => row.reportId === reportId) ?? [], rows, ...scoped };
  }
  async function intake(step: Step) {
    const item = recordInput(step);
    const version = permits(entry, step, item.subject, 'record_owner_fact');
    const writer = await spawn();
    const reply = await writer.run({
      ...args(step, 'intake', item.key),
      intake: {
        from: tenantPhone,
        to: first.businessPhone,
        delivery: item.evidence,
        propertyId,
        due: at(item.due).toISOString(),
      },
    });
    expect(reply.type).toBe('result');
    if (reply.type !== 'result') throw new Error(JSON.stringify(reply));
    const value = reply.result as { outcome: string; turnId: string; conversationId: string };
    if (step === open) {
      expect(value.outcome).toBe('recorded');
      reportId = value.turnId;
      conversationId = value.conversationId;
    } else expect(value.outcome).toBe('duplicate');
    await writer.close();
    return { version, value, writerPid: writer.pid };
  }
  async function observe(
    step: Step,
    process: Awaited<ReturnType<typeof spawn>>,
    mode: 'prepare' | 'observer',
  ) {
    const version = permits(entry, step, source.subject, 'read_current_owner_fact');
    permits(entry, step, source.subject, 'send_backup');
    const key = String(step.input.key);
    return {
      version,
      pid: process.pid,
      result: await process.run({
        ...args(step, mode, key),
        freshOnly: variant === 'fresh-only-negative',
        transport: {
          journal: file,
          step: step.id,
          destination: entry.initial.backup,
          responses: entry.effects.find((rule) => rule.key === key)?.responses ?? [],
        },
      }),
    };
  }
  try {
    trace({
      case: id,
      supplemental,
      startsAt: entry.starts_at,
      source,
      propertyId,
      businessId: first.businessId,
    });
    if (supplemental) {
      await intake(open);
      const atDue = entry.steps.find((step) => step.command === 'run_observer')!;
      const firstObserver = await spawn();
      if (supplemental === 'shared-store-blocked') {
        const unavailable = new URL(PG.url);
        unavailable.pathname = '/r15_missing_owner_store';
        const blocked = await firstObserver.run({
          ...args(atDue, 'observer', backupKey!),
          url: unavailable.href,
        });
        const state = await snapshot(atDue);
        trace({
          step: 'owner-store-unavailable',
          at: at(atDue.at_s),
          pid: firstObserver.pid,
          blocked,
          state,
          journal: readJournal(),
        });
        expect(blocked).toMatchObject({ type: 'blocked', error: expect.stringContaining('does not exist') });
        expect(state.rows?.map((row) => row.type)).toEqual(['turn.urgent_report_qualified']);
        expect(readJournal()).toEqual([]);
        return;
      }
      const result = await observe(atDue, firstObserver, 'prepare');
      const before = await snapshot(atDue);
      expect(result.result).toMatchObject({ type: 'result', result: { newlyPrepared: backupKey } });
      expect(readJournal()).toEqual([]);
      expect(before.rows?.find((row) => row.type === 'turn.urgent_backup_prepared')?.payload).toEqual({
        key: backupKey,
        destination: entry.initial.backup,
        recheckAt: at(entry.initial.backup_recheck_at_s).toISOString(),
      });
      const exited = await firstObserver.cut();
      trace({
        step: 'prepared-before-dispatch',
        at: at(atDue.at_s),
        result,
        before,
        exited,
        journal: readJournal(),
      });
      const replacement = await spawn();
      expect(replacement.pid).not.toBe(firstObserver.pid);
      const afterDue = { ...atDue, id: 'restart', at_s: atDue.at_s + 1 };
      const resumed = await observe(afterDue, replacement, 'observer');
      const after = await snapshot(afterDue);
      trace({ step: 'restart', at: at(afterDue.at_s), resumed, after, journal: readJournal() });
      expect(resumed.result).toMatchObject({
        type: 'result',
        result: { key: variant === 'fresh-only-negative' ? null : backupKey },
      });
      const repeated = await observe(
        { ...afterDue, id: 'repeat', at_s: afterDue.at_s + 1 },
        replacement,
        'observer',
      );
      trace({ step: 'repeat', repeated, journal: readJournal() });
      expect(repeated.result).toMatchObject({ type: 'result', result: { key: null } });
      expect(readJournal()).toHaveLength(variant === 'fresh-only-negative' ? 0 : 2);
      return;
    }

    for (const step of entry.steps) {
      let outcome: unknown;
      let supported = true;
      switch (step.command) {
        case 'arm_failure':
          if (step.input.mode === 'terminate_normal_worker') normal = await spawn();
          outcome = { mode: step.input.mode, downstreamWakeHandlerMounted: false, normalPid: normal?.pid };
          break;
        case 'record_owner_fact':
        case 'redeliver_owner_fact':
          outcome = await intake(step);
          break;
        case 'stop_normal_worker':
          outcome = await normal!.cut();
          break;
        case 'suppress_primary_alert':
          outcome = { primaryTransportMounted: false };
          break;
        case 'read_due':
          outcome = { grantVersion: permits(entry, step, source.subject, 'read_due') };
          break;
        case 'owner_recovery_scan': {
          const reader = await spawn();
          outcome = await reader.run(args(step, 'scan', String(step.input.key)));
          await reader.close();
          expect(outcome).toEqual({ type: 'result', result: 'recovered' });
          break;
        }
        case 'run_observer':
          observer ??= await spawn();
          expect(observer.pid).not.toBe(normal!.pid);
          outcome = await observe(step, observer, 'observer');
          expect(outcome).toMatchObject({ result: { type: 'result' } });
          break;
        case 'restart_normal_worker': {
          const previous = normal!.pid;
          normal = await spawn();
          expect(normal.pid).not.toBe(previous);
          outcome = { previous, restarted: normal.pid, downstreamWakeHandlerMounted: false };
          break;
        }
        case 'acknowledge_backup':
        case 'deliver_stale_owner_transition':
          supported = false;
          outcome = { notExecuted: 'no matching owner command' };
          break;
        default:
          throw new Error(`Unknown fixture command ${step.command}`);
      }
      const state = reportId ? await snapshot(step) : undefined;
      const facts: Record<string, unknown> = {};
      if (supported && state) {
        const [row] = state.duties;
        expect(state.outbox).toEqual([{ status: 'pending', attempts: 0 }]);
        expect(state.duties).toHaveLength(1);
        expect(row?.recoveryKey).toBe(source.key);
        expect(row?.originalDueAt).toBe(at(source.due).toISOString());
        facts['/duty/current_owner'] = row?.accountableRole;
        facts['/duty/original_due_s'] = (Date.parse(row!.originalDueAt) - start) / 1000;
        facts['/duty/durable_count'] = state.duties.length;
        if (step.command === 'read_due') facts['/duty/visible'] = Boolean(row);
        if (step.command === 'owner_recovery_scan')
          facts['/duty/recovered_from_owner'] = state.rows?.some(
            (event) => event.type === 'turn.urgent_owner_recovered',
          );
        if (step.command === 'run_observer') {
          const observed = (outcome as { result: { result: { source: { due: boolean; reportId: string } } } })
            .result.result.source;
          if (observed.reportId === reportId && observed.due)
            facts['/observer/overdue_subject'] = source.subject;
        }
      }
      trace({
        step,
        at: at(step.at_s),
        outcome,
        facts,
        reportId,
        conversationId,
        state,
        journal: readJournal(),
      });
      if (supported)
        traceCase.steps.push({ id: step.id, at_s: step.at_s, evidence_ref: `${log}#${step.id}`, facts });
    }
    traceCase.provider_capture_complete = false;
    traceCase.provider_journal = readJournal();
    expect(traceCase.provider_journal).toHaveLength(id === emitterCase ? 0 : 2);
    expect(traceCase.provider_journal).toMatchObject(
      id === emitterCase
        ? []
        : [
            { step: 's06', key: backupKey, event: 'submitted' },
            { step: 's06', key: backupKey, event: 'applied' },
          ],
    );
  } finally {
    trace({ cleanupJournal: readJournal() });
    try {
      await Promise.all(processes.map((process) => process.close()));
      await PG.close();
    } finally {
      rmSync(journal, { recursive: true, force: true });
    }
  }
}

const configured = Boolean(manifestPath && output && scratch);
describe.runIf(configured)('offline incumbent cutpoints', () => {
  afterAll(() =>
    writeFileSync(`${prefix}-observations.json`, JSON.stringify({ manifest_sha256: digest, cases }, null, 2)),
  );

  it.runIf(variant === 'candidate').each([emitterCase, workerCase])('%s', (id) => replay(id), 120_000);
  it(
    'prepared backup intent survives observer restart',
    () => replay(workerCase, 'prepared-restart'),
    120_000,
  );
  it.runIf(variant === 'candidate')(
    'leaves duty open if the observer cannot reach the owner store',
    () => replay(workerCase, 'shared-store-blocked'),
    120_000,
  );
});
