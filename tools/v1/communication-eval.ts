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
  type ModelClient,
} from '@handy-os/agents';
import { detectOptOut } from '@handy-os/comms';
import { turnWords } from '@handy-os/desk';
import { beginGuard, noSpendFlags, releaseOnSignal } from '@handy-os/evals';
import fixtures from './communication-fixtures.json';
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
const completeSource = (row: CommunicationFixture) =>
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
  if (process.argv.slice(2).join() !== '--live')
    throw new Error('Use --live for the guarded development evaluation');
  if (freemem() < 3 * 1024 ** 3) throw new Error('At least 3 GiB free memory required');
  const runId = `communication-${Date.now()}-${randomUUID()}`;
  const out = join(process.cwd(), 'eval-results', runId);
  mkdirSync(out, { recursive: true });
  const guardMessages: string[] = [];
  const guard = beginGuard({
    runId,
    kind: 'communication-fixtures',
    projectedPence: communicationFixtures.length,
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
    const report = await evaluateCommunication(
      client,
      communicationThreshold(Number(process.env.COMMS_COMMUNICATION_THRESHOLD ?? 0.9)),
    );
    status = report.errorsOrInvalid.count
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
          fixtureSha256: createHash('sha256').update(JSON.stringify(communicationFixtures)).digest('hex'),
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
