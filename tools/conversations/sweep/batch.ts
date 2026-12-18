/**
 * One batch of simulated customers played at once over one spend guard: the sweep's own runner
 * (./cli.ts) and the evaluation harness (tools/harness) both play their customers through it. Each
 * customer keeps its own database and its own client over the guard, so what it spent and the
 * calls it made are its own however many play at once; each result is written to `personaDir` as
 * it finishes, so a batch can be resumed.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelClient } from '@handy-os/agents';
import { gbp, type SpendGuard } from '@handy-os/evals';
import { scriptedClient } from '../fake';
import type { Play } from '../harness';
import { guardedClient, type CallRecord } from '../spend';
import type { Persona } from './personas';
import { judgeInto, playPersona, type PersonaResult, type TurnMeter } from './play';

/** Measured in the pilot and used to refuse a batch projected over its cap. */
export const PROJECTED_PENCE_PER_PERSONA = 25;

export interface BatchOptions {
  chosen: readonly Persona[];
  guard: SpendGuard;
  /** The live model layer, or null for the scripted models. */
  inner: ModelClient | null;
  concurrency: number;
  maxTurns: number;
  approve?: readonly string[];
  capPence: number;
  personaDir: string;
  /** The calls made, by customer, for `calls-<run>.json`. */
  calls: (CallRecord & { persona: string | null })[];
  callsFile: string | null;
  /** Kept results to judge again in place of playing (`--rejudge`). */
  rejudge?: readonly PersonaResult[];
  /** Told of every play opened and closed, so an interrupted batch can close its databases. */
  open: Set<Play>;
  log: (line: string) => void;
}

export interface BatchOutcome {
  played: number;
  /** Why the batch stopped short of its list, when it did. */
  halted: string | null;
}

export async function playBatch(o: BatchOptions): Promise<BatchOutcome> {
  const fake = o.inner === null;
  const perPersona = o.rejudge?.length ? 1 : PROJECTED_PENCE_PER_PERSONA;
  const clientFor = (id: string) => {
    const scripted = fake ? scriptedClient() : null;
    let spent = 0;
    const meter: TurnMeter = { ms: 0, rounds: 0, pence: 0 };
    const client = guardedClient(scripted?.client ?? o.inner!, o.guard, (record) => {
      spent += record.costPence ?? 0;
      meter.ms += record.ms ?? 0;
      meter.pence += record.costPence ?? 0;
      if (record.role === 'lead.trace') meter.rounds += 1;
      o.calls.push({ persona: id, ...record });
    });
    return { client, spent: () => spent, meter: () => ({ ...meter }), beforeTurn: scripted?.beforeTurn };
  };
  const stopped = () => o.guard.add(0).stop;
  let played = 0;
  let inFlight = 0;
  let halted: string | null = null;
  const queue = [...o.chosen];
  const playOne = async (p: Persona) => {
    const { client, spent, meter, beforeTurn } = clientFor(p.id);
    const kept = o.rejudge?.find((r) => r.id === p.id);
    if (kept) {
      const before = spent();
      const faults = kept.faults.filter((f) => f.by === 'check');
      await judgeInto(kept, faults, client);
      kept.faults = faults;
      kept.spentPence.judge += spent() - before;
      kept.spentPence.total += spent() - before;
      writeFileSync(join(o.personaDir, `${p.id}.json`), JSON.stringify(kept, null, 2) + '\n');
      o.log(
        `${p.id}: rejudged; ${kept.faults.length} faults${kept.judgeError ? `; ${kept.judgeError}` : ''}`,
      );
      played += 1;
      return;
    }
    let mine: Play | null = null;
    const result = await playPersona(p, {
      client,
      spentPence: spent,
      meter,
      fake,
      beforeTurn,
      onPlay: (play) => {
        if (mine) o.open.delete(mine);
        mine = play;
        if (play) o.open.add(play);
      },
      maxTurns: o.maxTurns,
      approve: o.approve,
      log: o.log,
    });
    // A spent cap, or a call that ran unpriced, stops the batch; a call the gateway refused, billing
    // nothing, fails this conversation alone, kept as an error to play again.
    if (result.outcome === 'error' && /spend stopped/.test(result.outcomeDetail ?? '') && client.haltsRun()) {
      halted ??= `${p.id}: stopped by the spend guard; not kept`;
      return;
    }
    writeFileSync(join(o.personaDir, `${p.id}.json`), JSON.stringify(result, null, 2) + '\n');
    if (o.callsFile) writeFileSync(o.callsFile, JSON.stringify(o.calls, null, 2) + '\n');
    played += 1;
    o.log(
      `${p.id}: ${result.outcome}${result.outcomeDetail ? ` (${result.outcomeDetail})` : ''}; ${result.turns.length} turns; ${result.faults.length} faults; ${gbp(result.spentPence.total)} (customer ${gbp(result.spentPence.customer)}, judge ${gbp(result.spentPence.judge)}); ${Math.round(result.durationMs / 1000)}s`,
    );
  };
  const lane = async () => {
    for (;;) {
      if (!queue.length || halted || stopped()) return;
      // A conversation cut off by the cap is not kept, so one that would not fit beside those
      // already playing is not started: each in flight is held at the projected cost of one.
      if (!fake && o.guard.spentPence + (inFlight + 1) * perPersona > o.capPence) {
        halted ??= `${gbp(o.guard.spentPence)} spent leaves less than one more conversation under the ${gbp(o.capPence)} cap`;
        return;
      }
      const p = queue.shift();
      if (!p) return;
      inFlight += 1;
      try {
        await playOne(p);
      } finally {
        inFlight -= 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency, o.chosen.length) }, lane));
  return { played, halted: halted ?? (played === o.chosen.length ? null : stopped()) };
}
