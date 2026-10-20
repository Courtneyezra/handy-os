/**
 * Which mode the eval PR gate runs in (docs/handover/EVALS.md section 6). A pull request runs the
 * bound agents live only when it changes what they are: a file the agents' code reaches, their
 * prompts, tools, models and state config, the router, the eval suites and their harness, or this
 * workflow. Every other pull request runs the same gate in label mode, with no model call. A push
 * to main and the nightly schedule always run live.
 *
 * What counts as agent-affecting is derived here, in this one place, from the import graph of the
 * eval binding (tools/evals/agents.ts and lead.ts), production worker and gate entry points: every module
 * they reach through a relative or `@handy-os/*` import, workspace manifests used to resolve those
 * imports, and every file such a module names with
 * `new URL('…', import.meta.url)` (the lead agent's state config, the business facts). A test file
 * or a README is never agent-affecting: nothing the agents run imports or reads one. Only files git tracks count, so a
 * report the gate writes under eval-results/ is not part of the graph. Changed paths absent at HEAD
 * are also checked against the base revision's graph, including paths renamed away.
 *
 *   tsx tools/evals/gate-mode.ts --event pull_request --base <sha>   decide from git diff <sha>...HEAD
 *   tsx tools/evals/gate-mode.ts --event push                         always live
 *   tsx tools/evals/gate-mode.ts --files a.ts,b.ts                    dry run: decide for these paths
 *
 * Prints the decision and its reason; in GitHub Actions also writes `mode` to GITHUB_OUTPUT and the
 * reason to the job summary. When `HAS_ANTHROPIC_KEY` is `false` (CI with no secret, as on a fork's
 * pull request) a live decision becomes label, and the summary says the credential was missing.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The eval and production agent entry points whose dependencies affect live behavior. */
export const GRAPH_ROOTS: readonly string[] = [
  'apps/worker/src/lead-agent.ts',
  'apps/worker/src/case-routing.ts',
  'apps/worker/src/quote-agent-lane.ts',
  'apps/worker/src/desk-worker.ts',
  'apps/worker/src/desk-loop.ts',
  'apps/worker/src/desk-gate.ts',
  'apps/worker/src/desk-intake.ts',
  'tools/evals/agents.ts',
  'tools/evals/lead.ts',
  'packages/evals/src/gate.ts',
  'packages/evals/src/nightly.ts',
  'packages/evals/src/promptfoo/provider.ts',
  'packages/evals/src/promptfoo/tests.ts',
  'packages/evals/src/promptfoo/assert.ts',
];

/**
 * Paths that select live whatever the import graph says: the eval suites, their fixtures, configs,
 * recorded tools and baselines; the binding; the dependency lockfile, which pins the model SDK;
 * and this workflow. Root manifest dependency fields are compared separately.
 * A path ending in `/` is a directory.
 */
export const ALWAYS_LIVE: readonly string[] = [
  'packages/evals/',
  'tools/evals/',
  'pnpm-lock.yaml',
  '.github/workflows/ci.yml',
];

export function isTestFile(file: string): boolean {
  return /\.test\.tsx?$/.test(file);
}

/** A file no agent runs or reads, wherever it sits. */
function neverAgentAffecting(file: string): boolean {
  return isTestFile(file) || /(^|\/)README\.md$/.test(file);
}

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.json'];

interface GraphFiles {
  paths: ReadonlySet<string>;
  read: (file: string) => string;
}

function resolveFile(candidate: string, files: GraphFiles): string | null {
  const tries = [
    candidate,
    ...EXTENSIONS.map((e) => candidate + e),
    ...EXTENSIONS.map((e) => path.join(candidate, 'index' + e)),
  ];
  if (/\.js$/.test(candidate)) tries.push(candidate.replace(/\.js$/, '.ts'));
  for (const t of tries) if (files.paths.has(t)) return t;
  return null;
}

interface WorkspacePackage {
  dir: string;
  exports: Record<string, string>;
}

function workspacePackages(root: string, files: GraphFiles): Map<string, WorkspacePackage> {
  const found = new Map<string, WorkspacePackage>();
  for (const manifest of files.paths) {
    const relative = path.relative(root, manifest).split(path.sep).join('/');
    if (!/^(packages|apps)\/[^/]+\/package\.json$/.test(relative)) continue;
    const pkg = JSON.parse(files.read(manifest)) as {
      name?: string;
      exports?: string | Record<string, string>;
    };
    if (!pkg.name) continue;
    const exports = typeof pkg.exports === 'string' ? { '.': pkg.exports } : (pkg.exports ?? {});
    found.set(pkg.name, { dir: path.dirname(manifest), exports });
  }
  return found;
}

/** A specifier resolved to a file in the repository, or null when it is outside the workspace. */
function resolveSpecifier(
  spec: string,
  from: string,
  packages: Map<string, WorkspacePackage>,
  files: GraphFiles,
  seen: Set<string>,
): string | null {
  if (spec.startsWith('.')) return resolveFile(path.resolve(path.dirname(from), spec), files);
  const m = /^(@handy-os\/[^/]+)(\/.*)?$/.exec(spec);
  if (!m) return null;
  const pkg = packages.get(m[1]!);
  if (!pkg) return null;
  seen.add(path.join(pkg.dir, 'package.json'));
  const target = pkg.exports[m[2] ? '.' + m[2] : '.'];
  return target ? resolveFile(path.resolve(pkg.dir, target), files) : null;
}

const ASSET_URL = /new URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g;

/** The repository-relative files the roots reach: imports, re-exports, dynamic imports and asset URLs. */
export function agentClosure(
  root: string = REPO_ROOT,
  roots: readonly string[] = GRAPH_ROOTS,
  revision?: string,
): Set<string> {
  const tracked = revision
    ? new Set(
        execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', revision], { cwd: root, encoding: 'utf8' })
          .split('\0')
          .filter(Boolean),
      )
    : trackedFiles(root);
  const files: GraphFiles = {
    paths: new Set(
      [...tracked].map((f) => path.resolve(root, f)).filter((f) => revision || fs.existsSync(f)),
    ),
    read: (file) =>
      revision
        ? execFileSync(
            'git',
            ['show', `${revision}:${path.relative(root, file).split(path.sep).join('/')}`],
            { cwd: root, encoding: 'utf8' },
          )
        : fs.readFileSync(file, 'utf8'),
  };
  const packages = workspacePackages(root, files);
  const seen = new Set<string>();
  const queue = roots.map((r) => path.resolve(root, r)).filter((r) => files.paths.has(r));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file) || isTestFile(file)) continue;
    seen.add(file);
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const text = files.read(file);
    for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
      const target = resolveSpecifier(ref.fileName, file, packages, files, seen);
      if (target && !seen.has(target)) queue.push(target);
    }
    for (const match of text.matchAll(ASSET_URL)) {
      for (const asset of files.paths)
        if (
          asset === path.resolve(path.dirname(file), match[2]!) ||
          asset.startsWith(path.resolve(path.dirname(file), match[2]!) + path.sep)
        )
          if (!seen.has(asset)) queue.push(asset);
    }
  }
  return new Set(
    [...seen].map((f) => path.relative(root, f).split(path.sep).join('/')).filter((f) => tracked.has(f)),
  );
}

function trackedFiles(root: string): Set<string> {
  return new Set(
    execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean),
  );
}

export interface GateMode {
  mode: 'live' | 'label';
  reason: string;
  /** The changed files that selected live, when a pull request did. */
  agentFiles: string[];
}

/** The mode for a pull request that changed these repository-relative files. */
export function modeForChanges(
  changed: readonly string[],
  closure: ReadonlySet<string>,
  manifestDependenciesChanged = false,
): GateMode {
  const agentFiles = changed.filter(
    (f) =>
      !neverAgentAffecting(f) &&
      (closure.has(f) ||
        (f === 'package.json' && manifestDependenciesChanged) ||
        ALWAYS_LIVE.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p))),
  );
  if (agentFiles.length) {
    const shown = agentFiles.slice(0, 10).join(', ');
    const more = agentFiles.length > 10 ? ` and ${agentFiles.length - 10} more` : '';
    return {
      mode: 'live',
      reason: `the pull request changes what the agents run: ${shown}${more}`,
      agentFiles,
    };
  }
  return {
    mode: 'label',
    reason: `none of the pull request's ${changed.length} changed file(s) is agent-affecting (tools/evals/gate-mode.ts)`,
    agentFiles: [],
  };
}

function manifestDependenciesChanged(base: string, root: string): boolean {
  const read = (ref: string) => {
    const manifest = JSON.parse(
      execFileSync('git', ['show', `${ref}:package.json`], { cwd: root, encoding: 'utf8' }),
    ) as {
      dependencies?: unknown;
      devDependencies?: unknown;
      pnpm?: { overrides?: unknown };
      packageManager?: unknown;
    };
    return [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.pnpm?.overrides,
      manifest.packageManager,
    ];
  };
  const mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return !isDeepStrictEqual(read(mergeBase), read('HEAD'));
}

function changedSince(base: string, root: string): string[] {
  return execFileSync('git', ['diff', '--no-renames', '--name-only', `${base}...HEAD`], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

export function decide(argv: string[], root: string = REPO_ROOT): GateMode {
  let event = 'pull_request';
  let base: string | null = null;
  let files: string[] | null = null;
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      return v;
    };
    if (k === '--event') event = value();
    else if (k === '--base') base = value();
    else if (k === '--files')
      files = value()
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean);
    else throw new Error(`unknown flag ${k}`);
  }
  if (files === null && event !== 'pull_request')
    return { mode: 'live', reason: `a ${event} run is always live`, agentFiles: [] };
  if (files === null) {
    if (!base) throw new Error('a pull_request decision needs --base <sha> or --files');
    files = changedSince(base, root);
  }
  if (files.includes('package.json') && !base)
    throw new Error('a package.json decision needs --base <sha> to compare dependency fields');
  const closure = agentClosure(root);
  if (base && files.some((f) => !fs.existsSync(path.resolve(root, f)))) {
    const mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    const baseClosure = agentClosure(root, GRAPH_ROOTS, mergeBase);
    for (const file of files)
      if (!fs.existsSync(path.resolve(root, file)) && baseClosure.has(file)) closure.add(file);
  }
  return modeForChanges(
    files,
    closure,
    files.includes('package.json') && manifestDependenciesChanged(base!, root),
  );
}

/** A live decision with no credential to run it: the gate runs in label mode, and says why. */
export function withCredential(decision: GateMode, hasKey: boolean): GateMode {
  if (decision.mode === 'label' || hasKey) return decision;
  return {
    ...decision,
    mode: 'label',
    reason: `${decision.reason}; but the ANTHROPIC_API_KEY secret is not available to this run, so the gate runs in label mode`,
  };
}

function main(argv: string[]): number {
  const decision = withCredential(decide(argv), process.env.HAS_ANTHROPIC_KEY !== 'false');
  console.log(`eval gate mode: ${decision.mode} (${decision.reason})`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `mode=${decision.mode}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Eval PR gate: ${decision.mode} mode\n\n${decision.reason}.\n\n`,
    );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(main(process.argv.slice(2)));
