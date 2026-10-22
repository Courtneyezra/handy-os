import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

function run(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function linkOne(target: string, path: string): Promise<void> {
  try {
    await symlink(target, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

/** Point a temp node_modules at every package the isolated install already fetched. */
async function hoistWorkspaceModules(dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const dirs = [join(root, 'node_modules')];
  for (const top of ['apps', 'packages']) {
    for (const name of await readdir(join(root, top))) {
      dirs.push(join(root, top, name, 'node_modules'));
    }
  }
  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name.startsWith('@')) {
        await mkdir(join(dest, entry.name), { recursive: true });
        for (const pkg of await readdir(join(dir, entry.name))) {
          if (pkg.startsWith('.')) continue;
          await linkOne(join(dir, entry.name, pkg), join(dest, entry.name, pkg));
        }
        continue;
      }
      await linkOne(join(dir, entry.name), join(dest, entry.name));
    }
  }
}

describe('production bundle', () => {
  const out = join(tmpdir(), `handy-bundle-${process.pid}`);
  let bundled: { code: number; stdout: string; stderr: string };

  beforeAll(async () => {
    await rm(out, { recursive: true, force: true });
    bundled = await run(['tools/bundle-server.mjs', join(out, 'dist')], process.env);
  }, 120_000);

  afterAll(async () => {
    await rm(out, { recursive: true, force: true });
  });

  it('refuses to boot the api when the database url is missing, and the test database is not in the bundle', async () => {
    expect(bundled.code, bundled.stderr).toBe(0);
    await hoistWorkspaceModules(join(out, 'node_modules'));
    for (const name of ['api', 'worker', 'migrate', 'bootstrap']) {
      const checked = await run(['--check', join(out, 'dist', `${name}.js`)], process.env);
      expect(checked.code, checked.stderr).toBe(0);
      const source = await readFile(join(out, 'dist', `${name}.js`), 'utf8');
      expect(source).not.toContain('@electric-sql');
      expect(source).not.toContain('pglite');
    }
    const booted = await run([join(out, 'dist', 'api.js')], {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '/tmp',
      NODE_ENV: 'production',
    });
    expect(booted.code).toBe(1);
    expect(booted.stderr).toContain('refusing to start');
    expect(booted.stderr).toContain('DATABASE_URL');
    expect(booted.stderr).not.toMatch(/postgres(?:ql)?:\/\//);

    // The worker loads its data files as it starts. Booted from the bundle as the image runs it, it
    // gets as far as reading its configuration rather than failing to find a file.
    const worker = await run([join(out, 'dist', 'worker.js')], {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '/tmp',
      NODE_ENV: 'production',
    });
    expect(worker.code).toBe(1);
    expect(worker.stderr).not.toContain('ENOENT');
    expect(worker.stderr).toContain('refusing to start');
  }, 120_000);

  it('reads no data file beside the bundle except those the image puts there or no process reads', async () => {
    // A path relative to a module's own URL points somewhere else once the module is bundled into
    // dist/. Every one left in the bundle is accounted for here.
    const accounted = new Set([
      // HANDY_MIGRATIONS_DIR points the bundle at the image's /app/migrations.
      '../migrations',
      // The eval runner's and the recorded bank's files: read by tests and eval tools, never by the
      // api or the worker.
      '../journeys',
      '../v1',
      '../../../docs/rulings.md',
      '../fixtures',
      '../baselines.json',
      '../recorded-tools',
      '../../../tools/evals/agents.ts',
      './recordings/',
    ]);
    expect(bundled.code, bundled.stderr).toBe(0);
    const dist = join(out, 'dist');
    const found = new Set<string>();
    for (const name of await readdir(dist)) {
      if (!name.endsWith('.js')) continue;
      const source = await readFile(join(dist, name), 'utf8');
      for (const match of source.matchAll(/new URL\(\s*["'`]([^"'`]+)["'`]\s*,\s*import\.meta\.url\s*\)/g)) {
        found.add(match[1]!);
      }
    }
    expect([...found].filter((path) => !accounted.has(path))).toEqual([]);
  });
});
