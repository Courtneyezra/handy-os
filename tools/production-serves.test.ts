/**
 * Intent: the held payment refund release merges only once the effect-key release serves production
 * and no API or worker from before it can still run or drain (docs/deploy.md, "Before the held payment
 * refund release"). It is run before the merge is offered, so it must fail closed: every
 * deployment that can still run or drain is built from a commit that contains the release, one that
 * failed to start, was removed or was skipped counts as gone, exactly one deployment built from the
 * release has instances that are not torn down, one of them running, and the check names it, no other
 * deployment has an instance that is not torn down, and anything it cannot read, place or see fails it.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkProduction } from './production-serves.mjs';

type Answer = { status: number | null; stdout: string; stderr: string };
type Deployment = { id: string; status: string; createdAt: string; meta: Record<string, unknown> | null };

const RELEASE = 'c8ec2c1a7ef190eac7289166f91391878bc9ff72';
const NEWER = '0ad2dad50b95030ad479b64e63ef1bcb8bd14eec';
const OLDER = '57593a0b7d8793dcd94ccfe4e728bee0f1962394';
/** The commits each commit contains, itself included, as `git merge-base --is-ancestor` reads them. */
const HISTORY: Record<string, string[]> = {
  [OLDER]: [OLDER],
  [RELEASE]: [OLDER, RELEASE],
  [NEWER]: [OLDER, RELEASE, NEWER],
};

/** One deployment as Railway's deployment list answers it, its meta cut to what a GitHub deploy of main carries. */
const deployment = (status: string, commit: string, meta: Record<string, unknown> = {}): Deployment => ({
  id: randomUUID(),
  status,
  createdAt: '2027-01-02T00:14:03.592Z',
  meta: { branch: 'main', commitHash: commit, reason: 'deploy', repo: 'example/handy-os', ...meta },
});

/** What production held while the release waited on main's checks: an older build serving, the release waiting. */
const waiting = () => [
  deployment('WAITING', RELEASE),
  deployment('SUCCESS', OLDER),
  deployment('REMOVED', OLDER, { isDraining: true }),
];
/** Production once the release serves: everything older removed, failed before it started, or skipped. */
const served = () => [
  deployment('SUCCESS', RELEASE),
  deployment('REMOVED', OLDER, { isDraining: true }),
  deployment('FAILED', OLDER, { queuedReason: 'Waiting for build slot' }),
  deployment('SKIPPED', OLDER, { skippedReason: 'CI check suite failed' }),
];

/**
 * Each service's active deployments, as Railway's status subcommand names them for production. A
 * deployment that reads SUCCESS runs one instance unless `instances` names its instances' statuses.
 */
const statusOf = (active: Record<string, Deployment[]>, instances: Record<string, string[]> = {}) => ({
  id: randomUUID(),
  name: 'handy-os-production',
  environments: {
    edges: [
      {
        node: {
          name: 'production',
          serviceInstances: {
            edges: Object.entries(active).map(([serviceName, deployments]) => ({
              node: {
                serviceName,
                activeDeployments: deployments.map(({ id, status, createdAt, meta }) => ({
                  id,
                  status,
                  createdAt,
                  meta,
                  deploymentStopped: status !== 'SUCCESS',
                  instances: (instances[id] ?? (status === 'SUCCESS' ? ['RUNNING'] : [])).map((instance) => ({
                    id: randomUUID(),
                    status: instance,
                  })),
                })),
              },
            })),
          },
        },
      },
    ],
  },
});

/** Railway counts active what can run or drain; the test names it per service when that differs. */
const activeOf = (listed: Deployment[]) =>
  listed.filter((item) => !['REMOVED', 'FAILED', 'SKIPPED'].includes(item.status));

/** Railway's command line as the check sees it: each service's deployments, and production's status. */
function fakeRailway(
  listings: Record<string, Deployment[] | string>,
  status?: ReturnType<typeof statusOf> | string,
) {
  const calls: string[][] = [];
  const railway = (args: string[]): Answer => {
    calls.push(args);
    if (args[0] === 'status') {
      const answer =
        status ??
        statusOf(
          Object.fromEntries(
            Object.entries(listings).flatMap(([service, listed]) =>
              typeof listed === 'string' ? [] : [[service, activeOf(listed)]],
            ),
          ),
        );
      return { status: 0, stdout: typeof answer === 'string' ? answer : JSON.stringify(answer), stderr: '' };
    }
    const service = args[args.indexOf('--service') + 1] ?? '';
    const listed = listings[service];
    if (listed === undefined) return { status: 1, stdout: '', stderr: `Service "${service}" not found.\n` };
    return {
      status: 0,
      stdout: typeof listed === 'string' ? listed : JSON.stringify(listed, null, 2),
      stderr: '',
    };
  };
  return { railway, calls };
}

/** git as the check asks it: the release's full commit, and whether one commit contains another. */
function fakeGit(history: Record<string, string[]> = HISTORY) {
  return (args: string[]): Answer => {
    if (args[0] === 'rev-parse') {
      const named = args.at(-1)!.replace('^{commit}', '');
      const full = Object.keys(history).find((commit) => commit.startsWith(named));
      return full ? { status: 0, stdout: `${full}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' };
    }
    const [, , base, commit] = args;
    const contains = history[commit!];
    if (!contains) return { status: 128, stdout: '', stderr: `fatal: Not a valid commit name ${commit}\n` };
    return { status: contains.includes(base!) ? 0 : 1, stdout: '', stderr: '' };
  };
}

const check = (railway: (args: string[]) => Answer, git = fakeGit()) =>
  checkProduction({ railway, git, contains: RELEASE.slice(0, 9) });

/** What the check says of a service one deployment serves alone, of `live` of `listed` that can still run. */
const servesAlone = (service: string, serving: Deployment, live: number, listed: number) =>
  `${service}: deployment ${serving.id} (built from ${String(serving.meta?.commitHash).slice(0, 10)}) is the one serving deployment: it has an instance running, and no other deployment has one that can run. ${live} of ${listed} listed can still run or drain, each built from a commit that contains c8ec2c1a7e.`;

describe('the production release check', () => {
  it('passes once the release serves and everything older was removed, failed to start or was skipped', () => {
    const [api, worker] = [served(), [deployment('WAITING', NEWER), ...served()]];
    const { railway, calls } = fakeRailway({ api, worker });

    const result = check(railway);

    expect(result).toEqual({
      ok: true,
      lines: [servesAlone('api', api[0]!, 1, 4), servesAlone('worker', worker[1]!, 2, 5)],
    });
    expect(calls).toEqual([
      ['status', '--project', 'handy-os-production', '--environment', 'production', '--json'],
      ...['api', 'worker'].map((service) => [
        'deployment',
        'list',
        '--service',
        service,
        '--environment',
        'production',
        '--project',
        'handy-os-production',
        '--limit',
        '1000',
        '--json',
      ]),
    ]);
  });

  it('fails while an older build still serves and the release waits, naming the older deployment', () => {
    const [api, worker] = [waiting(), served()];
    const { railway } = fakeRailway({ api, worker });

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([
      `api: deployment ${api[1]!.id} (SUCCESS, built from 57593a0b7d) can still run or drain, and its commit is older than c8ec2c1a7e.`,
      servesAlone('worker', worker[0]!, 1, 4),
    ]);
  });

  it.each([
    'REMOVING',
    'CRASHED',
    'SLEEPING',
    'QUEUED',
    'WAITING',
    'BUILDING',
    'INITIALIZING',
    'DEPLOYING',
    'NEEDS_APPROVAL',
    'Other("PAUSED")',
  ])('fails on an older build that reads %s, which can still run or drain', (status) => {
    const older = deployment(status, OLDER);
    const { railway } = fakeRailway({ api: served(), worker: [older, ...served()] });

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toContain(
      `worker: deployment ${older.id} (${status}, built from 57593a0b7d) can still run or drain, and its commit is older than c8ec2c1a7e.`,
    );
  });

  it('fails when nothing serves, though nothing older can run', () => {
    const worker = served();
    const { railway } = fakeRailway({
      api: [deployment('DEPLOYING', RELEASE), deployment('CRASHED', NEWER)],
      worker,
    });

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([
      'api: no deployment is serving: none reads SUCCESS.',
      servesAlone('worker', worker[0]!, 1, 4),
    ]);
  });

  it.each([
    [
      'names no commit',
      { commitHash: undefined },
      'can still run or drain and names no commit it was built from.',
    ],
    [
      'names a commit that is not a full one',
      { commitHash: 'c8ec2c1a7e' },
      'can still run or drain and names no commit it was built from.',
    ],
    [
      'names a commit this checkout does not have',
      { commitHash: 'e1a0b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3' },
      'can still run or drain, and its commit is not in this checkout: fetch main, then check again.',
    ],
  ])('fails on a serving deployment that %s', (_case, meta, says) => {
    const unplaced = deployment('SUCCESS', RELEASE, meta);
    const { railway } = fakeRailway({ api: [unplaced, ...served().slice(1)], worker: served() });

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines[0]).toMatch(new RegExp(`^api: deployment ${unplaced.id} \\(SUCCESS.*`));
    expect(result.lines[0]!.endsWith(says)).toBe(true);
  });

  it('fails on a deployment Railway counts active that is older than the listing shows', () => {
    const api = served();
    const unlisted = deployment('REMOVING', OLDER);
    const { railway } = fakeRailway(
      { api, worker: served() },
      statusOf({ api: [...activeOf(api), unlisted], worker: activeOf(served()) }),
    );

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toContain(
      `api: deployment ${unlisted.id} is active and older than the 4 listed, so it was not checked.`,
    );
  });

  it('fails while the release reads SUCCESS but none of its instances runs', () => {
    const [api, worker] = [served(), served()];
    const { railway } = fakeRailway(
      { api, worker },
      statusOf({ api: activeOf(api), worker: activeOf(worker) }, { [api[0]!.id]: ['INITIALIZING'] }),
    );

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([
      'api: no deployment built from a commit that contains c8ec2c1a7e has a running instance.',
      servesAlone('worker', worker[0]!, 1, 4),
    ]);
  });

  it('fails while two deployments built from the release both have instances that can run, naming each', () => {
    // A newer deploy of main started beside the release's deployment before the release's was torn down.
    const [api, worker] = [[deployment('SUCCESS', NEWER), ...served()], served()];
    const { railway } = fakeRailway(
      { api, worker },
      statusOf({ api: activeOf(api), worker: activeOf(worker) }, { [api[1]!.id]: ['RUNNING', 'REMOVED'] }),
    );

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([
      `api: 2 deployments built from a commit that contains c8ec2c1a7e have instances that can run (${api[0]!.id}: RUNNING; ${api[1]!.id}: RUNNING), so no one deployment serves it.`,
      servesAlone('worker', worker[0]!, 1, 4),
    ]);
  });

  it('names the one deployment of the release left running once the other has every instance torn down', () => {
    const [api, worker] = [[deployment('SUCCESS', NEWER), ...served()], served()];
    const { railway } = fakeRailway(
      { api, worker },
      statusOf({ api: activeOf(api), worker: activeOf(worker) }, { [api[1]!.id]: ['REMOVED'] }),
    );

    const result = check(railway);

    expect(result).toEqual({
      ok: true,
      lines: [servesAlone('api', api[0]!, 2, 5), servesAlone('worker', worker[0]!, 1, 4)],
    });
  });

  it('fails while an older deployment the listing reads as removed still runs an instance beside the release', () => {
    const [api, worker] = [served(), served()];
    const removed = worker[1]!;
    const { railway } = fakeRailway(
      { api, worker },
      statusOf(
        { api: activeOf(api), worker: [...activeOf(worker), removed] },
        { [removed.id]: ['REMOVED', 'RUNNING'] },
      ),
    );

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([
      servesAlone('api', api[0]!, 1, 4),
      `worker: deployment ${removed.id} (REMOVED) still has an instance that can run (RUNNING), and it is not a serving deployment built from a commit that contains c8ec2c1a7e.`,
    ]);
  });

  it.each([
    ['is not signed in', 'Unauthorized. Please login with `railway login`', 'no readable answer'],
    ['answers something other than a list', '{"deployments": []}', 'no readable answer'],
    [
      'lists a deployment without its status',
      JSON.stringify([{ id: randomUUID(), createdAt: '2027-01-02T00:14:03.592Z', meta: null }]),
      'no readable answer',
    ],
  ])("fails when a service's listing %s", (_case, listing) => {
    const { railway } = fakeRailway({ api: listing, worker: served() });

    const result = check(railway);

    expect(result.ok).toBe(false);
    expect(result.lines).toContain('api: its deployments could not be listed (no readable answer).');
  });

  it('fails when a service is missing, or when which deployments are active, or their instances, cannot be read', () => {
    const missing = check(fakeRailway({ worker: served() }).railway);
    expect(missing.ok).toBe(false);
    expect(missing.lines).toContain('api: its deployments could not be listed (Service "api" not found.).');

    const unread = check(fakeRailway({ api: served(), worker: served() }, 'Unauthorized').railway);
    expect(unread).toEqual({
      ok: false,
      lines: ['Which deployments Railway counts active could not be read (no readable answer).'],
    });

    const [api, worker] = [served(), served()];
    const status = statusOf({ api: activeOf(api), worker: activeOf(worker) });
    delete (
      status.environments.edges[0]!.node.serviceInstances.edges[0]!.node.activeDeployments[0] as {
        instances?: unknown;
      }
    ).instances;
    const unseen = check(fakeRailway({ api, worker }, status).railway);
    expect(unseen).toEqual({
      ok: false,
      lines: ['Which deployments Railway counts active could not be read (no readable answer).'],
    });
  });

  it('reads nothing when the release is not a commit in this checkout', () => {
    const { railway, calls } = fakeRailway({ api: served(), worker: served() });

    const result = check(railway, fakeGit({ [OLDER]: [OLDER] }));

    expect(result).toEqual({
      ok: false,
      lines: ['c8ec2c1a7 is not a commit in this checkout: fetch main, then check again. Nothing was read.'],
    });
    expect(calls).toEqual([]);
  });
});

describe('the production release command', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'production-serves-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  /** A repository of two commits, the release and one after it, and the two commits' names. */
  const repository = () => {
    const folder = join(scratch, 'repo');
    const git = (...args: string[]) =>
      spawnSync(
        'git',
        ['-c', 'user.name=Release check', '-c', 'user.email=release-check@example.invalid', ...args],
        { cwd: folder, encoding: 'utf8' },
      ).stdout.trim();
    spawnSync('git', ['init', '--quiet', folder]);
    git('commit', '--allow-empty', '--quiet', '-m', 'the release');
    const release = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '--quiet', '-m', 'after the release');
    return { folder, release, after: git('rev-parse', 'HEAD') };
  };

  it("runs Railway's status and deployment list from the path, and exits 0 only once the release serves", () => {
    const { folder, release, after } = repository();
    const log = join(scratch, 'calls.log');
    const fake = join(scratch, 'railway');
    const listing = join(scratch, 'listing.json');
    const status = join(scratch, 'status.json');
    writeFileSync(
      fake,
      [
        '#!/bin/sh',
        'printf "%s\\n" "$*" >> "$RAILWAY_CALLS"',
        'case "$1" in',
        '  status) cat "$RAILWAY_STATUS" ;;',
        '  deployment) cat "$RAILWAY_LISTING" ;;',
        '  *) exit 2 ;;',
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(fake, 0o755);
    /** The command, run in the repository for a release while Railway lists these deployments for both services. */
    const run = (contains: string, deployments: Deployment[]) => {
      writeFileSync(listing, JSON.stringify(deployments));
      const active = activeOf(deployments);
      writeFileSync(status, JSON.stringify(statusOf({ api: active, worker: active })));
      return spawnSync(
        process.execPath,
        [join(import.meta.dirname, 'production-serves.mjs'), '--contains', contains],
        {
          cwd: folder,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${scratch}:${process.env.PATH}`,
            RAILWAY_CALLS: log,
            RAILWAY_LISTING: listing,
            RAILWAY_STATUS: status,
          },
        },
      );
    };

    const serving = deployment('SUCCESS', after);
    const passed = run(release, [serving, deployment('REMOVED', release)]);
    expect(passed.status).toBe(0);
    expect(passed.stdout).toContain(
      `api: deployment ${serving.id} (built from ${after.slice(0, 10)}) is the one serving deployment: it has an instance running, and no other deployment has one that can run. 1 of 2 listed can still run or drain, each built from a commit that contains ${release.slice(0, 10)}.`,
    );

    const older = deployment('SUCCESS', release);
    const failed = run(after, [deployment('WAITING', after), older]);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain(
      `api: deployment ${older.id} (SUCCESS, built from ${release.slice(0, 10)}) can still run or drain, and its commit is older than ${after.slice(0, 10)}.`,
    );
    expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toEqual(
      Array.from({ length: 2 }, () => [
        'status --project handy-os-production --environment production --json',
        'deployment list --service api --environment production --project handy-os-production --limit 1000 --json',
        'deployment list --service worker --environment production --project handy-os-production --limit 1000 --json',
      ]).flat(),
    );
  });
});
