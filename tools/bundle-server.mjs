/**
 * Bundle the production processes. Workspace packages are included. npm dependencies stay external
 * so the runtime image can install them with `pnpm install --frozen-lockfile --prod`.
 *
 *   node tools/bundle-server.mjs [outdir]
 */
import { build } from 'esbuild';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = process.argv[2] ?? join(root, 'dist');

function packageFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (!entry.isDirectory()) continue;
    const manifest = join(path, 'package.json');
    try {
      statSync(manifest);
      found.push(manifest);
    } catch {
      found.push(...packageFiles(path));
    }
  }
  return found;
}

function externalNames() {
  const names = new Set();
  const files = [
    join(root, 'package.json'),
    ...packageFiles(join(root, 'apps')),
    ...packageFiles(join(root, 'packages')),
  ];
  for (const file of files) {
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (!name.startsWith('@handy-os/')) names.add(name);
    }
  }
  return [...names].flatMap((name) => [name, `${name}/*`]);
}

const result = await build({
  absWorkingDir: root,
  entryPoints: {
    api: 'apps/api/src/main.ts',
    worker: 'apps/worker/src/main.ts',
    migrate: 'apps/api/src/migrate.ts',
    bootstrap: 'apps/api/src/bootstrap.ts',
    'staging-seed': 'apps/api/src/staging-seed.ts',
    // The operator's one-off commands: first staff, settings, sender retirement, the preflight.
    operator: 'apps/api/src/operator.ts',
    // The preload both processes start under: `node --import ./dist/telemetry.js dist/<process>.js`.
    telemetry: 'packages/telemetry/src/preload.ts',
  },
  bundle: true,
  splitting: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outdir,
  outExtension: { '.js': '.js' },
  external: externalNames(),
  metafile: true,
  legalComments: 'none',
  logLevel: 'warning',
});

const bundledTestDatabase = Object.keys(result.metafile.inputs).filter(
  (file) => file.includes('pglite') || file.includes('@electric-sql'),
);
if (bundledTestDatabase.length) {
  console.error(`the production bundle includes the test database: ${bundledTestDatabase.join(', ')}`);
  process.exit(1);
}

writeFileSync(join(outdir, 'metafile.json'), JSON.stringify(result.metafile));
