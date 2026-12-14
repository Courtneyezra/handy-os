/**
 * The eval PR gate's mode (tools/evals/gate-mode.ts): a pull request that changes only tests, or
 * code the agents never reach, runs the gate in label mode with no model call; one that changes an
 * agent's prompt, its state config, the eval suites or this workflow runs it live.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentClosure, decide, modeForChanges, withCredential } from './gate-mode';

const closure = agentClosure();

describe('the eval gate mode', () => {
  it('reaches the agents, their prompts and the files they read, and not code they never run', () => {
    for (const file of [
      'tools/evals/agents.ts',
      'packages/agents/src/router/prompt.ts',
      'packages/agents/src/turn/prompt.ts',
      'packages/agents/src/skills/scoping/stages.ts',
      'packages/agents/src/skills/handy/standing.ts',
      'packages/agents/src/tools/lead/business-facts.ts',
      'packages/contracts/src/knowledge-base-seed.json',
      'packages/agents/src/models/layer.ts',
      'packages/evals/src/spend-guard.ts',
    ])
      expect(closure.has(file), file).toBe(true);
    for (const file of ['apps/web/src/main.tsx', 'packages/ui/src/index.ts', 'apps/api/src/index.ts'])
      expect(closure.has(file), file).toBe(false);
    expect([...closure].some((f) => f.endsWith('.test.ts'))).toBe(false);
  });

  it('runs label mode for a test-only change, even beside the agents', () => {
    const decision = modeForChanges(
      ['apps/worker/src/v1-journeys.test.ts', 'packages/agents/src/turn/loop.test.ts'],
      closure,
    );
    expect(decision.mode).toBe('label');
    expect(decision.reason).toMatch(/none of the pull request's 2 changed file/);
  });

  it('runs label mode for code and documents the agents do not reach', () => {
    expect(modeForChanges(['apps/web/src/main.tsx', 'docs/handover/PRD.md'], closure).mode).toBe('label');
    expect(modeForChanges(['packages/evals/README.md'], closure).mode).toBe('label');
  });

  it('runs live for an agent prompt change and names the file', () => {
    const decision = modeForChanges(['packages/agents/src/router/prompt.ts', 'README.md'], closure);
    expect(decision).toMatchObject({ mode: 'live', agentFiles: ['packages/agents/src/router/prompt.ts'] });
    expect(decision.reason).toContain('packages/agents/src/router/prompt.ts');
  });

  it('runs live for the eval suites, the worker entry points, the lockfile and this workflow', () => {
    for (const file of [
      'packages/evals/fixtures/router/complaint-mess.json',
      'packages/evals/promptfoo/router.yaml',
      'apps/worker/src/lead-agent.ts',
      'pnpm-lock.yaml',
      '.github/workflows/ci.yml',
    ])
      expect(modeForChanges([file], closure).mode, file).toBe('live');
  });

  it('runs live for dependencies reached through production worker entry points', () => {
    for (const file of [
      'packages/orchestration/src/suggest-slots.ts',
      'apps/worker/src/quote-draft.ts',
      'apps/worker/src/call-first.ts',
    ])
      expect(modeForChanges([file], closure).mode, file).toBe('live');
  });

  it('compares root manifest dependency fields from git, ignoring scripts and key order', () => {
    const root = fs.mkdtempSync(path.join(process.cwd(), '.gate-mode-test-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const write = (manifest: object) =>
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest));
    const commit = () => {
      git('add', 'package.json');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'fixture',
      );
    };
    try {
      git('init', '--quiet');
      const original = { dependencies: { a: '1', b: '2' }, scripts: { build: 'old' } };
      write(original);
      commit();
      const base = git('rev-parse', 'HEAD');
      write({ scripts: { build: 'new' }, dependencies: { b: '2', a: '1' } });
      commit();
      expect(decide(['--base', base], root).mode).toBe('label');
      for (const change of [
        { dependencies: { a: '2' } },
        { devDependencies: { tool: '2' } },
        { pnpm: { overrides: { sdk: '2' } } },
        { packageManager: 'pnpm@12.9.1' },
      ]) {
        write({ ...original, ...change });
        commit();
        expect(decide(['--base', base], root).mode).toBe('live');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['packages/agents/package.json', 'live', false],
    ['packages/agents/src/turn/state-config.json', 'live', false],
    ['packages/agents/src/turn/state-config.json', 'live', true],
    ['packages/agents/facts/business-facts.json', 'live', false],
    ['packages/agents/src/turn/runtime.ts', 'live', false],
    ['apps/worker/src/lead-agent.ts', 'live', false],
    ['packages/agents/src/turn/runtime.test.ts', 'label', false],
    ['packages/agents/facts/README.md', 'label', false],
  ])('classifies deletion of %s as %s using the base graph', (deleted, mode, rename) => {
    const root = fs.mkdtempSync(path.join(process.cwd(), '.gate-mode-test-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const write = (file: string, text: string) => {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    };
    const commit = () => {
      git('add', '-A');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'fixture',
      );
    };
    try {
      git('init', '--quiet');
      write('apps/worker/src/lead-agent.ts', "import '@handy-os/agents';");
      write(
        'packages/agents/package.json',
        JSON.stringify({ name: '@handy-os/agents', exports: './src/turn/runtime.ts' }),
      );
      write(
        'packages/agents/src/turn/runtime.ts',
        `
        new URL('./state-config.json', import.meta.url);
        new URL('../../facts/', import.meta.url);
        import './runtime.test';
      `,
      );
      write('packages/agents/src/turn/state-config.json', '{}');
      write('packages/agents/facts/business-facts.json', '{}');
      write('packages/agents/facts/README.md', 'Fixture');
      write('packages/agents/src/turn/runtime.test.ts', 'export {};');
      commit();
      const base = git('rev-parse', 'HEAD');
      if (rename) fs.renameSync(path.join(root, deleted), path.join(root, deleted + '.renamed'));
      else fs.unlinkSync(path.join(root, deleted));
      commit();
      expect(decide(['--base', base], root).mode).toBe(mode);
      expect(decide(['--base', base, '--files', deleted], root).mode).toBe(mode);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs live for reachable workspace manifests and label for unrelated manifests', () => {
    expect(modeForChanges(['packages/agents/package.json'], closure).mode).toBe('live');
    expect(modeForChanges(['packages/ui/package.json'], closure).mode).toBe('label');
  });

  it('runs live on a push or a schedule whatever changed', () => {
    expect(decide(['--event', 'push']).mode).toBe('live');
    expect(decide(['--event', 'schedule']).mode).toBe('live');
  });

  it('decides a dry run from the files named', () => {
    expect(decide(['--files', 'packages/agents/src/turn/loop.test.ts']).mode).toBe('label');
    expect(decide(['--files', 'packages/agents/src/turn/prompt.ts']).mode).toBe('live');
  });

  it('runs label mode, and says why, when live is chosen with no credential', () => {
    const live = modeForChanges(['packages/agents/src/router/prompt.ts'], closure);
    expect(withCredential(live, true).mode).toBe('live');
    const label = withCredential(live, false);
    expect(label.mode).toBe('label');
    expect(label.reason).toMatch(/OPENROUTER_API_KEY secret is not available/);
  });
});
