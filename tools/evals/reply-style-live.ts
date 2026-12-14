/**
 * The reply-style eval set played against a real model through the spend guard (HAO-1101 part 1).
 *
 * Reading: every one of the 26 invented threads goes through the extraction pass, and its register
 * is printed against the expected one. Replies: the formal, casual and upset threads go through the
 * real desk, and the first reply written under the stored reading is printed with it; a reply that
 * names the reading, a case file that does not hold it, or an upset customer read as casual fails
 * the run; agreement over the 26 is counted and printed.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import {
  STYLE_CASES,
  enableSpendMeter,
  extractBrief,
  modelLayer,
  namesReading,
  type LeadCase,
} from '@handy-os/agents';
import { beginGuard, noSpendFlags, releaseOnSignal, takeSpendFlag } from '@handy-os/evals';
import { openPlay } from '../conversations/harness';
import { ScenarioFile } from '../conversations/scenario';
import { guardedClient, type CallRecord } from '../conversations/spend';

const flags = noSpendFlags();
let credentials = '';
let out = 'eval-results/reply-style-live';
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
const env = parseEnv(readFileSync(credentials, 'utf8'));
if (!env.OPENROUTER_API_KEY) throw new Error('No OpenRouter credential');
process.env.OPENROUTER_API_KEY = env.OPENROUTER_API_KEY;

const runId = `reply-style-${new Date().toISOString().replaceAll(':', '-')}`;
const guard = beginGuard({ runId, kind: 'reply-style-live', projectedPence: 300, flags, log: console.log });
if (!guard) process.exit(3);
const unhook = releaseOnSignal(guard);
enableSpendMeter();
const calls: CallRecord[] = [];
const client = guardedClient(modelLayer(), guard, (record) => calls.push(record));

/** The three threads whose replies are read: formal, casual, upset (each is one customer message). */
const REPLIED = ['formal-letter', 'casual-short', 'angry-caps'] as const;
const readings: unknown[] = [];
const replies: unknown[] = [];
let status = 'failed';
let error: string | null = null;
try {
  for (const k of STYLE_CASES) {
    const lead: LeadCase = {
      caseId: '00000000-0000-4000-8000-0000000000c1',
      jobId: null,
      state: 'chat_scoping',
      thread: k.thread.map((m, i) => ({
        n: i + 1,
        from: m.from,
        text: m.text,
        at: null,
        media: [],
        ...(m.voiceNote ? { voiceNote: true as const } : {}),
      })),
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    };
    const read = await extractBrief({
      leadCase: lead,
      client,
      ports: { knowledge: () => [] },
      context: { caseId: lead.caseId, turnId: null, runId },
    });
    const halted = client.stopped();
    if (halted) throw new Error(halted);
    const got = read.error ? null : (read.style?.style ?? 'neutral');
    readings.push({
      id: k.id,
      expected: k.expected,
      got,
      agrees: got !== null && got === k.expected,
      error: read.error,
    });
    console.log(
      `${k.id}: expected ${k.expected}, read ${got ?? 'nothing'}${read.error ? ` (error ${read.error})` : ''}`,
    );
  }
  const errored = (readings as { id: string; error: string | null }[]).filter((r) => r.error);
  assert.equal(errored.length, 0, `readings errored: ${errored.map((r) => r.id).join(', ')}`);
  const agreed = (readings as { agrees: boolean }[]).filter((r) => r.agrees).length;
  console.log(`agreement: ${agreed} of ${readings.length} threads read the expected register`);
  // The plan's one hard rule on the reading: an upset customer is plain, never casual.
  const upset = (readings as { id: string; got: string | null }[]).find((r) => r.id === 'angry-caps');
  assert.notEqual(upset?.got, 'casual', 'angry-caps (an upset customer) was read as casual');
  for (const id of REPLIED) {
    const k = STYLE_CASES.find((c) => c.id === id)!;
    const scenario = ScenarioFile.parse({
      id: `901-style-${id}`,
      title: `Reply style: ${k.kind}`,
      setup: { clock: '2026-12-14T10:00:00Z', customer: { name: 'Robin Example', phone: '+447700900798' } },
      turns: [{ customer: [k.thread[0]!.text] }],
      judge: 'The reply follows how they write in wording only.',
    });
    const play = await openPlay(scenario, client);
    try {
      const result = await play.turn(scenario.turns[0]!);
      if (result.error) throw new Error(result.error);
      const [row] = await play.peek<{ style: { style: string } | null }>(
        "select record->'context'->'writingStyle' as style from case_files where business_id=$1 and party_id=$2 order by updated_at desc limit 1",
        [play.businessId, play.partyId()],
      );
      const body = result.observation.replies.map((r) => r.body).join('\n');
      replies.push({ id, expected: k.expected, stored: row?.style ?? null, reply: body });
      console.log(`${id}: stored ${JSON.stringify(row?.style?.style ?? null)}\n  reply: ${body}`);
      assert.ok(row?.style, `${id}: no writing style stored on the case`);
      if (id === 'angry-caps')
        assert.notEqual(row.style.style, 'casual', 'the upset reply was stored as casual');
      assert.equal(namesReading(body), null, `${id}: the reply names the reading`);
    } finally {
      await play.close();
    }
  }
  status = 'passed';
} catch (cause) {
  error = cause instanceof Error ? cause.message : String(cause);
  if (/402|credit|insufficient.*fund/i.test(error)) status = 'live-proof-credit';
} finally {
  guard.finish(status);
  unhook();
  const target = resolve(out, runId);
  mkdirSync(target, { recursive: true });
  writeFileSync(
    resolve(target, 'readings.json'),
    JSON.stringify(
      {
        runId,
        status,
        error,
        spentPence: guard.spentPence,
        agreed: (readings as { agrees: boolean }[]).filter((r) => r.agrees).length,
        of: readings.length,
        readings,
        replies,
        calls,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ runId, status, error, spentPence: guard.spentPence, artifact: target }));
}
if (status !== 'passed') process.exit(status === 'live-proof-credit' ? 3 : 1);
