// Checks, reading only, that production's API and worker are each served by one deployment, built from
// a commit that contains a given release, and by nothing else (docs/deploy.md, "Before the held payment
// refund release"), and names that deployment. It fails closed: a listing it cannot read, a deployment
// that can still run whose commit it cannot place, no deployment serving, a deployment Railway counts
// active that the listing does not show, a serving deployment with no running instance, an instance of
// any other deployment that is not torn down, and two deployments of the release with such instances
// each fail it. It runs Railway's deployment list and status, and git's merge-base; Node's own modules
// only, so it installs nothing. It reads one moment: nothing it reads stops a deployment starting later.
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
/** The one status Railway gives an instance it has torn down. An instance in any other can run or drain. */
export const TORN_DOWN = 'REMOVED';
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
 * The deployments Railway counts active for each service in production, each with its instances'
 * statuses, from the status subcommand's JSON answer (railwayapp/cli,
 * src/gql/queries/strings/EnvironmentInstances.graphql), or undefined when it is not that.
 */
export function parseActive(stdout) {
  const environments = parse(stdout)?.environments?.edges;
  if (!Array.isArray(environments)) return undefined;
  const production = environments.filter((edge) => edge?.node?.name === ENVIRONMENT);
  if (production.length !== 1) return undefined;
  const services = production[0].node.serviceInstances?.edges;
  if (!Array.isArray(services)) return undefined;
  const text = (value) => typeof value === 'string' && value !== '';
  const read = (item) =>
    text(item?.id) &&
    text(item.status) &&
    Array.isArray(item.instances) &&
    item.instances.every((instance) => text(instance?.status));
  const active = new Map();
  for (const edge of services) {
    const { serviceName, activeDeployments } = edge?.node ?? {};
    if (typeof serviceName !== 'string' || !Array.isArray(activeDeployments)) return undefined;
    if (!activeDeployments.every(read)) return undefined;
    active.set(
      serviceName,
      activeDeployments.map((item) => ({
        id: item.id,
        status: item.status,
        instances: item.instances.map((instance) => instance.status),
      })),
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
 * Lists production's API and worker deployments, places each one that can still run or drain against
 * the release, and reads which deployments have instances running. `railway(args)` and `git(args)` run
 * those command lines and answer `{ status, stdout, stderr }`. Answers the lines to print and whether
 * a deployment built from the release runs each service with nothing older left.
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
    const qualifying = new Map();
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
      else if (deployment.status === 'SUCCESS') qualifying.set(deployment.id, deployment.commit);
    }
    if (!live.some((deployment) => deployment.status === 'SUCCESS'))
      fail(`${service}: no deployment is serving: none reads SUCCESS.`);
    if (active) {
      const listed = new Set(deployments.map((deployment) => deployment.id));
      const counted = active.get(service);
      if (!counted) fail(`${service}: Railway's status names no such service in ${ENVIRONMENT}.`);
      for (const { id } of (counted ?? []).filter((item) => !listed.has(item.id)))
        fail(
          `${service}: deployment ${id} is active and older than the ${deployments.length} listed, so it was not checked.`,
        );
      // A deployment's status says what Railway means it to do; its instances say what is running.
      // A release that reads SUCCESS may not have started, and one that reads REMOVED may still drain.
      let serving;
      if (counted && qualifying.size > 0) {
        const up = counted
          .map((item) => ({ ...item, up: item.instances.filter((instance) => instance !== TORN_DOWN) }))
          .filter((item) => item.up.length > 0);
        for (const item of up.filter((entry) => !qualifying.has(entry.id)))
          fail(
            `${service}: deployment ${item.id} (${item.status}) still has an instance that can run (${item.up.join(', ')}), and it is not a serving deployment built from a commit that contains ${short(base)}.`,
          );
        const ours = up.filter((entry) => qualifying.has(entry.id));
        if (ours.length > 1)
          fail(
            `${service}: ${ours.length} deployments built from a commit that contains ${short(base)} have instances that can run (${ours.map((item) => `${item.id}: ${item.up.join(', ')}`).join('; ')}), so no one deployment serves it.`,
          );
        else if (!ours[0]?.instances.includes('RUNNING'))
          fail(
            `${service}: no deployment built from a commit that contains ${short(base)} has a running instance.`,
          );
        else serving = ours[0];
      }
      if (serving && lines.length === faults)
        lines.push(
          `${service}: deployment ${serving.id} (built from ${short(qualifying.get(serving.id))}) is the one serving deployment: it has an instance running, and no other deployment has one that can run. ${live.length} of ${deployments.length} listed can still run or drain, each built from a commit that contains ${short(base)}.`,
        );
    }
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
