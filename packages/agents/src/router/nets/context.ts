/**
 * What every net reads and writes on one turn (step 4): the turn and its file, the belts, the
 * model's reading, the subjects named so far and the stored net lines. A net adds to `asks` and
 * `nets`; it never removes what another put there.
 */
import type { Belts, CaseFile, Intent, Turn } from '@handy-os/desk';
import type { CommunicationVerdict, RawRouterOutput } from '../schema';
import { netLine, type NetName } from '../types';

export interface NetContext {
  file: CaseFile;
  turn: Turn;
  belts: Belts;
  /** The model's reading, with the intake's communication reading where it read the turn; null when it failed. */
  reading: (Omit<RawRouterOutput, 'communication'> & { communication: CommunicationVerdict }) | null;
  asks: Array<{ intent: Intent; asked: string }>;
  nets: string[];
  /** No customer subject on the turn: nothing is sent, and no net adds a subject. */
  sendNothing: boolean;
  /** The quote page's acceptance, Quoting's alone. */
  portal: boolean;
}

/**
 * A net names the subject the router left out, so its lane comes from the registry inside the
 * two-lane cap like any other subject (X31: a subject no room is left for is held, never a third
 * lane). A firing is stored whether the router had already named the subject or the net added it,
 * so a net that fires routinely on plain intent shows up as such.
 */
export function netAsk(ctx: NetContext, rule: NetName, what: string, ask: Intent, words: string): void {
  if (ctx.sendNothing || ctx.portal) return;
  const named = ctx.asks.some((a) => a.intent === ask);
  if (!named)
    ctx.asks.push({ intent: ask, asked: words.trim().slice(0, 200) || ctx.turn.body.slice(0, 200) });
  ctx.nets.push(
    netLine(
      rule,
      `${what}: ${named ? `the router read it as ${ask}` : `${ask} added to the turn's subjects`}`,
    ),
  );
}
