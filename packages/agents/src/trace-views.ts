/**
 * What the model-calling steps of a turn say of themselves on the desk's trace (@handy-os/desk
 * trace.ts): the router's reading, a lane's specialist and the composer, each reduced to what a
 * person reading a failed journey needs. Every function here is a pass-through while no trace is
 * being taken, which is every production call. The guards' and a held item's views are in
 * @handy-os/desk.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/trace-views.ts`.
 */
import { span, tracing, type SpecialistReturn, type Turn } from '@handy-os/desk';
import type { Route } from './router';
import type { StructuredResult } from './models/shape';

const turnView = (turn: Turn) => ({
  turnId: turn.id,
  kind: turn.kind,
  channel: turn.channel,
  body: turn.body,
  media: turn.media.length,
});

/** The router's reading of a turn: the intent, the lanes it routes to, what it held and every net that fired. */
export function traceRoute(turn: Turn, run: () => Promise<Route>): Promise<Route> {
  if (!tracing()) return run();
  return span(
    'router',
    'router',
    async (s) => {
      const r = await run();
      s.set({
        output: {
          intent: r.intent,
          continuity: r.continuity,
          turnKind: r.turnKind,
          lanes: r.subjects,
          asks: r.asks,
          held: r.held,
          exceptions: r.exceptions,
          nets: r.nets,
          proposedStage: r.proposedStage,
          sendNothing: r.sendNothing,
          fallback: r.fallback,
        },
        flag: r.fallback
          ? 'the reading failed, so this is the fallback route'
          : r.intent === null && !r.sendNothing
            ? 'the router named no intent'
            : r.held.length
              ? `a subject with no lane this turn: ${r.held.map((h) => h.intent).join(', ')}`
              : null,
      });
      return r;
    },
    { input: turnView(turn) },
  );
}

/** One lane's specialist on a turn: the facts it recorded, what it proposes, what it holds, its tools and its note. */
export function traceSpecialist<T extends SpecialistReturn | null>(
  lane: SpecialistReturn['specialist'],
  turn: Turn,
  run: () => Promise<T>,
): Promise<T> {
  if (!tracing()) return run();
  return span(
    'specialist',
    lane,
    async (s) => {
      const out = await run();
      if (!out) {
        s.set({ output: null, metadata: { ran: false } });
        return out;
      }
      const holds = out.proposal?.holds ?? [];
      s.set({
        output: {
          factIds: out.factIds,
          proposal: out.proposal,
          notes: out.notes ?? [],
          note: out.note ?? null,
          tools: (out.toolCalls ?? []).map(
            (c) => `${c.server ?? 'none'}.${c.tool}${c.outcome === 'refused' ? ' refused' : ''}`,
          ),
        },
        error: out.error,
        flag: holds.length ? `holds for Ben: ${holds.map((h) => h.reason).join(', ')}` : null,
      });
      return out;
    },
    { input: turnView(turn) },
  );
}

/** One composer call: what it was asked to carry and the words it wrote. */
export function traceCompose<O extends { reply: string; factIds: string[]; kbIds: string[] }>(
  about: { turn: Turn; lanes: readonly string[]; fixedLines: readonly string[]; retry: boolean },
  run: () => Promise<StructuredResult<O>>,
): Promise<StructuredResult<O>> {
  if (!tracing()) return run();
  return span(
    'composer',
    about.retry ? 'composer (retry)' : 'composer',
    async (s) => {
      const res = await run();
      s.set({
        output: res.output
          ? { reply: res.output.reply, factIds: res.output.factIds, kbIds: res.output.kbIds }
          : null,
        error: res.refused ? 'the composer declined' : res.error,
        flag: res.output && res.output.reply === '' ? 'the composer wrote an empty reply' : null,
      });
      return res;
    },
    { input: { ...turnView(about.turn), lanes: about.lanes, fixedLines: about.fixedLines } },
  );
}
