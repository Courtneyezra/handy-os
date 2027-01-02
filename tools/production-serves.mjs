// Checks, reading only, that every production API and worker deployment that can still run or drain is
// built from a commit that contains a given release (docs/deploy.md, "Before the held payment refund
// release"). It fails closed: a listing it cannot read, a deployment that can still run whose commit
// it cannot place, no deployment serving, and a deployment Railway counts active that the listing does
// not show each fail it. It runs Railway's deployment list and status, and git's merge-base; Node's
// own modules only, so it installs nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const ENVIRONMENT = 'production';
/** The production project's name, as `deploy/railway/production/railway.ts` creates it. */
export const PROJECT = 'handy-os-production';
export const SERVICES = ['api', 'worker'];
// The command line's most. Railway answers with the newest hundred whatever is asked, so the status
// read below proves that every deployment it counts active is among those listed.
export const LIMIT = 1000;
/**
 * The statuses of a deployment that can never run or drain again: removed, failed to build or to
 * start, or skipped before it was built. Any other status, one this check does not know included, can.
 */
export const INACTIVE = new Set(['REMOVED', 'FAILED', 'SKIPPED']);
const COMMIT = /^[0-9a-f]{40}$/;

export function listArgs(service, project) {
  return [
    'deployment',
    'list',
    '--service',
    service,
    '--environment',
    ENVIRONMENT,
    '--project',
    project,
    '--limit',
    String(LIMIT),
    '--json',
  ];
}

/** The arguments that read the production environment's services, with the deployments each has active. */
export function statusArgs(project) {
  return ['status', '--project', project, '--environment', ENVIRONMENT, '--json'];
}

const parse = (stdout) => {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
};

/**
 * The deployments in the list subcommand's JSON answer, `[{ "id", "status", "createdAt", "meta" }]`
 * (railwayapp/cli, src/commands/deployment.rs, DeploymentOutput), or undefined when it is not that.
 */
export function parseList(stdout) {
  const answer = parse(stdout);
  if (!Array.isArray(answer)) return undefined;
  const read = (item) =>
    typeof item?.id === 'string' && item.id !== '' && typeof item.status === 'string' && item.status !== '';
  if (!answer.every(read)) return undefined;
  return answer.map((item) => ({
    id: item.id,
    status: item.status,
    commit: typeof item.meta?.commitHash === 'string' ? item.meta.commitHash : undefined,
  }));
}

/**
 * The ids of the deployments Railway counts active for each service in production, from the status
 * subcommand's JSON answer (railwayapp/cli, src/gql/queries/strings/EnvironmentInstances.graphql), or
 * undefined when it is not that.
 */
export function parseActive(stdout) {
  const environments = parse(stdout)?.environments?.edges;
  if (!Array.isArray(environments)) return undefined;
  const production = environments.filter((edge) => edge?.node?.name === ENVIRONMENT);
  if (production.length !== 1) return undefined;
  const instances = production[0].node.serviceInstances?.edges;
  if (!Array.isArray(instances)) return undefined;
  const active = new Map();
  for (const edge of instances) {
    const { serviceName, activeDeployments } = edge?.node ?? {};
    if (typeof serviceName !== 'string' || !Array.isArray(activeDeployments)) return undefined;
    if (!activeDeployments.every((item) => typeof item?.id === 'string' && item.id !== '')) return undefined;
    active.set(
      serviceName,
      activeDeployments.map((item) => item.id),
    );
  }
  return active;
}

const firstLine = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
const short = (commit) => commit.slice(0, 10);

/**
 * Lists production's API and worker deployments and places each one that can still run or drain
 * against the release. `railway(args)` and `git(args)` run those command lines and answer
 * `{ status, stdout, stderr }`. Answers the lines to print and whether the release serves production
 * with nothing older left.
 *
 * @param {{
 *   railway: (args: string[]) => { status: number | null; stdout: string; stderr: string };
 *   git: (args: string[]) => { status: number | null; stdout: string; stderr: string };
 *   contains: string;
 *   project?: string;
 * }} options
 * @returns {{ ok: boolean; lines: string[] }}
 */
export function checkProduction({ railway, git, contains, project = PROJECT }) {
  const lines = [];
  let ok = true;
  const fail = (line) => {
    ok = false;
    lines.push(line);
  };

  const release = git(['rev-parse', '--verify', '--quiet', `${contains}^{commit}`]);
  const base = release.status === 0 ? release.stdout.trim() : '';
  if (!COMMIT.test(base)) {
    fail(`${contains} is not a commit in this checkout: fetch main, then check again. Nothing was read.`);
    return { ok, lines };
  }

  const status = railway(statusArgs(project));
  const active = status.status === 0 ? parseActive(status.stdout) : undefined;
  if (!active)
    fail(
      `Which deployments Railway counts active could not be read (${firstLine(status.stderr) ?? 'no readable answer'}).`,
    );

  for (const service of SERVICES) {
    const answer = railway(listArgs(service, project));
    const deployments = answer.status === 0 ? parseList(answer.stdout) : undefined;
    if (!deployments) {
      fail(
        `${service}: its deployments could not be listed (${firstLine(answer.stderr) ?? 'no readable answer'}).`,
      );
      continue;
    }
    const faults = lines.length;
    const live = deployments.filter((deployment) => !INACTIVE.has(deployment.status));
    for (const deployment of live) {
      const named = `${service}: deployment ${deployment.id} (${deployment.status}`;
      if (!deployment.commit || !COMMIT.test(deployment.commit)) {
        fail(`${named}) can still run or drain and names no commit it was built from.`);
        continue;
      }
      const placed = git(['merge-base', '--is-ancestor', base, deployment.commit]).status;
      const built = `${named}, built from ${short(deployment.commit)}) can still run or drain`;
      if (placed === 1) fail(`${built}, and its commit is older than ${short(base)}.`);
      else if (placed !== 0)
        fail(`${built}, and its commit is not in this checkout: fetch main, then check again.`);
    }
    if (!live.some((deployment) => deployment.status === 'SUCCESS'))
      fail(`${service}: no deployment is serving: none reads SUCCESS.`);
    if (active) {
      const listed = new Set(deployments.map((deployment) => deployment.id));
      const counted = active.get(service);
      if (!counted) fail(`${service}: Railway's status names no such service in ${ENVIRONMENT}.`);
      for (const id of (counted ?? []).filter((item) => !listed.has(item)))
        fail(
          `${service}: deployment ${id} is active and older than the ${deployments.length} listed, so it was not checked.`,
        );
    }
    if (lines.length === faults && active)
      lines.push(
        `${service}: ${live.length} of ${deployments.length} listed can still run or drain, each built from a commit that contains ${short(base)}.`,
      );
  }
  return { ok, lines };
}

const runner = (program) => (args) => {
  const result = spawnSync(program, args, { encoding: 'utf8', timeout: 60_000 });
  if (result.error) return { status: null, stdout: '', stderr: result.error.message };
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

function main() {
  const { values } = parseArgs({
    options: { contains: { type: 'string' }, project: { type: 'string' } },
    strict: true,
  });
  if (!values.contains) {
    console.log('Name the release commit: --contains <commit>.');
    process.exitCode = 2;
    return;
  }
  const { ok, lines } = checkProduction({
    railway: runner('railway'),
    git: runner('git'),
    contains: values.contains,
    project: values.project,
  });
  for (const line of lines) console.log(line);
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
