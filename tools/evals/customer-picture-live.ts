/** Focused, invented customer-picture proof through the real messaging bench and spend guard. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { enableSpendMeter, modelLayer, type ModelClient } from '@handy-os/agents';
import { CustomerPicture, type PresentationDirectives } from '@handy-os/contracts';
import { beginGuard, noSpendFlags, releaseOnSignal, takeSpendFlag } from '@handy-os/evals';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { openPlay, type Play } from '../conversations/harness';
import { ScenarioFile } from '../conversations/scenario';
import { guardedClient, type CallRecord } from '../conversations/spend';

const flags = noSpendFlags();
let credentials = '';
let out = 'eval-results/customer-picture-live';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const key = argv[i]!;
  const value = () => {
    const next = argv[++i];
    if (!next) throw new Error(`${key} needs a value`);
    return next;
  };
  if (takeSpendFlag(key, value, flags)) continue;
  if (key === '--credentials') credentials = value();
  else if (key === '--out') out = value();
  else throw new Error(`Unknown option ${key}`);
}
if (!credentials || (statSync(credentials).mode & 0o777) !== 0o600)
  throw new Error('A 0600 credentials file is required');
if (process.env.HANDY_MODELS_DIRECT) throw new Error('This proof requires the configured gateway');
const env = parseEnv(readFileSync(credentials, 'utf8'));
if (!env.OPENROUTER_API_KEY) throw new Error('No OpenRouter credential');
process.env.OPENROUTER_API_KEY = env.OPENROUTER_API_KEY;
const runId = `customer-picture-${new Date().toISOString().replaceAll(':', '-')}`;
const guard = beginGuard({
  runId,
  kind: 'customer-picture-bench',
  projectedPence: 100,
  flags,
  log: console.log,
});
if (!guard) process.exit(3);
const unhook = releaseOnSignal(guard);
enableSpendMeter();
const calls: CallRecord[] = [];
const writerInputs: unknown[] = [];
const guarded = guardedClient(modelLayer(), guard, (record) => calls.push(record));
const client: ModelClient = {
  ...guarded,
  step: async (call) => {
    writerInputs.push({ context: call.context, messages: call.messages });
    return guarded.step!(call);
  },
};
const scenario = ScenarioFile.parse({
  id: '900-customer-picture-proof',
  title: 'Invented property and detail corrections',
  setup: { clock: '2026-11-04T10:00:00Z', customer: { name: 'Robin Example', phone: '+447700900799' } },
  turns: [
    {
      customer: [
        'Hi, my rental needs a wooden door planed at the top. Please keep it short. I will approve the work and I will pay. I need an invoice.',
      ],
    },
    {
      customer: [
        'Actually this is my own home. Please give me a detailed breakdown. The door is wooden and catches at the top. It has been sticking for a while.',
      ],
    },
  ],
  judge: 'Customer picture evidence and corrections, with no changes to money.',
});
const collector = new TraceCollector();
let play: Play | null = null;
const pictures: unknown[] = [];
const observations: unknown[] = [];
let status = 'failed';
let error: string | null = null;
try {
  play = await openPlay(scenario, client);
  await withTrace(collector, async () => {
    for (const [i, turn] of scenario.turns.entries()) {
      const result = await play!.turn(turn);
      observations.push(result);
      if (result.error) throw new Error(result.error);
      if (guarded.stopped()) throw new Error(guarded.stopped()!);
      const [row] = await play!.peek<{
        context: { picture?: unknown; presentations?: { directives: PresentationDirectives }[] };
      }>(
        "select record->'context' as context from case_files where business_id=$1 and party_id=$2 order by updated_at desc limit 1",
        [play!.businessId, play!.partyId()],
      );
      const picture = CustomerPicture.parse(row?.context?.picture);
      pictures.push(row!.context);
      const fact = (dimension: string) => picture.facts.find((f) => f.dimension === dimension);
      assert.equal(fact('property')?.value, i === 0 ? 'landlord' : 'own_home');
      assert.equal(fact('detail')?.value, i === 0 ? 'concise' : 'detailed');
      assert.equal(fact('commercialFacts')?.status, 'unknown');
      assert.equal(row?.context.presentations?.at(-1)?.directives.detail, i === 0 ? 'concise' : 'detailed');
    }
  });
  status = 'passed';
} catch (cause) {
  error = cause instanceof Error ? cause.message : String(cause);
  if (/402|credit|insufficient.*fund/i.test(error)) status = 'live-proof-credit';
} finally {
  await play?.close();
  guard.finish(status);
  unhook();
  const target = resolve(out, runId);
  mkdirSync(target, { recursive: true });
  writeFileSync(
    resolve(target, 'proof.json'),
    JSON.stringify(
      {
        runId,
        status,
        error,
        head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        spentPence: guard.spentPence,
        pictures,
        observations,
        writerInputs,
        calls,
        spans: collector.since(),
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      runId,
      status,
      error,
      spentPence: guard.spentPence,
      artifact: resolve(target, 'proof.json'),
    }),
  );
}
if (status !== 'passed') process.exit(status === 'live-proof-credit' ? 3 : 1);
