/** The conversations' guarded client: what stops one conversation, and what stops the whole run. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  beforeProviderCall,
  enableSpendMeter,
  noteModelCall,
  type ModelClient,
  type StructuredCall,
} from '@handy-os/agents';
import { SpendGuard } from '@handy-os/evals';
import { guardedClient } from './spend';

let dir: string;
let guard: SpendGuard;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'conversation-spend-'));
  guard = SpendGuard.begin({
    runId: 'run-spend',
    kind: 'eval-harness',
    projectedPence: 10,
    caps: { runPence: 500, dayPence: 2000, allowParallel: false },
    dir,
    pid: 111,
    alive: () => true,
  });
  enableSpendMeter();
});
afterEach(() => {
  guard.finish('done');
  rmSync(dir, { recursive: true, force: true });
});

/** A model client whose every call reaches the provider and ends as `how` says. */
const inner = (how: 'refused' | 'unpriced' | 'priced'): ModelClient =>
  ({
    structured: async () => {
      beforeProviderCall();
      if (how === 'refused')
        return {
          output: null,
          error: 'the gateway answered 402: This request would exceed your available credits',
        };
      noteModelCall({
        provider: 'gateway',
        model: how === 'priced' ? 'claude-sonnet-5-5' : 'a-model-with-no-price',
        shape: 'structured',
        usage: { inputTokens: 10, outputTokens: 10 },
      });
      return { output: { ok: true }, error: null };
    },
  }) as unknown as ModelClient;

const call = { role: 'router', model: 'x', system: '', user: '' } as unknown as StructuredCall<unknown>;

describe('a guarded conversation client', () => {
  // The live scoreboard's run, 26 Oct 2026: one 402 halted the whole sweep batch.
  it('stops only its own conversation on a call the gateway refused, billing nothing', async () => {
    const client = guardedClient(inner('refused'), guard, () => {});
    await client.structured(call);
    expect(client.stopped()).toBe('a model call the gateway refused');
    expect(client.haltsRun()).toBe(false);
    await expect(client.structured(call)).rejects.toThrow(/conversation spend stopped/);
    // The next conversation's client goes on.
    const next = guardedClient(inner('priced'), guard, () => {});
    await next.structured(call);
    expect(next.stopped()).toBeNull();
  });

  it('stops the run on a call that ran and could not be priced', async () => {
    const client = guardedClient(inner('unpriced'), guard, () => {});
    await client.structured(call);
    expect(client.stopped()).toBe('an unpriced model call');
    expect(client.haltsRun()).toBe(true);
  });
});
