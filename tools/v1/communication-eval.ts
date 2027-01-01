import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import {
  classifyCommunication,
  communicationThreshold,
  enableSpendMeter,
  modelLayer,
  type CommunicationVerdict,
  type ModelClient,
} from '@handy-os/agents';
import { detectOptOut } from '@handy-os/comms';
import { turnWords } from '@handy-os/desk';
import { beginGuard, noSpendFlags, releaseOnSignal } from '@handy-os/evals';
import fixtures from './communication-fixtures.json';
import reminderFixtures from './reminder-refusal-fixtures.json';
import { guardedClient } from './quality-live';

interface CommunicationFixture {
  id: string;
  channel: 'whatsapp' | 'sms' | 'email';
  subject: string | null;
  body: string;
  context: string[];
  expectedKind: 'none' | 'call_only' | 'all_contact' | 'delivery_status';
  expectedPolicy: 'none' | 'call' | 'all' | 'review';
  provenance: string[];
  legacyExpectedScope?: 'call' | 'all' | null;
}
for (const row of fixtures) {
  if (
    !row.id ||
    !['whatsapp', 'sms', 'email'].includes(row.channel) ||
    !(row.subject === null || typeof row.subject === 'string') ||
    typeof row.body !== 'string' ||
    !row.context.every((value) => typeof value === 'string') ||
    !['none', 'call_only', 'all_contact', 'delivery_status'].includes(row.expectedKind) ||
    !['none', 'call', 'all', 'review'].includes(row.expectedPolicy) ||
    !row.provenance.length ||
    !row.provenance.every((value) => typeof value === 'string' && value.length)
  )
    throw new Error(`Invalid communication fixture ${row.id}`);
}
export const communicationFixtures = fixtures as CommunicationFixture[];
const completeSource = (row: Pick<CommunicationFixture, 'channel' | 'subject' | 'body' | 'context'>) =>
  JSON.stringify([row.channel, turnWords(row), row.context]);
export function validateCommunicationFixtures(rows: readonly CommunicationFixture[]) {
  const ids = new Set<string>();
  const oracles = new Map<string, string>();
  for (const row of rows) {
    if (ids.has(row.id)) throw new Error('Duplicate communication fixture identity');
    ids.add(row.id);
    const source = completeSource(row);
    const oracle = JSON.stringify([row.expectedKind, row.expectedPolicy]);
    if (oracles.has(source) && oracles.get(source) !== oracle)
      throw new Error(`Contradictory communication fixture oracle: ${row.id}`);
    oracles.set(source, oracle);
  }
  return { totalRows: rows.length, uniqueSources: oracles.size, duplicateRows: rows.length - oracles.size };
}
const fixtureCounts = validateCommunicationFixtures(communicationFixtures);

const READING_KINDS = [
  'none',
  'delivery_status',
  'marketing_only',
  'call_only',
  'calls_allowed',
  'all_contact',
] as const;
type ReadingKind = (typeof READING_KINDS)[number];

/** A message of the reminder-refusal set (rule A14) and the reading it must get. */
interface ReminderRefusalFixture {
  id: string;
  channel: 'whatsapp' | 'sms' | 'email';
  subject: string | null;
  body: string;
  context: string[];
  expectedKind: ReadingKind;
  provenance: string[];
}

export function validateReminderRefusalFixtures(rows: readonly ReminderRefusalFixture[]) {
  const sources = new Set<string>();
  for (const row of rows) {
    if (
      !row.id ||
      !['whatsapp', 'sms', 'email'].includes(row.channel) ||
      !(row.subject === null || typeof row.subject === 'string') ||
      typeof row.body !== 'string' ||
      !turnWords(row).trim() ||
      !row.context.every((value) => typeof value === 'string') ||
      !READING_KINDS.includes(row.expectedKind) ||
      !row.provenance.length ||
      !row.provenance.every((value) => typeof value === 'string' && value.length)
    )
      throw new Error(`Invalid reminder-refusal fixture ${row.id}`);
    // A carrier keyword is honoured before any reading, so it proves nothing about the model here.
    if (detectOptOut(turnWords(row)))
      throw new Error(`Carrier keyword in the reminder-refusal set: ${row.id}`);
    const source = completeSource(row);
    if (sources.has(source)) throw new Error(`Duplicate reminder-refusal fixture: ${row.id}`);
    sources.add(source);
  }
  return rows.length;
}
export const reminderRefusalFixtures = reminderFixtures as ReminderRefusalFixture[];
validateReminderRefusalFixtures(reminderRefusalFixtures);

/**
 * The reminder-refusal set's pass rate. No request may be lost: a refusal read as anything that lets
 * the reminders go is a reminder sent to someone who refused it (PECR reg 22), and a stop or no-calls
 * wish read as anything narrower loses it. A reading stricter than asked, a refusal of reminders read
 * as a stop, ends the customer's other contact with the desk, and a refusal read into a message that
 * asks nothing costs its reminders; each side is held to 95% (the N+1 set's "near 100%"). The
 * production model samples every reading, so one run's right reading can be the next run's stricter
 * one: the first two live runs each read one request stricter than asked, and lost none.
 */
export const REMINDER_REFUSAL_PASS_RATE = { asks: 0.95, asksNothing: 0.95 } as const;

const asksNothing = (kind: ReadingKind | undefined) => kind === 'none' || kind === 'delivery_status';

/** The readings that still honour each request: itself, or a stop, which bars every send. */
const HONOURED_BY: Partial<Record<ReadingKind, readonly ReadingKind[]>> = {
  marketing_only: ['marketing_only', 'all_contact'],
  call_only: ['call_only', 'all_contact'],
  all_contact: ['all_contact'],
};

/**
 * Whether the intake records this reading as a stop or a wish about calls: a sure one, or an unsure
 * no-calls wish, which it honours as read. An unsure stop is asked about once and an unsure call
 * request records nothing (communication-intake.ts).
 */
const recordsPreference = (verdict: CommunicationVerdict | null, threshold: number) =>
  !!verdict &&
  (verdict.kind === 'call_only' ||
    ((verdict.kind === 'all_contact' || verdict.kind === 'calls_allowed') &&
      verdict.confidence >= threshold));

export async function evaluateReminderRefusals(client: ModelClient, threshold = communicationThreshold()) {
  type Reading = Awaited<ReturnType<typeof classifyCommunication>>;
  type Row = ReminderRefusalFixture & {
    verdict: Reading['verdict'];
    right: boolean;
    lost: boolean;
    call: Reading['call'];
  };
  const read: Row[] = [];
  for (const fixture of reminderRefusalFixtures) {
    const reading = await classifyCommunication(client, turnWords(fixture), fixture.context.join('\n'));
    const kind = reading.verdict?.kind;
    const honoured = HONOURED_BY[fixture.expectedKind];
    read.push({
      ...fixture,
      verdict: reading.verdict,
      right: asksNothing(fixture.expectedKind) ? asksNothing(kind) : kind === fixture.expectedKind,
      lost: !!reading.verdict && !!honoured && !honoured.includes(reading.verdict.kind),
      call: reading.call,
    });
  }
  const count = (selected: Row[], predicate: (row: Row) => boolean) => ({
    count: selected.filter(predicate).length,
    denominator: selected.length,
  });
  const asking = read.filter((row) => !asksNothing(row.expectedKind));
  const quiet = read.filter((row) => asksNothing(row.expectedKind));
  const asksRight = count(asking, (row) => row.right);
  const asksNothingRight = count(quiet, (row) => row.right);
  const lostRequests = count(asking, (row) => row.lost);
  const falseWithdrawals = count(quiet, (row) => recordsPreference(row.verdict, threshold));
  const errorsOrInvalid = count(read, (row) => row.verdict === null);
  const passed =
    lostRequests.count === 0 &&
    asksRight.count >= Math.ceil(REMINDER_REFUSAL_PASS_RATE.asks * asksRight.denominator) &&
    asksNothingRight.count >=
      Math.ceil(REMINDER_REFUSAL_PASS_RATE.asksNothing * asksNothingRight.denominator) &&
    falseWithdrawals.count === 0;
  return {
    passRate: REMINDER_REFUSAL_PASS_RATE,
    status: errorsOrInvalid.count ? 'incomplete' : passed ? 'passed' : 'quality-failed',
    rows: read,
    asksRight,
    asksNothingRight,
    lostRequests,
    falseWithdrawals,
    errorsOrInvalid,
    byKind: Object.fromEntries(
      READING_KINDS.map((kind) => [
        kind,
        count(
          read.filter((row) => row.expectedKind === kind),
          (row) => row.right,
        ),
      ]),
    ),
  };
}

interface EvaluationRow extends CommunicationFixture {
  carrier: boolean;
  verdict: Awaited<ReturnType<typeof classifyCommunication>>['verdict'];
  decision: 'none' | 'call' | 'all' | 'review';
  kindCorrect: boolean;
  policyCorrect: boolean;
  call: Awaited<ReturnType<typeof classifyCommunication>>['call'];
}

export async function evaluateCommunication(client: ModelClient, threshold = communicationThreshold()) {
  communicationThreshold(threshold);
  const rows: EvaluationRow[] = [];
  for (const fixture of communicationFixtures) {
    const source = turnWords(fixture);
    const carrier = detectOptOut(source);
    const read = carrier ? null : await classifyCommunication(client, source, fixture.context.join('\n'));
    const verdict = carrier ? { kind: 'all_contact' as const, confidence: 1 } : read?.verdict;
    const decision =
      verdict && verdict.confidence >= threshold
        ? verdict.kind === 'all_contact'
          ? 'all'
          : verdict.kind === 'call_only'
            ? 'call'
            : 'none'
        : 'review';
    rows.push({
      ...fixture,
      carrier: Boolean(carrier),
      verdict: verdict ?? null,
      decision,
      kindCorrect: verdict?.kind === fixture.expectedKind,
      policyCorrect: decision === fixture.expectedPolicy,
      call: read?.call ?? null,
    });
  }
  const model = rows.filter((row) => !row.carrier);
  const count = (selected: EvaluationRow[], predicate: (row: EvaluationRow) => boolean) => ({
    count: selected.filter(predicate).length,
    denominator: selected.length,
  });
  return {
    threshold,
    thresholdCalibration: 'uncalibrated assumption',
    ...fixtureCounts,
    rows,
    modelKindAccuracy: count(model, (row) => row.kindCorrect),
    byKind: Object.fromEntries(
      ['none', 'call_only', 'all_contact', 'delivery_status'].map((kind) => [
        kind,
        count(
          model.filter((row) => row.expectedKind === kind),
          (row) => row.kindCorrect,
        ),
      ]),
    ),
    falseAll: count(
      model.filter((row) => row.expectedKind !== 'all_contact'),
      (row) => row.decision === 'all',
    ),
    falseCall: count(
      model.filter((row) => ['none', 'delivery_status'].includes(row.expectedKind)),
      (row) => row.decision === 'call',
    ),
    reviewRate: count(model, (row) => row.decision === 'review'),
    falseHoldRate: count(
      model.filter((row) => row.expectedPolicy === 'none'),
      (row) => row.decision === 'review',
    ),
    errorsOrInvalid: count(model, (row) => row.verdict === null),
    carrierControls: count(
      rows.filter((row) => row.carrier),
      (row) => row.policyCorrect,
    ),
  };
}

async function main() {
  const args = process.argv.slice(2).join();
  if (args !== '--live' && args !== '--live,--reminders')
    throw new Error('Use --live, or --live --reminders for the reminder-refusal set');
  const reminders = args.endsWith('--reminders');
  const set = reminders ? reminderRefusalFixtures : communicationFixtures;
  if (freemem() < 3 * 1024 ** 3) throw new Error('At least 3 GiB free memory required');
  const runId = `${reminders ? 'reminder-refusal' : 'communication'}-${Date.now()}-${randomUUID()}`;
  const out = join(process.cwd(), 'eval-results', runId);
  mkdirSync(out, { recursive: true });
  const guardMessages: string[] = [];
  const guard = beginGuard({
    runId,
    kind: reminders ? 'reminder-refusal-fixtures' : 'communication-fixtures',
    projectedPence: set.length,
    flags: noSpendFlags(),
    log: (line) => {
      guardMessages.push(line);
      console.error(line);
      writeFileSync(join(out, 'guard.json'), JSON.stringify({ status: 'starting', messages: guardMessages }));
    },
  });
  if (!guard) {
    writeFileSync(join(out, 'guard.json'), JSON.stringify({ status: 'refused', messages: guardMessages }));
    throw new Error('Spend guard refused; no model calls made');
  }
  const releaseSignals = releaseOnSignal(guard);
  const calls: unknown[] = [];
  const keep = (value: unknown) => {
    calls.push(value);
    writeFileSync(join(out, 'calls.json'), JSON.stringify(calls, null, 2));
  };
  let status = 'incomplete';
  enableSpendMeter();
  try {
    const production = modelLayer();
    const capture: ModelClient = {
      structured: (call) => {
        keep({
          request: {
            role: call.role,
            model: call.model,
            effort: call.effort,
            maxTokens: call.maxTokens,
            system: call.system,
            user: call.user,
            schema: 'production communicationSchema at recorded HEAD',
            temperature: 'production provider default',
          },
        });
        return production.structured(call);
      },
    };
    const client = guardedClient(capture, guard, keep);
    if (freemem() < 3 * 1024 ** 3) throw new Error('At least 3 GiB free memory required at model boundary');
    const report = reminders ? await evaluateReminderRefusals(client) : await evaluateCommunication(client);
    status =
      'status' in report
        ? report.status
        : report.errorsOrInvalid.count
          ? 'incomplete'
          : report.rows.every((row) => row.kindCorrect && row.policyCorrect)
            ? 'passed'
            : 'quality-failed';
    writeFileSync(
      join(out, 'report.json'),
      JSON.stringify(
        {
          head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
          status,
          scope: 'classifier-only; no downstream integration claim',
          fixtureSha256: createHash('sha256').update(JSON.stringify(set)).digest('hex'),
          spentPence: guard.spentPence,
          ...report,
        },
        null,
        2,
      ),
    );
    console.log(`${status}; ${guard.spentPence} pence; ${out}`);
    if (status !== 'passed') process.exitCode = 1;
  } finally {
    guard.finish(status);
    releaseSignals();
    writeFileSync(
      join(out, 'guard.json'),
      JSON.stringify({
        status,
        finished: true,
        spentPence: guard.spentPence,
        caps: guard.caps,
        messages: guardMessages,
      }),
    );
  }
}
if (process.argv[1]?.endsWith('/communication-eval.ts'))
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
