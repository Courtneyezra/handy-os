import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema } from '@handy-os/db';
import { importSnapshot } from './import';
import { readSource } from './source';

export async function main(args: string[]): Promise<void> {
  const allowed = new Set([
    '--apply',
    '--business',
    '--approver',
    '--cutover-at',
    '--expected-fingerprint',
    '--report',
  ]);
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!allowed.has(arg) || flags.has(arg)) throw new Error('unknown or repeated option');
    if (arg === '--apply') flags.set(arg, 'true');
    else {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('missing option value');
      flags.set(arg, value);
    }
  }
  const required = (name: string) => {
    const value = flags.get(name);
    if (!value) throw new Error(`required option ${name}`);
    return value;
  };
  const businessId = required('--business'),
    approverPartyId = required('--approver'),
    cutoverAt = new Date(required('--cutover-at'));
  const reportPath = required('--report');
  const sourceUrl = process.env.SOURCE_DATABASE_URL,
    targetUrl = process.env.DATABASE_URL;
  if (!sourceUrl || !targetUrl) throw new Error('SOURCE_DATABASE_URL and DATABASE_URL are required');
  // Reject the same server/database even when credentials or URL query parameters differ.
  const sourceLocation = new URL(sourceUrl),
    targetLocation = new URL(targetUrl);
  if (
    sourceLocation.hostname === targetLocation.hostname &&
    (sourceLocation.port || '5432') === (targetLocation.port || '5432') &&
    sourceLocation.pathname === targetLocation.pathname
  )
    throw new Error('source and destination must be different databases');
  if (!Number.isFinite(cutoverAt.getTime())) throw new Error('invalid cutover instant');
  if (flags.has('--apply') && !flags.has('--expected-fingerprint'))
    throw new Error('apply requires preview fingerprint');
  const reportFile = await open(reportPath, 'wx', 0o600);
  const source = new Client({ connectionString: sourceUrl, application_name: 'handy-os-cutover-source' });
  const target = new Pool({
    connectionString: targetUrl,
    max: 1,
    application_name: 'handy-os-cutover-target',
  });
  try {
    await source.connect();
    const snapshot = await readSource(source);
    const report = await importSnapshot(drizzle(target, { schema }), snapshot, {
      businessId,
      approverPartyId,
      cutoverAt,
      dryRun: !flags.has('--apply'),
      expectedFingerprint: flags.get('--expected-fingerprint'),
    });
    const output = JSON.stringify(report, null, 2) + '\n';
    await reportFile.writeFile(output);
    process.stdout.write(output);
  } finally {
    await Promise.allSettled([source.end(), target.end(), reportFile.close()]);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write(
      'Cutover failed; inspect the source schema, supplied options and database access. No credentials or row values are logged.\n',
    );
    process.exitCode = 1;
  });
}
