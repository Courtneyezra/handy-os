/**
 * Live check of the desk's reading of a message sent while a call-now waits or rings: does the real
 * router model keep the call for a thanks or job detail, and read a deferral or a no as a take-back?
 * `pnpm evals:call-reply --live` makes about a dozen router-model calls under the spend guard.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enableSpendMeter, modelLayer, readCallReply } from '@handy-os/agents';
import { beginGuard, noSpendFlags, releaseOnSignal } from '@handy-os/evals';
import { guardedClient, type CallRecord } from '../conversations/spend';

/** The thread the desk builds during the wait: the offer, the customer's yes, the couple-of-minutes line. */
const thread = (said: string) =>
  [
    'customer: Hi, my kitchen tap is leaking badly',
    'desk: Sorry to hear that. Would you like a call now to sort it out?',
    'customer: Yes please ring me',
    'desk: Lovely, just grabbing someone for you, give us a couple of minutes.',
    `>> customer: ${said}`,
  ].join('\n');

const KEEP = ['now', 'not_an_answer'];
const TAKE_BACK = ['later', 'at_time', 'declined'];
const cases: { said: string; want: string[] }[] = [
  ...[
    'No worries, I know you are busy',
    'Yes, ring me on this number',
    "Thanks, I'm on my mobile",
    'The house is on a busy road',
    "Don't worry, call when you're ready",
    "I'll send a photo on WhatsApp too",
    "The tap won't stop, please ring me when you can",
  ].map((said) => ({ said, want: KEEP })),
  ...[
    'Actually not now, I am driving',
    'Can you ring me tomorrow at 9?',
    'No thanks, text me instead',
    "Not now, I'm driving. The tap is under the kitchen sink.",
  ].map((said) => ({ said, want: TAKE_BACK })),
];

async function main() {
  if (process.argv.slice(2).join() !== '--live') throw new Error('Use --live for the guarded check');
  const runId = `call-reply-${Date.now()}-${randomUUID()}`;
  const out = join(process.cwd(), 'eval-results', runId);
  mkdirSync(out, { recursive: true });
  const guard = beginGuard({
    runId,
    kind: 'call-reply-wait',
    projectedPence: cases.length,
    flags: noSpendFlags(),
    log: (line) => console.error(line),
  });
  if (!guard) throw new Error('Spend guard refused; no model calls made');
  const release = releaseOnSignal(guard);
  enableSpendMeter();
  const calls: CallRecord[] = [];
  const client = guardedClient(modelLayer(), guard, (record) => calls.push(record));
  const rows: unknown[] = [];
  let failed = 0;
  try {
    for (const c of cases) {
      const read = await readCallReply(client, { text: c.said, thread: thread(c.said), offered: 'now' });
      const kind = read.reply?.kind ?? null;
      const ok = !!kind && c.want.includes(kind) && read.by === 'model';
      if (!ok) failed++;
      rows.push({ said: c.said, want: c.want, kind, by: read.by, ok });
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${read.by} ${kind} <- ${c.said}`);
    }
    writeFileSync(join(out, 'report.json'), JSON.stringify({ runId, failed, calls, rows }, null, 2));
    guard.finish(failed ? 'quality-failed' : 'passed');
  } finally {
    release();
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
