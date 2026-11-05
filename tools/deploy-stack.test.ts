import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { PRODUCTION_ENV_KEYS } from '@handy-os/contracts';

const root = join(import.meta.dirname, '..');

interface DockerfileInstruction {
  op: string;
  args: string;
}

interface DockerfileStage {
  name: string;
  from: string;
  instructions: DockerfileInstruction[];
}

interface ComposeService {
  image?: string;
  pull_policy?: string;
  build?: { context?: string; dockerfile?: string; args?: Record<string, string> };
  env_file?: string | string[];
  environment?: Record<string, string>;
  command?: string | string[];
  restart?: string | boolean;
  stop_grace_period?: string;
  user?: string;
  depends_on?: Record<string, { condition?: string }>;
  healthcheck?: { test?: string | string[] };
  ports?: string[];
  volumes?: string[];
  profiles?: string[];
  entrypoint?: string | string[];
  logging?: { driver?: string; options?: Record<string, string> };
}

interface ComposeFile {
  name?: string;
  services: Record<string, ComposeService>;
  volumes?: Record<string, unknown>;
}

interface CaddyHandle {
  path?: string;
  rewrite?: string;
  upstream?: string;
}

function parseCaddyHandles(source: string): CaddyHandle[] {
  const handles: CaddyHandle[] = [];
  let depth = 0;
  let handle: CaddyHandle | undefined;
  for (const raw of source.split('\n')) {
    const line = raw.split('#')[0]!.trim();
    if (!line) continue;
    if (line === '}') {
      if (depth === 2 && handle) {
        handles.push(handle);
        handle = undefined;
      }
      if (--depth < 0) throw new Error('Unbalanced Caddy block');
      continue;
    }
    const tokens = line.split(/\s+/);
    if (tokens.at(-1) === '{') {
      if (depth === 0) {
        depth++;
        continue;
      }
      if (depth !== 1 || tokens[0] !== 'handle' || tokens.length > 3)
        throw new Error(`Unsupported Caddy block: ${line}`);
      handle = tokens.length === 3 ? { path: tokens[1]! } : {};
      depth++;
      continue;
    }
    if (depth === 1 && tokens[0] === 'encode') continue;
    if (depth !== 2 || !handle) throw new Error(`Unsupported Caddy directive: ${line}`);
    switch (tokens[0]) {
      case 'rewrite':
        if (tokens.length !== 3 || tokens[1] !== '*' || handle.rewrite !== undefined)
          throw new Error(`Unsupported rewrite: ${line}`);
        handle.rewrite = tokens[2]!;
        break;
      case 'reverse_proxy':
        if (tokens.length !== 2 || handle.upstream !== undefined)
          throw new Error(`Unsupported proxy: ${line}`);
        handle.upstream = tokens[1]!;
        break;
      case 'root':
      case 'try_files':
      case 'file_server':
        break;
      default:
        throw new Error(`Unsupported Caddy directive: ${line}`);
    }
  }
  if (depth !== 0) throw new Error('Unclosed Caddy block');
  return handles;
}

function parseDockerfile(source: string): DockerfileStage[] {
  const logical: string[] = [];
  let pending = '';
  for (const raw of source.split('\n')) {
    const trimmed = raw.trim();
    if (!pending && (trimmed === '' || trimmed.startsWith('#'))) continue;
    if (trimmed.endsWith('\\')) {
      pending += `${trimmed.slice(0, -1).trim()} `;
      continue;
    }
    pending += trimmed;
    logical.push(pending.trim());
    pending = '';
  }
  const stages: DockerfileStage[] = [];
  let current: DockerfileStage | null = null;
  for (const line of logical) {
    const space = line.indexOf(' ');
    const op = (space === -1 ? line : line.slice(0, space)).toUpperCase();
    const args = space === -1 ? '' : line.slice(space + 1).trim();
    if (op === 'FROM') {
      const named = /^(?<image>\S+)(?:\s+AS\s+(?<name>\S+))?$/i.exec(args);
      current = {
        name: named?.groups?.name ?? `stage-${stages.length}`,
        from: named?.groups?.image ?? args,
        instructions: [],
      };
      stages.push(current);
      continue;
    }
    if (!current) throw new Error(`instruction before FROM: ${line}`);
    current.instructions.push({ op, args });
  }
  return stages;
}

interface ShellCommand {
  argv: string[];
  /** The file a `>>` on this command appends to. */
  appendTo: string | null;
}

/** Split shell text into words as sh does for these files: quotes join, `&&` and `>>` stand apart. */
function shellWords(script: string): { text: string; operator: boolean }[] {
  const words: { text: string; operator: boolean }[] = [];
  let word: string | null = null;
  let quoted = false;
  const end = () => {
    if (word !== null) words.push({ text: word, operator: !quoted && (word === '&&' || word === '>>') });
    word = null;
    quoted = false;
  };
  for (let i = 0; i < script.length; i++) {
    const c = script[i]!;
    if (c === "'" || c === '"') {
      const close = script.indexOf(c, i + 1);
      if (close === -1) throw new Error(`unclosed quote in: ${script}`);
      word = (word ?? '') + script.slice(i + 1, close);
      quoted = true;
      i = close;
    } else if (/\s/.test(c)) end();
    else word = (word ?? '') + c;
  }
  end();
  return words;
}

/** The commands of a shell line joined by `&&`, each as its argv and where it appends. */
function shellCommands(script: string): ShellCommand[] {
  const commands: ShellCommand[] = [{ argv: [], appendTo: null }];
  const words = shellWords(script);
  for (let i = 0; i < words.length; i++) {
    const { text, operator } = words[i]!;
    const current = commands.at(-1)!;
    if (operator && text === '&&') commands.push({ argv: [], appendTo: null });
    else if (operator && text === '>>') current.appendTo = words[++i]?.text ?? null;
    else current.argv.push(text);
  }
  return commands;
}

function runCommands(stage: DockerfileStage): ShellCommand[] {
  return stage.instructions.filter((item) => item.op === 'RUN').flatMap((item) => shellCommands(item.args));
}

const isPnpmInstall = (command: ShellCommand) => command.argv[0] === 'pnpm' && command.argv[1] === 'install';

/** The value given to `--name` in an argv, or null when it is not given. */
function optionOf(argv: string[], name: string): string | null {
  const at = argv.indexOf(name);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

function envOf(stage: DockerfileStage): Record<string, string> {
  const found: Record<string, string> = {};
  for (const item of stage.instructions) {
    if (item.op !== 'ENV') continue;
    const eq = item.args.indexOf('=');
    if (eq === -1) continue;
    found[item.args.slice(0, eq)] = item.args.slice(eq + 1);
  }
  return found;
}

interface Copy {
  from: string | null;
  sources: string[];
  dest: string;
}

function copyOf(item: DockerfileInstruction): Copy {
  const words = shellWords(item.args).map((word) => word.text);
  const flags = words.filter((word) => word.startsWith('--'));
  const paths = words.filter((word) => !word.startsWith('--'));
  const from = flags.find((flag) => flag.startsWith('--from='));
  return {
    from: from ? from.slice('--from='.length) : null,
    sources: paths.slice(0, -1),
    dest: paths.at(-1) ?? '',
  };
}

function copies(stage: DockerfileStage): Copy[] {
  return stage.instructions.filter((item) => item.op === 'COPY').map(copyOf);
}

function commandOf(service: ComposeService): string {
  if (Array.isArray(service.command)) return service.command.join(' ');
  return service.command ?? '';
}

/** A Compose duration (`90s`, `5m`, `1m30s`) in milliseconds; unset is Docker's own default. */
function durationMs(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000, ms: 1 };
  const parts = [...value.matchAll(/(\d+)(ms|h|m|s)/g)];
  if (parts.map((part) => part[0]).join('') !== value) throw new Error(`not a duration: ${value}`);
  return parts.reduce((sum, [, amount, unit]) => sum + Number(amount) * units[unit!]!, 0);
}

function workspacePackageJsons(): string[] {
  const found: string[] = [];
  for (const top of ['apps', 'packages']) {
    for (const name of readdirSync(join(root, top))) {
      found.push(`${top}/${name}/package.json`);
    }
  }
  return found.sort();
}

/** The npm packages the production bundle leaves external: every workspace's dependencies. */
function runtimeDependencies(): string[] {
  const names = new Set<string>();
  for (const manifest of ['package.json', ...workspacePackageJsons()]) {
    const pkg = JSON.parse(readFileSync(join(root, manifest), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (!name.startsWith('@handy-os/')) names.add(name);
    }
  }
  return [...names].sort();
}

describe('production deploy stack', () => {
  const dockerfile = parseDockerfile(readFileSync(join(root, 'deploy/Dockerfile'), 'utf8'));
  const compose = parse(readFileSync(join(root, 'deploy/docker-compose.yml'), 'utf8'), {
    version: '1.1',
  }) as ComposeFile;

  it('builds one non-root image with a frozen production install', () => {
    expect(dockerfile.map((stage) => stage.name)).toEqual(['build', 'runtime']);
    expect(dockerfile.every((stage) => stage.from.startsWith('node:24'))).toBe(true);

    const build = dockerfile[0]!;
    const runtime = dockerfile[1]!;
    const buildCommands = runCommands(build);
    expect(buildCommands.filter(isPnpmInstall).map((command) => command.argv)).toEqual([
      ['pnpm', 'install', '--frozen-lockfile'],
    ]);
    expect(buildCommands.map((command) => command.argv)).toContainEqual([
      'test',
      '-n',
      '$VITE_CLERK_PUBLISHABLE_KEY',
    ]);
    expect(
      build.instructions.some((item) => item.op === 'ARG' && item.args === 'VITE_CLERK_PUBLISHABLE_KEY'),
    ).toBe(true);
    expect(envOf(build).VITE_API_BASE_URL).toBe('');

    const runtimeCommands = runCommands(runtime);
    const prodInstall = runtimeCommands.findIndex(isPnpmInstall);
    expect(runtimeCommands[prodInstall]?.argv).toEqual(['pnpm', 'install', '--frozen-lockfile', '--prod']);
    expect(runtime.instructions.filter((item) => item.op === 'USER').map((item) => item.args)).toEqual([
      'handy',
    ]);
    const group = runtimeCommands.find((command) => command.argv[0] === 'groupadd')?.argv ?? [];
    expect([optionOf(group, '--gid'), group.at(-1)]).toEqual(['10001', 'handy']);
    const user = runtimeCommands.find((command) => command.argv[0] === 'useradd')?.argv ?? [];
    expect([optionOf(user, '--uid'), optionOf(user, '--gid'), user.at(-1)]).toEqual([
      '10001',
      'handy',
      'handy',
    ]);
    expect(envOf(runtime)).toMatchObject({
      NODE_ENV: 'production',
      HANDY_HOST: 'production',
      HANDY_MIGRATIONS_DIR: '/app/migrations',
    });
    const cmd = runtime.instructions.find((item) => item.op === 'CMD');
    expect(JSON.parse(cmd?.args ?? 'null')).toEqual([
      'node',
      '--import',
      './dist/telemetry.js',
      'dist/api.js',
    ]);
    const copied = copies(runtime);
    expect(copied).toContainEqual({ from: 'build', sources: ['/app/dist'], dest: '/app/dist' });
    expect(copied).toContainEqual({
      from: null,
      sources: ['packages/db/migrations'],
      dest: '/app/migrations',
    });
    expect(copied).toContainEqual({ from: 'build', sources: ['/app/apps/web/dist'], dest: '/srv/web' });
    for (const manifest of workspacePackageJsons()) {
      expect(copied, manifest).toContainEqual({ from: null, sources: [manifest], dest: manifest });
    }
  });

  it('installs every runtime dependency where the bundle resolves it, as the runtime stage does', () => {
    const app = mkdtempSync(join(tmpdir(), 'handy-runtime-'));
    try {
      const atApp = (path: string) => join(app, path.replace(/^\/app\/?/, ''));
      const runtime = dockerfile[1]!;
      let installed = false;
      for (const item of runtime.instructions) {
        if (installed) break;
        if (item.op === 'COPY') {
          const copy = copyOf(item);
          if (copy.from) continue;
          for (const source of copy.sources) {
            const dest = copy.dest.endsWith('/') ? join(atApp(copy.dest), source) : atApp(copy.dest);
            mkdirSync(dirname(dest), { recursive: true });
            copyFileSync(join(root, source), dest);
          }
        }
        if (item.op !== 'RUN') continue;
        for (const command of shellCommands(item.args)) {
          const [program, ...args] = command.argv;
          if (program === 'corepack' || program === 'groupadd' || program === 'useradd') continue;
          const output = execFileSync(program!, args, { cwd: app, encoding: 'utf8', stdio: 'pipe' });
          if (command.appendTo) appendFileSync(atApp(command.appendTo), output);
          if (isPnpmInstall(command)) installed = true;
        }
      }
      expect(installed).toBe(true);
      const missing = runtimeDependencies().filter(
        (name) => !existsSync(join(app, 'node_modules', name, 'package.json')),
      );
      expect(missing).toEqual([]);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }, 120_000);

  it('runs migrate once on one VPS and serves the web app through the official Caddy image', () => {
    expect(compose.name).toBe('handy-os');
    expect(Object.keys(compose.services).sort()).toEqual([
      'api',
      'bootstrap',
      'caddy',
      'migrate',
      'operator',
      'web',
      'worker',
    ]);
    const images = Object.values(compose.services).map((service) => service.image ?? '');
    expect(images.some((image) => /postgres|neon/i.test(image))).toBe(false);
    expect(compose.services.postgres).toBeUndefined();

    const ours = ['migrate', 'bootstrap', 'web', 'api', 'worker', 'operator'] as const;
    for (const name of ours) {
      expect(compose.services[name]?.image).toBe('handy-os:${HANDY_IMAGE_TAG:-local}');
      expect(compose.services[name]?.pull_policy).toBe('never');
    }
    const built = Object.entries(compose.services).filter(([, service]) => service.build);
    expect(built.map(([name]) => name)).toEqual(['api']);
    expect(built[0]?.[1].build).toMatchObject({
      context: '..',
      dockerfile: 'deploy/Dockerfile',
      args: { VITE_CLERK_PUBLISHABLE_KEY: '${CLERK_PUBLISHABLE_KEY}' },
    });

    expect(compose.services.migrate?.restart).toBe('no');
    expect(commandOf(compose.services.migrate!)).toBe('node dist/migrate.js');
    expect(compose.services.bootstrap?.restart).toBe('no');
    expect(commandOf(compose.services.bootstrap!)).toBe('node dist/bootstrap.js');
    expect(compose.services.bootstrap?.depends_on?.migrate?.condition).toBe('service_completed_successfully');
    expect(compose.services.web?.restart).toBe('no');
    expect(compose.services.web?.user).toBe('root');
    const [shell, flag, script] = compose.services.web?.command as string[];
    expect([shell, flag]).toEqual(['sh', '-c']);
    expect(shellCommands(script!).map((command) => command.argv)).toEqual([
      ['find', '/out', '-mindepth', '1', '-maxdepth', '1', '-exec', 'rm', '-rf', '{}', '+'],
      ['cp', '-a', '/srv/web/.', '/out/'],
    ]);
    expect(compose.services.api?.restart).toBe('unless-stopped');
    expect(compose.services.worker?.restart).toBe('unless-stopped');
    expect(durationMs(compose.services.worker?.stop_grace_period)).toBe(5 * 60_000);
    expect(durationMs(compose.services.api?.stop_grace_period)).toBeUndefined();
    expect(commandOf(compose.services.worker!)).toBe('node --import ./dist/telemetry.js dist/worker.js');
    expect(compose.services.api?.depends_on?.bootstrap?.condition).toBe('service_completed_successfully');
    expect(compose.services.worker?.depends_on?.bootstrap?.condition).toBe('service_completed_successfully');
    expect(compose.services.api?.healthcheck?.test).toEqual([
      'CMD',
      'node',
      '/app/deploy/healthcheck.mjs',
      'http://127.0.0.1:3000/ready',
    ]);
    expect(compose.services.worker?.healthcheck?.test).toEqual([
      'CMD',
      'node',
      '/app/deploy/healthcheck.mjs',
      'http://127.0.0.1:3001/ready',
    ]);

    for (const name of ['migrate', 'bootstrap', 'api', 'worker', 'operator'] as const) {
      expect(compose.services[name]?.env_file).toEqual(['.env']);
    }
    expect(compose.services.web?.env_file).toBeUndefined();
    expect(compose.services.caddy?.image).toBe('caddy:2');
    expect(compose.services.caddy?.build).toBeUndefined();
    expect(compose.services.caddy?.env_file).toBeUndefined();
    expect(compose.services.caddy?.environment).toEqual({ SITE_ADDRESS: '${SITE_ADDRESS}' });
    expect(compose.services.caddy?.ports).toEqual(expect.arrayContaining(['80:80', '443:443']));
    expect(compose.services.caddy?.depends_on?.api?.condition).toBe('service_healthy');
    expect(compose.services.caddy?.depends_on?.web?.condition).toBe('service_completed_successfully');
    expect(compose.services.caddy?.volumes?.some((volume) => volume.includes('Caddyfile'))).toBe(true);
    expect(compose.services.caddy?.volumes?.some((volume) => volume.startsWith('web:'))).toBe(true);
    expect(compose.volumes).toHaveProperty('web');
  });

  it('keeps the operator program in the image and out of `up`', () => {
    const operator = compose.services.operator!;
    // A profile keeps it out of `up`; `run --rm operator <command>` gives the command its arguments.
    expect(operator.profiles).toEqual(['operator']);
    expect(operator.entrypoint).toEqual(['node', 'dist/operator.js']);
    expect(operator.command).toBeUndefined();
    expect(operator.restart).toBe('no');
    // `run` starts what a service depends on: it must not run migrate or bootstrap again.
    expect(operator.depends_on).toBeUndefined();
    for (const [name, service] of Object.entries(compose.services)) {
      if (name !== 'operator') expect(service.profiles, name).toBeUndefined();
    }
  });

  it('rotates every container log, names the release, and leaves no empty key', () => {
    for (const [name, service] of Object.entries(compose.services)) {
      expect(service.logging, name).toEqual({
        driver: 'json-file',
        options: { 'max-size': '10m', 'max-file': '5' },
      });
      // An `environment:` with nothing under it parses as null.
      for (const [key, value] of Object.entries(service)) expect(value, `${name}.${key}`).not.toBeNull();
    }
    for (const name of ['api', 'worker'] as const) {
      expect(compose.services[name]?.environment).toEqual({
        HANDY_APPLICATION_VERSION: '${HANDY_IMAGE_TAG:-local}',
      });
    }
  });

  it("shows the worker's readiness through Caddy, and nothing else of the worker", () => {
    const caddyfile = readFileSync(join(root, 'deploy/Caddyfile'), 'utf8');
    const routes = parseCaddyHandles(caddyfile);
    expect(routes.filter((route) => route.upstream?.split(':')[0] === 'worker')).toEqual([
      { path: '/worker/ready', rewrite: '/ready', upstream: 'worker:3001' },
    ]);
    expect(routes.find((route) => route.path === '/ready')).toEqual({
      path: '/ready',
      upstream: 'api:3000',
    });
  });

  it('lists exactly the boot variables in the env example, with no values filled in', () => {
    const lines = readFileSync(join(root, 'deploy/.env.example'), 'utf8').split('\n');
    const assigned = lines.filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
    expect(assigned.map((line) => line.slice(0, line.indexOf('=')))).toEqual([...PRODUCTION_ENV_KEYS]);
    expect(assigned.every((line) => line.endsWith('='))).toBe(true);
  });
});
