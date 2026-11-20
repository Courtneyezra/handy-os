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
    // The web service's start command (deploy/railway/production/railway.ts) runs this file.
    expect(copied).toContainEqual({
      from: null,
      sources: ['deploy/railway/web.mjs'],
      dest: '/app/deploy/railway/web.mjs',
    });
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
          // The image's system packages (ffmpeg, for the worker's video decoder) are not npm's.
          if (program === 'apt-get' || (program === 'rm' && args.includes('/var/lib/apt/lists/*'))) continue;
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

  it('lists exactly the boot variables in the env example, with no values filled in', () => {
    const lines = readFileSync(join(root, 'deploy/.env.example'), 'utf8').split('\n');
    const assigned = lines.filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
    expect(assigned.map((line) => line.slice(0, line.indexOf('=')))).toEqual([...PRODUCTION_ENV_KEYS]);
    expect(assigned.every((line) => line.endsWith('='))).toBe(true);
  });
});
