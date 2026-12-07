// The production error sweep (docs/error-sweep.md). It reads nothing itself: `plan` writes the log
// reads a window needs, `split` halves a read that came back full, and `group` turns the saved files
// into masked groups, each tagged err-xxxxxxxx. Node's own modules only, so a sweep installs nothing.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isStructured, isoTime, joinLines, namingText, parseDeployments, parseRead } from './logs.mjs';
import { mask, normalForm } from './mask.mjs';

export const SERVICES = ['api', 'worker', 'web', 'vroom'];
// The one service the public reaches, so the one whose request log shows a person's failed request.
const PUBLIC_SERVICE = 'web';
const LINE_LIMIT = 1000;
const DEPLOYMENT_LIMIT = 100;
const OVERLAP_MS = 15 * 60_000;
const FIRST_WINDOW_MS = 24 * 60 * 60_000;
// A release waits for the checks and builds before it takes over, so the one before it is still
// serving well after it was created.
const RELEASE_LAG_MS = 6 * 60 * 60_000;
const SHORTEST_SPLIT_MS = 2_000;
const SERVED = new Set(['SUCCESS', 'REMOVED', 'CRASHED', 'SLEEPING']);
const BROKEN = new Set(['FAILED', 'CRASHED']);
const SAMPLES = 3;
const SAMPLE_LENGTH = 1_500;
// A fixed route's segment: lowercase words, a version or a file's name. An id or a token is not one.
const ROUTE_WORD = /^(?:v\d|\.?[a-z]+(?:[-_][a-z]+)*(?:\.[a-z0-9]{2,5})?)$/;
const LONGEST_ROUTE_WORD = 30;
const PAID_PATHS = fileURLToPath(new URL('../../docs/error-sweep.md', import.meta.url));

/** A refusal whose words are this script's own, so they are safe to print. */
export class SweepError extends Error {}

export function windowFor(last, until) {
  const end = new Date(until);
  const start = last ? new Date(new Date(last) - OVERLAP_MS) : new Date(end - FIRST_WINDOW_MS);
  if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime()) || start >= end)
    throw new SweepError('the window is not two times in order');
  return { since: start.toISOString(), until: end.toISOString() };
}

/** A saved file and the exit code of the command that wrote it. Neither may be assumed. */
function saved(dir, file, source) {
  const at = path.join(dir, file);
  for (const needed of [at, `${at}.exit`])
    if (!fs.existsSync(needed))
      throw new SweepError(`missing source: ${source} (${path.basename(needed)} is not there)`);
  const exit = fs.readFileSync(`${at}.exit`, 'utf8').trim();
  return { raw: fs.readFileSync(at, 'utf8'), exit: exit === '' ? NaN : Number(exit) };
}

/** The deployments whose logs can hold a line from the window. */
export function liveDeployments(rows, window) {
  const from = new Date(new Date(window.since) - RELEASE_LAG_MS).toISOString();
  const before = rows.filter((row) => row.createdAt <= window.until && row.status !== 'SKIPPED');
  const recent = before.filter((row) => row.createdAt >= from);
  const older = before.find((row) => row.createdAt < from && SERVED.has(row.status));
  return older ? [...recent, older] : recent;
}

const readName = (service, kind, deploymentId, since) =>
  `${service}-${kind}-${deploymentId}-${since.replace(/\D/g, '')}.log`;

function newRead(service, kind, deploymentId, since, until) {
  return {
    service,
    kind,
    deploymentId,
    since,
    until,
    lines: LINE_LIMIT,
    file: readName(service, kind, deploymentId, since),
  };
}

export function planReads(dir, window) {
  const lists = [];
  const deployments = [];
  const reads = [];
  for (const service of SERVICES) {
    const source = `${service} deployments`;
    const { raw, exit } = saved(dir, `deployments-${service}.txt`, source);
    const rows = parseDeployments(raw, exit);
    if (!rows) {
      lists.push({ service, status: 'could not read' });
      continue;
    }
    const from = new Date(new Date(window.since) - RELEASE_LAG_MS).toISOString();
    const short = rows.length >= DEPLOYMENT_LIMIT && rows.at(-1).createdAt > from;
    lists.push({ service, status: short ? 'cut short' : 'read' });
    const live = liveDeployments(rows, window);
    for (const row of live) {
      // A release can fail well after it was created, so failures as old as the release lag count again;
      // older ones were an earlier sweep's to see, unless it is what the service is now.
      const broken = BROKEN.has(row.status) && (row.createdAt >= from || row === rows[0]);
      deployments.push({ service, ...row, broken });
      reads.push(newRead(service, 'errors', row.id, window.since, window.until));
      if (service === PUBLIC_SERVICE)
        reads.push(newRead(service, 'http', row.id, window.since, window.until));
    }
    const newest = rows[0];
    if (newest && BROKEN.has(newest.status) && !live.includes(newest))
      deployments.push({ service, ...newest, broken: true });
  }
  return { window, lists, deployments, reads };
}

const quoted = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;

function plain(value, what) {
  if (!/^[A-Za-z0-9_.:-]+$/.test(value)) throw new SweepError(`${what} is not a plain id`);
  return value;
}

/**
 * The command that makes one read. Only log reads are ever written here: nothing that lists or
 * changes a variable, a service or a deployment.
 */
export function readCommand(read, target, dir) {
  const file = quoted(path.join(dir, read.file));
  const project = plain(target.project, 'the project');
  const environment = plain(target.environment, 'the environment');
  plain(read.deploymentId, 'a deployment id');
  let command;
  if (read.kind === 'errors') {
    command = [
      'railway logs',
      read.deploymentId,
      '--deployment --json --filter @level:error',
      `--since ${read.since} --until ${read.until} --lines ${read.lines}`,
      `--project ${project} --environment ${environment} --service ${read.service}`,
    ].join(' ');
  } else {
    const input = {
      project_id: project,
      environment_id: environment,
      service_id: read.service,
      deployment_id: read.deploymentId,
      since: read.since,
      until: read.until,
      lines: read.lines,
      log_type: 'http',
      status: '>=500',
    };
    command = `infinitary-integrations-axi call Railway get_logs ${quoted(JSON.stringify(input))} --reason 'production error sweep'`;
  }
  return `${command} > ${file} 2> ${quoted(path.join(dir, `${read.file}.err`))}; echo $? > ${quoted(path.join(dir, `${read.file}.exit`))}`;
}

function writePlan(dir, plan, added) {
  fs.writeFileSync(path.join(dir, 'reads.json'), `${JSON.stringify(plan, null, 2)}\n`);
  fs.writeFileSync(
    path.join(dir, 'reads.sh'),
    added.map((read) => `${readCommand(read, plan.target, dir)}\n`).join(''),
  );
}

function loadPlan(dir) {
  const at = path.join(dir, 'reads.json');
  if (!fs.existsSync(at)) throw new SweepError('missing source: reads.json (run plan first)');
  return JSON.parse(fs.readFileSync(at, 'utf8'));
}

function readSaved(dir, read) {
  const source = `${read.service} ${read.kind} of deployment ${read.deploymentId}`;
  const { raw, exit } = saved(dir, read.file, source);
  return parseRead(read, raw, exit);
}

/** Replace each read that came back full with its two halves, while there is time left to halve. */
export function splitReads(dir) {
  const plan = loadPlan(dir);
  const added = [];
  plan.reads = plan.reads.flatMap((read) => {
    const result = readSaved(dir, read);
    const from = Date.parse(read.since);
    const to = Date.parse(read.until);
    if (result.count < read.lines || to - from < SHORTEST_SPLIT_MS) return [read];
    const middle = new Date(from + Math.floor((to - from) / 2)).toISOString();
    const halves = [
      [read.since, middle],
      [middle, read.until],
    ].map(([since, until]) => ({
      ...newRead(read.service, read.kind, read.deploymentId, since, until),
      lines: read.lines,
      // A half can start where its whole did; the saved answer of the whole must not stand for it.
      file: readName(read.service, read.kind, read.deploymentId, `${since}-${until}`),
    }));
    added.push(...halves);
    return halves;
  });
  writePlan(dir, plan, added);
  return added;
}

/** The routes, job types and parts of the desk on the way from a quote to a paid job. */
export function paidPaths(markdown) {
  const block = /^```paid-job-paths\n([\s\S]*?)^```/m.exec(markdown);
  const paths = { route: [], job: [], about: [] };
  for (const line of block?.[1].split('\n') ?? []) {
    if (!line.trim()) continue;
    const found = /^(route|job|about) +(.+?) *$/.exec(line);
    if (!found) throw new SweepError('the paid-job list has a line that is not route, job or about');
    paths[found[1]].push(found[2]);
  }
  if (!paths.route.length && !paths.job.length && !paths.about.length)
    throw new SweepError('the paid-job list is missing from the error sweep document');
  return paths;
}

function underRoute(route, prefix) {
  const at = route.replace(/^[A-Z]+ /, '');
  return at === prefix || at.startsWith(`${prefix}/`);
}

const isPaid = (group, paid) =>
  (group.route !== null && paid.route.some((prefix) => underRoute(group.route, prefix))) ||
  (group.jobType !== null && paid.job.includes(group.jobType)) ||
  (group.about !== null && paid.about.includes(group.about));

/** A request path as it may be grouped: no query, and nothing kept but the words of a fixed route. */
export function routeOf(method, requestPath) {
  const segments = mask(requestPath.split(/[?#]/)[0])
    .split('/')
    .map((segment) =>
      segment === '' ||
      segment === ':token' ||
      (segment.length <= LONGEST_ROUTE_WORD && ROUTE_WORD.test(segment))
        ? segment
        : ':id',
    );
  return `${method} ${segments.join('/')}`;
}

const field = (value) => (value === undefined || value === null || value === '' ? null : mask(value));

/** What a record says about itself, masked, before anything is counted or kept. */
function described(service, kind, record) {
  if (kind === 'http' && typeof record.fields.status === 'number') {
    if (record.fields.status < 500) return null;
    return {
      kind: 'http',
      service,
      about: null,
      route: routeOf(record.fields.method, record.fields.path),
      jobType: null,
      code: null,
      message: `HTTP ${record.fields.status}`,
      normal: `HTTP ${record.fields.status}`,
    };
  }
  const message = mask(record.message);
  const structured = isStructured(record);
  return {
    kind: structured ? 'failure' : 'line',
    service,
    about: field(record.fields.about),
    route: field(record.fields.route),
    jobType: record.fields.about === 'job dead' ? field(record.fields.type) : null,
    code: field(record.fields.code),
    message,
    normal: normalForm(structured ? message : namingText(message)),
  };
}

export function tagOf({ service, about, route, jobType, code, normal }) {
  const shape = JSON.stringify([service, about ?? route, jobType, code, normal]);
  return `err-${createHash('sha256').update(shape).digest('hex').slice(0, 8)}`;
}

/** Whether somebody's work went with the error: a dead job, a crash, a request answered with a failure. */
const lostWork = (group) =>
  group.about === 'job dead' ||
  group.route !== null ||
  group.kind === 'http' ||
  group.kind === 'deployment' ||
  (group.kind === 'line' && /\b[A-Za-z]*(?:Error|Exception)\b/.test(group.normal));

const rank = (a, b) =>
  Number(b.paidJob) - Number(a.paidJob) ||
  Number(b.lostWork) - Number(a.lostWork) ||
  b.count - a.count ||
  a.tag.localeCompare(b.tag);

function add(groups, found, at, deployment, times = 1) {
  const tag = tagOf(found);
  const { message, normal, ...shape } = found;
  let group = groups.get(tag);
  if (!group) {
    group = {
      tag,
      ...shape,
      normal,
      count: 0,
      firstSeen: null,
      lastSeen: null,
      deployments: [],
      samples: [],
    };
    groups.set(tag, group);
  }
  group.count += times;
  if (at && (!group.firstSeen || at < group.firstSeen)) group.firstSeen = at;
  if (at && (!group.lastSeen || at > group.lastSeen)) group.lastSeen = at;
  if (!group.deployments.some((seen) => seen.id === deployment.id))
    group.deployments.push({ id: deployment.id, commit: deployment.commit });
  const sample = message.slice(0, SAMPLE_LENGTH);
  if (group.samples.length < SAMPLES && !group.samples.includes(sample)) group.samples.push(sample);
}

const worst = (statuses) =>
  ['could not read', 'cut short', 'read'].find((status) => statuses.includes(status)) ?? 'read';

export function groupReads(dir, paid) {
  const plan = loadPlan(dir);
  const groups = new Map();
  const tallies = new Map();
  // Two halves of a split read share their boundary, so a line there is saved twice.
  const seen = new Map();
  // A deployment's lines from all its reads, in time order, so a message cut by a split is whole again.
  const logs = new Map();
  for (const read of plan.reads) {
    const result = readSaved(dir, read);
    const name = `${read.service} ${read.kind}`;
    const tally = tallies.get(name) ?? { statuses: [], reads: 0, lines: 0 };
    tallies.set(name, tally);
    tally.reads += 1;
    tally.lines += result.count;
    tally.statuses.push(!result.ok ? 'could not read' : result.count >= read.lines ? 'cut short' : 'read');
    const logKey = `${read.deploymentId} ${read.kind}`;
    const log = logs.get(logKey) ?? { read, entries: [] };
    logs.set(logKey, log);
    for (const record of result.entries) {
      const key = JSON.stringify([read.deploymentId, read.kind, record.at, record.message]);
      if (record.at && seen.has(key) && seen.get(key) !== read.file) continue;
      seen.set(key, read.file);
      log.entries.push(record);
    }
  }
  for (const { read, entries } of logs.values()) {
    const deployment = plan.deployments.find((row) => row.id === read.deploymentId);
    for (const record of read.kind === 'errors' ? joinLines(entries) : entries) {
      if (record.at && (record.at < plan.window.since || record.at > plan.window.until)) continue;
      const found = described(read.service, read.kind, record);
      if (found) add(groups, found, record.at, deployment, record.times);
    }
  }
  for (const row of plan.deployments.filter((deployment) => deployment.broken)) {
    const message = `deployment ${row.status.toLowerCase()}`;
    add(
      groups,
      {
        kind: 'deployment',
        service: row.service,
        about: 'deployment',
        route: null,
        jobType: null,
        code: null,
        message,
        normal: message,
      },
      row.createdAt,
      row,
    );
  }
  const sources = [
    ...plan.lists.map(({ service, status }) => ({ source: `${service} deployments`, status })),
    ...[...tallies].map(([source, { statuses, reads, lines }]) => ({
      source,
      status: worst(statuses),
      reads,
      lines,
      unread: statuses.filter((status) => status === 'could not read').length,
      cutShort: statuses.filter((status) => status === 'cut short').length,
    })),
  ];
  // A service with no deployment to read was not looked at, and must not pass for quiet.
  for (const { service } of plan.lists)
    for (const kind of service === PUBLIC_SERVICE ? ['errors', 'http'] : ['errors'])
      if (!tallies.has(`${service} ${kind}`))
        sources.push({
          source: `${service} ${kind}`,
          status: 'could not read',
          reads: 0,
          lines: 0,
          unread: 0,
          cutShort: 0,
        });
  const ordered = [...groups.values()]
    .map((group) => ({ ...group, paidJob: isPaid(group, paid), lostWork: lostWork(group) }))
    .sort(rank);
  return { window: plan.window, sources, groups: ordered };
}

function summary(result) {
  const lines = [`window ${result.window.since} to ${result.window.until}`];
  for (const source of result.sources) lines.push(`${source.source}: ${source.status}`);
  lines.push(`${result.groups.length} groups`);
  for (const group of result.groups)
    lines.push(
      [
        group.tag,
        `x${group.count}`,
        group.paidJob ? 'paid-job' : 'other',
        group.lostWork ? 'lost-work' : 'noted',
        group.service,
        group.about ?? group.route ?? 'plain line',
        group.jobType ?? '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  return `${lines.join('\n')}\n`;
}

/** @param {{ write: (text: string) => unknown }} [out] */
export function run(argv, out = process.stdout) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      dir: { type: 'string' },
      project: { type: 'string' },
      environment: { type: 'string' },
      last: { type: 'string' },
      until: { type: 'string' },
      paid: { type: 'string' },
    },
  });
  if (!values.dir) throw new SweepError('--dir names the folder of saved files');
  const dir = path.resolve(values.dir);
  if (command === 'plan') {
    if (!values.project || !values.environment)
      throw new SweepError('plan needs --project and --environment');
    const last = values.last && isoTime(values.last);
    if (values.last && !last) throw new SweepError('--last is not a time');
    const window = windowFor(last, values.until ?? new Date().toISOString());
    const plan = {
      target: { project: values.project, environment: values.environment },
      ...planReads(dir, window),
    };
    writePlan(dir, plan, plan.reads);
    out.write(`${plan.reads.length} reads written to ${path.join(dir, 'reads.sh')}\n`);
  } else if (command === 'split') {
    const added = splitReads(dir);
    out.write(`${added.length} reads to make again in halves\n`);
  } else if (command === 'group') {
    const result = groupReads(dir, paidPaths(fs.readFileSync(values.paid ?? PAID_PATHS, 'utf8')));
    fs.writeFileSync(path.join(dir, 'groups.json'), `${JSON.stringify(result, null, 2)}\n`);
    out.write(summary(result));
  } else throw new SweepError('the command is plan, split or group');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    // Another error's words can quote a log line, which must not reach the sweep's terminal.
    const why = error instanceof SweepError ? error.message : `${error.name} ${error.code ?? ''}`.trim();
    process.stderr.write(`sweep failed: ${why}\n`);
    process.exitCode = 1;
  }
}
