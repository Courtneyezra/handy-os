import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Metafile } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';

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

  afterAll(async () => {
    await rm(out, { recursive: true, force: true });
  });

  it('refuses to boot the api when the database url is missing, and the test database is not in the bundle', async () => {
    await rm(out, { recursive: true, force: true });
    const bundled = await run(['tools/bundle-server.mjs', join(out, 'dist')], process.env);
    expect(bundled.code, bundled.stderr).toBe(0);
    await hoistWorkspaceModules(join(out, 'node_modules'));
    for (const name of ['api', 'worker', 'migrate', 'bootstrap', 'operator']) {
      const checked = await run(['--check', join(out, 'dist', `${name}.js`)], process.env);
      expect(checked.code, checked.stderr).toBe(0);
    }
    const metadata: Metafile = JSON.parse(await readFile(join(out, 'dist', 'metafile.json'), 'utf8'));
    const dependencies = [
      ...Object.keys(metadata.inputs),
      ...Object.values(metadata.outputs).flatMap((output) => output.imports.map((entry) => entry.path)),
    ];
    expect(dependencies.filter((path) => /(?:@electric-sql|pglite)/i.test(path))).toEqual([]);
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

    // The migration step, as the pre-deploy command runs it, gets as far as the same boot check. Its
    // module only runs when it is the script started, and one that never ran would exit 0 and let the
    // deploy go on unmigrated.
    const migration = await run([join(out, 'dist', 'migrate.js')], {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '/tmp',
      NODE_ENV: 'production',
    });
    expect(migration.code).toBe(1);
    expect(migration.stderr).toContain('refusing to start');
    expect(migration.stderr).toContain('DATABASE_URL');

    // The operator program, as the image runs it: with no arguments it refuses and prints its usage
    // before it reads the environment; with a command it gets as far as the same boot check.
    const bare = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp', NODE_ENV: 'production' };
    const idle = await run([join(out, 'dist', 'operator.js')], bare);
    expect(idle.code).toBe(2);
    expect(idle.stderr).toContain('refused: no command given');
    expect(idle.stderr).toContain('usage: node dist/operator.js');
    expect(idle.stdout).toBe('');
    const asked = await run(
      [
        join(out, 'dist', 'operator.js'),
        'attribution-preflight',
        '--business',
        '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f',
      ],
      bare,
    );
    expect(asked.code).toBe(1);
    expect(asked.stderr).toContain('refusing to start');
    expect(asked.stderr).toContain('DATABASE_URL');
  }, 120_000);
});
