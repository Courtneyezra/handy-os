/**
 * The eval PR gate's mode (tools/evals/gate-mode.ts): a pull request that changes only tests, or
 * code the agents never reach, runs the gate in label mode with no model call; one that changes an
 * agent's prompt, its state config, the eval suites or this workflow runs it live.
 */
import { describe, expect, it } from 'vitest';
import { agentClosure, decide, modeForChanges, withCredential } from './gate-mode';

const closure = agentClosure();

describe('the eval gate mode', () => {
  it('reaches the agents, their prompts and the files they read, and not code they never run', () => {
    for (const file of [
      'tools/evals/agents.ts',
      'packages/agents/src/router/prompt.ts',
      'packages/agents/src/turn/prompt.ts',
      'packages/agents/src/turn/state-config.json',
      'packages/agents/facts/business-facts.json',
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
    expect(label.reason).toMatch(/ANTHROPIC_API_KEY secret is not available/);
  });
});
