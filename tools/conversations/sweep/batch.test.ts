import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ModelClient } from '@handy-os/agents';
import type { SpendGuard } from '@handy-os/evals';
import { playBatch } from './batch';
import { PERSONAS } from './personas';
import { playPersona, judgeInto, type PersonaResult } from './play';

vi.mock('./play', () => ({ playPersona: vi.fn(), judgeInto: vi.fn() }));

describe('batch reservations', () => {
  it.each([40, 60])('finishes a complete batch costing %ip without reserving more work', async (cost) => {
    const { outcome, spent } = await batch(1, cost);
    expect(outcome).toEqual({ played: 1, halted: null });
    expect(spent).toBe(cost);
  });

  it('counts completed rejudgements even at the cap', async () => {
    const { outcome, spent } = await batch(1, 60, true);
    expect(outcome).toEqual({ played: 1, halted: null });
    expect(spent).toBe(60);
  });

  it('stops an incomplete selection below the cap when the next reservation cannot fit', async () => {
    const { outcome, spent } = await batch(2, 40);
    expect(outcome.played).toBe(1);
    expect(outcome.halted).toContain('leaves less than one more conversation');
    expect(spent).toBe(40);
  });
});

async function batch(count: number, cost: number, rejudge = false) {
  const dir = mkdtempSync(join(tmpdir(), 'sweep-batch-'));
  let spent = 0;
  const guard = {
    get spentPence() {
      return spent;
    },
    add(pence: number) {
      spent += pence;
      return { stop: spent >= 60 ? 'cap reached' : null };
    },
  } as unknown as SpendGuard;
  vi.mocked(playPersona).mockImplementation(async (persona) => {
    guard.add(cost);
    return {
      id: persona.id,
      outcome: 'quote_sent',
      turns: [],
      faults: [],
      durationMs: 1,
      spentPence: { total: cost, customer: 0, judge: 0 },
    } as unknown as PersonaResult;
  });
  vi.mocked(judgeInto).mockImplementation(async () => {
    guard.add(cost);
  });
  try {
    const chosen = PERSONAS.slice(0, count);
    const outcome = await playBatch({
      chosen,
      rejudge: rejudge
        ? chosen.map(
            (p) =>
              ({
                id: p.id,
                outcome: 'quote_sent',
                faults: [],
                spentPence: { total: 0, judge: 0 },
              }) as unknown as PersonaResult,
          )
        : undefined,
      guard,
      inner: {} as ModelClient,
      concurrency: 1,
      maxTurns: 1,
      capPence: 60,
      personaDir: dir,
      calls: [],
      callsFile: null,
      open: new Set(),
      log: () => {},
    });
    expect(JSON.parse(readFileSync(join(dir, `${chosen[0]!.id}.json`), 'utf8')).outcome).toBe('quote_sent');
    return { outcome, spent };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    vi.mocked(playPersona).mockReset();
    vi.mocked(judgeInto).mockReset();
  }
}
