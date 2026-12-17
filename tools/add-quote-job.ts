/**
 * Add one job to a quote the customer already holds, through the same writer as the desk's own quote
 * card, so the price comes from the price card and the jobs already quoted are sent back unchanged.
 *
 * Without `--send` it only previews: the writer prices the quote inside a transaction it rolls back.
 * `--send` needs the version and preview key the preview printed, so a quote or a customer message
 * that changed in between refuses the write. The worker then sends the quote link.
 *
 * Two things the desk would wait for a person on can be settled with the new price, nobody messaged:
 * `--release` takes the key of a held change ("No change, open the quote"), and `--close-held` the
 * message id of an open "which job is this" hold that the added job answers. Both are committed only
 * together with the quote they let through.
 *
 * Needs DATABASE_URL and HANDY_BUSINESS_ID; HANDY_VROOM_URL if reachable.
 * The job file is one `ManualQuoteJob` as JSON. Keep it outside the repository.
 *
 *   pnpm exec tsx tools/add-quote-job.ts --job <id> --by <operator party id> --add <job.json> [--release <key>] [--close-held <turn id>]
 *   pnpm exec tsx tools/add-quote-job.ts ... --send --expect-version <n> --preview-key <key>
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ManualQuoteJob } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { openDatabase } from '@handy-os/db/production';
import { closeHeldTurn } from '@handy-os/comms';
import { resolveException } from '@handy-os/desk';
import { configuredVroom, manualQuoteVisit } from '@handy-os/orchestration';
import {
  loadManualStanding,
  manualQuoteJobsOf,
  previewManualQuote,
  sendManualQuote,
} from '@handy-os/quoting';

const { values } = parseArgs({
  options: {
    job: { type: 'string' },
    by: { type: 'string' },
    add: { type: 'string' },
    send: { type: 'boolean', default: false },
    'expect-version': { type: 'string' },
    'preview-key': { type: 'string' },
    release: { type: 'string' },
    'close-held': { type: 'string' },
  },
});

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is needed`);
  return value;
}

const jobId = required('--job', values.job);
const byPartyId = required('--by', values.by);
const added = ManualQuoteJob.parse(JSON.parse(readFileSync(required('--add', values.add), 'utf8')));
const context = { businessId: required('HANDY_BUSINESS_ID', process.env.HANDY_BUSINESS_ID) };
const { db, close } = openDatabase(required('DATABASE_URL', process.env.DATABASE_URL));

try {
  const standing = await withBusiness(db, context, (scope) => loadManualStanding(scope, jobId));
  const version = standing?.version;
  if (!version) throw new Error('This job has no quote to add to');
  const kept = manualQuoteJobsOf(version);
  if (kept.some((job) => job.lineKey === added.lineKey))
    throw new Error(`Version ${version.versionNo} already has ${added.lineKey}`);
  const request = { jobs: [...kept, added] };
  const visit = await manualQuoteVisit(
    db,
    context,
    { jobId, minutes: request.jobs.reduce((sum, job) => sum + job.minutes, 0) },
    { vroom: configuredVroom() },
    new Date(),
  );
  const input = { jobId, byPartyId, request, visit };
  const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

  const rehearsal = new Error('rehearsal');
  // One transaction: a send the writer refuses also keeps the change held, and a preview keeps nothing.
  await db
    .transaction(async (tx) => {
      const inside = tx as unknown as Database;
      const key = values.release;
      if (key) {
        const released = await withBusiness(inside, context, (scope) =>
          resolveException(scope, {
            key,
            resolution: 'cleared',
            by: `party:${byPartyId}`,
            note: `Not part of this quote, which adds only: ${added.title}`,
          }),
        );
        if (!released) throw new Error('That held change is no longer open: preview it again');
      }

      const turnId = values['close-held'];
      if (turnId) {
        const closed = await withBusiness(inside, context, (scope) =>
          closeHeldTurn(scope, { turnId, by: `party:${byPartyId}`, note: `Quoted as: ${added.title}` }),
        );
        if (closed !== 'done') throw new Error('That which-job hold is no longer open: preview it again');
      }

      if (!values.send) {
        const preview = await previewManualQuote(inside, context, input);
        console.log(`Standing version ${version.versionNo}: ${pounds(version.totalPence)}`);
        for (const job of preview.jobs) console.log(`  ${job.title}: ${pounds(job.amountPence)}`);
        console.log(`New total ${pounds(preview.totalPence)}, deposit ${pounds(preview.depositPence)}`);
        for (const date of preview.dates) console.log(`  ${date.label}: ${pounds(date.totalPence)}`);
        // The worker words the real message itself and names it by the job's title: check that title too.
        console.log(`Message as the desk previews it: ${JSON.stringify(preview.message)}`);
        console.log(`Held: ${preview.held ?? 'no'}. Can send: ${preview.canSend}`);
        console.log(`--expect-version ${version.versionNo} --preview-key ${preview.previewKey}`);
        throw rehearsal;
      }

      if (String(version.versionNo) !== values['expect-version'])
        throw new Error(`The quote is now version ${version.versionNo}: preview it again`);
      const sent = await sendManualQuote(inside, context, {
        ...input,
        previewKey: required('--preview-key', values['preview-key']),
        publicSiteOrigin: process.env.HANDY_PUBLIC_SITE_ORIGIN,
      });
      console.log(`Written: ${sent.created}. Held: ${sent.held ?? 'no'}. Version ${sent.versionId}`);
    })
    .catch((error: unknown) => {
      if (error !== rehearsal) throw error;
    });
} finally {
  await close();
}
