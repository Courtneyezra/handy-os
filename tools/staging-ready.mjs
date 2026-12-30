// Finds staging's web address and checks the API's and the worker's readiness through it, reading
// only (docs/staging.md, "Find the web address and check readiness"). Railway's domain command,
// given no subcommand, creates a public domain on a service that has none, and staging's API and
// worker keep none, so this script runs only its list subcommand. Node's own modules only, so it
// installs nothing.
//
// This file must never hold that command's create form, even in a comment or a message: the
// project's hook (.claude/hooks/railway-production-guard.mjs) reads a script before a coding agent
// runs it, and would hold this one.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const ENVIRONMENT = 'staging';
export const PUBLIC_SERVICE = 'web';
export const PRIVATE_SERVICES = ['api', 'worker'];
// Older releases (5.10 among them) have no list subcommand: they read the word as the name of a
// custom domain to create. 5.42.1 is the release staging's guide already asks for.
export const LEAST_CLI = [5, 42, 1];
export const ROUTES = [
  { path: '/ready', name: "API's readiness" },
  { path: '/worker/ready', name: "worker's readiness" },
];
const TIMEOUT_MS = 10_000;
const BODY_LIMIT = 200;

/** The command line's version as three numbers, or undefined when its answer names none. */
export function cliVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '');
  return match ? match.slice(1, 4).map(Number) : undefined;
}

function atLeast(version, least) {
  for (let i = 0; i < least.length; i += 1) {
    if (version[i] !== least[i]) return version[i] > least[i];
  }
  return true;
}

/** The arguments that list one service's domains in staging. */
export function listArgs(service, project) {
  return [
    'domain',
    'list',
    '--service',
    service,
    '--environment',
    ENVIRONMENT,
    '--json',
    ...(project ? ['--project', project] : []),
  ];
}

/**
 * The domains in the list subcommand's JSON answer, `{ "domains": [{ "domain", "type", ... }] }`
 * (railwayapp/cli, src/commands/domain.rs, ListOutput), or undefined when the answer is not that.
 */
export function parseList(stdout) {
  let answer;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(answer?.domains)) return undefined;
  if (!answer.domains.every((item) => typeof item?.domain === 'string' && item.domain !== ''))
    return undefined;
  return answer.domains.map((item) => ({ domain: item.domain, type: item.type }));
}

const firstLine = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');

/**
 * Lists staging's domains and asks the two readiness routes once each. `railway(args)` runs
 * Railway's command line and answers `{ status, stdout, stderr }`; `fetch` is the platform's.
 * Answers the lines to print and whether every check passed.
 *
 * @param {{
 *   railway: (args: string[]) => { status: number | null; stdout: string; stderr: string };
 *   fetch: (url: string, init: { redirect: 'manual'; signal: AbortSignal }) => Promise<Response>;
 *   project?: string;
 * }} options
 * @returns {Promise<{ ok: boolean; lines: string[] }>}
 */
export async function checkStaging({ railway, fetch, project }) {
  const lines = [];
  let ok = true;
  const fail = (line) => {
    ok = false;
    lines.push(line);
  };

  const version = railway(['--version']);
  const found = version.status === 0 ? cliVersion(version.stdout) : undefined;
  if (!found || !atLeast(found, LEAST_CLI)) {
    fail(
      `Railway's command line is ${found ? found.join('.') : 'missing or gave no version'}; this check needs ` +
        `${LEAST_CLI.join('.')} or newer, because an older one reads the list subcommand as a domain to ` +
        'create. Nothing was read.',
    );
    return { ok, lines };
  }

  const list = (service) => {
    const answer = railway(listArgs(service, project));
    const domains = answer.status === 0 ? parseList(answer.stdout) : undefined;
    if (!domains)
      fail(
        `${service}: its domains could not be listed (${firstLine(answer.stderr) ?? 'no readable answer'}).`,
      );
    return domains;
  };

  const web = list(PUBLIC_SERVICE);
  if (!web) return { ok, lines };
  // Railway's generated address is SITE_ADDRESS; a custom domain on web serves the website.
  const address = (web.find((item) => item.type === 'service') ?? web[0])?.domain;
  if (!address) {
    fail(
      `${PUBLIC_SERVICE}: no domain. Generating web's domain is a person's setup step (docs/staging.md, ` +
        'Configure and deploy, step 5); this check creates none.',
    );
    return { ok, lines };
  }
  lines.push(`${PUBLIC_SERVICE}: ${address} (listed; nothing was created)`);

  for (const service of PRIVATE_SERVICES) {
    const domains = list(service);
    if (!domains) continue;
    if (domains.length === 0) lines.push(`${service}: no public domain, as staging keeps it`);
    else
      fail(
        `${service}: public domain ${domains.map((item) => item.domain).join(', ')}. Staging keeps API and ` +
          'worker private: bring it to whoever owns staging. This check removes nothing.',
      );
  }

  for (const route of ROUTES) {
    const url = `https://${address}${route.path}`;
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: globalThis.AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await response.text();
      let status;
      try {
        status = JSON.parse(body)?.status;
      } catch {
        status = undefined;
      }
      const shown = body.replace(/\s+/g, ' ').trim().slice(0, BODY_LIMIT);
      const line = `${route.name}, ${url}: ${response.status} ${shown}`.trim();
      if (response.status === 200 && status === 'ready') lines.push(line);
      else fail(line);
    } catch (error) {
      fail(`${route.name}, ${url}: no answer (${error?.cause?.code ?? error?.name ?? 'unknown error'})`);
    }
  }
  return { ok, lines };
}

function runRailway(args) {
  const result = spawnSync('railway', args, { encoding: 'utf8', timeout: 60_000 });
  if (result.error) return { status: null, stdout: '', stderr: result.error.message };
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

async function main() {
  const { values } = parseArgs({ options: { project: { type: 'string' } }, strict: true });
  const { ok, lines } = await checkStaging({
    railway: runRailway,
    fetch: globalThis.fetch,
    project: values.project,
  });
  for (const line of lines) console.log(line);
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
