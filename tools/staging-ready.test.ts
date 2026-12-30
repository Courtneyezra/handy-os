/**
 * Intent: staging's web address is found, and the API's and the worker's readiness are checked
 * through it, without ever creating a domain (docs/staging.md, "Find the web address and check
 * readiness"). The check runs only Railway's version and its domain list subcommand in staging,
 * passes only when web has a domain, API and worker have none and /ready and /worker/ready answer
 * ready, and refuses a command line old enough to read `list` as a domain to create.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkStaging } from './staging-ready.mjs';

type Answer = { status: number | null; stdout: string; stderr: string };
type Domain = {
  id: string;
  domain: string;
  type: 'service' | 'custom';
  targetPort: number;
  syncStatus: string;
};

const generated = (domain: string): Domain => ({
  id: `id-${domain}`,
  domain,
  type: 'service',
  targetPort: 8080,
  syncStatus: 'ACTIVE',
});
const custom = (domain: string): Domain => ({ ...generated(domain), type: 'custom' });

const WEB = 'web-staging.invalid';
const listing = (service: string) => [
  'domain',
  'list',
  '--service',
  service,
  '--environment',
  'staging',
  '--json',
];

/** Railway's command line as the check sees it: its version, and each service's domains in staging. */
function fakeRailway(
  domains: Record<string, Domain[] | string>,
  version: Answer | string = 'railway 5.77.0',
) {
  const calls: string[][] = [];
  const railway = (args: string[]): Answer => {
    calls.push(args);
    if (args[0] === '--version')
      return typeof version === 'string' ? { status: 0, stdout: `${version}\n`, stderr: '' } : version;
    const service = args[args.indexOf('--service') + 1] ?? '';
    const listed = domains[service];
    if (listed === undefined) return { status: 1, stdout: '', stderr: `Service "${service}" not found.\n` };
    const stdout = typeof listed === 'string' ? listed : JSON.stringify({ domains: listed }, null, 2);
    return { status: 0, stdout, stderr: '' };
  };
  return { railway, calls };
}

/** The web service's answers by path; a path with none does not answer at all. */
function fakeWeb(answers: Record<string, [number, string]>) {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const answer = answers[new URL(url).pathname];
    if (!answer) throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    return new Response(answer[1], { status: answer[0] });
  };
  return { fetch, asked };
}

const READY: Record<string, [number, string]> = {
  '/ready': [200, '{"status":"ready"}'],
  '/worker/ready': [200, '{"status":"ready"}'],
};

describe('the staging readiness check', () => {
  it('passes when web has a domain, API and worker have none, and both routes answer ready', async () => {
    const { railway, calls } = fakeRailway({ web: [generated(WEB)], api: [], worker: [] });
    const web = fakeWeb(READY);
    const result = await checkStaging({ railway, fetch: web.fetch });
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual([
      `web: ${WEB} (listed; nothing was created)`,
      'api: no public domain, as staging keeps it',
      'worker: no public domain, as staging keeps it',
      `API's readiness, https://${WEB}/ready: 200 {"status":"ready"}`,
      `worker's readiness, https://${WEB}/worker/ready: 200 {"status":"ready"}`,
    ]);
    expect(calls).toEqual([['--version'], listing('web'), listing('api'), listing('worker')]);
    expect(web.asked).toEqual([`https://${WEB}/ready`, `https://${WEB}/worker/ready`]);
  });

  it.each(['api', 'worker'])('names a public domain on %s, and removes nothing', async (service) => {
    const { railway, calls } = fakeRailway({
      web: [generated(WEB)],
      api: [],
      worker: [],
      [service]: [generated(`${service}-staging.invalid`)],
    });
    const result = await checkStaging({ railway, fetch: fakeWeb(READY).fetch });
    expect(result.ok).toBe(false);
    expect(result.lines).toContain(
      `${service}: public domain ${service}-staging.invalid. Staging keeps API and worker private: bring it ` +
        'to whoever owns staging. This check removes nothing.',
    );
    expect(calls).toEqual([['--version'], listing('web'), listing('api'), listing('worker')]);
  });

  it.each([
    [
      'the worker is not ready',
      '/worker/ready',
      [503, '{"status":"not ready"}'],
      '503 {"status":"not ready"}',
    ],
    ['the API answers 200 without saying ready', '/ready', [200, 'ok'], '200 ok'],
    ['the API sends the request elsewhere', '/ready', [302, ''], '302'],
  ] as const)('fails when %s', async (_case, path, answer, shown) => {
    const { railway } = fakeRailway({ web: [generated(WEB)], api: [], worker: [] });
    const result = await checkStaging({
      railway,
      fetch: fakeWeb({ ...READY, [path]: [...answer] }).fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.lines.find((line) => line.includes(`https://${WEB}${path}:`))).toMatch(
      new RegExp(`: ${shown.replace(/[{}]/g, '\\$&')}$`),
    );
  });

  it('fails when the web address does not answer', async () => {
    const { railway } = fakeRailway({ web: [generated(WEB)], api: [], worker: [] });
    const result = await checkStaging({ railway, fetch: fakeWeb({}).fetch });
    expect(result.ok).toBe(false);
    expect(result.lines).toContain(`API's readiness, https://${WEB}/ready: no answer (ENOTFOUND)`);
  });

  it.each([
    ['5.10.0, whose domain command has no list subcommand', 'railway 5.10.0'],
    ['5.42.0', 'railway 5.42.0'],
    ['missing', { status: null, stdout: '', stderr: 'spawnSync railway ENOENT' }],
  ] as const)('refuses a command line that is %s, before listing anything', async (_case, version) => {
    const { railway, calls } = fakeRailway({ web: [generated(WEB)], api: [], worker: [] }, version);
    const web = fakeWeb(READY);
    const result = await checkStaging({ railway, fetch: web.fetch });
    expect(result.ok).toBe(false);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatch(/needs 5\.42\.1 or newer.*Nothing was read\.$/);
    expect(calls).toEqual([['--version']]);
    expect(web.asked).toEqual([]);
  });

  it('creates nothing when web has no domain, and asks no route', async () => {
    const { railway, calls } = fakeRailway({ web: [], api: [], worker: [] });
    const web = fakeWeb(READY);
    const result = await checkStaging({ railway, fetch: web.fetch });
    expect(result.ok).toBe(false);
    expect(result.lines).toEqual([
      "web: no domain. Generating web's domain is a person's setup step (docs/staging.md, Configure and " +
        'deploy, step 5); this check creates none.',
    ]);
    expect(calls).toEqual([['--version'], listing('web')]);
    expect(web.asked).toEqual([]);
  });

  it("uses web's generated address over a custom domain, which serves the website", async () => {
    const { railway } = fakeRailway({
      web: [custom('website-staging.invalid'), generated(WEB)],
      api: [],
      worker: [],
    });
    const web = fakeWeb(READY);
    expect((await checkStaging({ railway, fetch: web.fetch })).ok).toBe(true);
    expect(web.asked).toEqual([`https://${WEB}/ready`, `https://${WEB}/worker/ready`]);
  });

  it('names the project in every listing when one is given', async () => {
    const { railway, calls } = fakeRailway({ web: [generated(WEB)], api: [], worker: [] });
    await checkStaging({ railway, fetch: fakeWeb(READY).fetch, project: 'project-1' });
    expect(calls.slice(1)).toEqual(
      ['web', 'api', 'worker'].map((service) => [...listing(service), '--project', 'project-1']),
    );
  });

  it('fails on a listing that fails or answers something else', async () => {
    const unread = fakeRailway({ web: 'Not logged in' });
    const first = await checkStaging({ railway: unread.railway, fetch: fakeWeb(READY).fetch });
    expect(first.ok).toBe(false);
    expect(first.lines).toEqual(['web: its domains could not be listed (no readable answer).']);

    const missing = fakeRailway({ web: [generated(WEB)], worker: [] });
    const second = await checkStaging({ railway: missing.railway, fetch: fakeWeb(READY).fetch });
    expect(second.ok).toBe(false);
    expect(second.lines).toContain('api: its domains could not be listed (Service "api" not found.).');
  });
});

describe('the staging readiness command', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'staging-ready-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("runs Railway's command line from the path, with only the list subcommand, and exits 1 on a fault", () => {
    const log = join(scratch, 'calls.log');
    const fake = join(scratch, 'railway');
    writeFileSync(
      fake,
      [
        '#!/bin/sh',
        'printf "%s\\n" "$*" >> "$RAILWAY_CALLS"',
        'case "$1" in',
        '  --version) echo "railway 5.77.0" ;;',
        '  domain) echo \'{"domains": []}\' ;;',
        '  *) exit 2 ;;',
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(fake, 0o755);
    const run = spawnSync(process.execPath, [join(import.meta.dirname, 'staging-ready.mjs')], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${scratch}:${process.env.PATH}`, RAILWAY_CALLS: log },
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("web: no domain. Generating web's domain is a person's setup step");
    expect(readFileSync(log, 'utf8')).toBe(
      '--version\ndomain list --service web --environment staging --json\n',
    );
  });
});
