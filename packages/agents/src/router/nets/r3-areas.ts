/**
 * R3, retired as a net: "do you cover my area?" is a general question the reviewed areas row answers, read by
 * Scoping or Service from the shared read server. It is named as one only where no lane that reads the row is routed.
 */
import { asksAboutOurArea } from '@handy-os/desk';
import { lanesOfAsk } from '../lanes';
import { netLine, quoted } from '../types';
import { netAsk, type NetContext } from './context';

export function areasNet(ctx: NetContext): void {
  const { file, turn } = ctx;
  if (!asksAboutOurArea(turn.body) || ctx.portal || ctx.sendNothing) return;
  const readsTheRow = ctx.asks.some((a) =>
    lanesOfAsk(file, a.intent, false).some((l) => l === 'scoping' || l === 'service'),
  );
  if (readsTheRow)
    ctx.nets.push(
      netLine('R3', `an areas question (${quoted(turn.body)}): the areas row is read by the routed lane`),
    );
  else
    netAsk(
      ctx,
      'R3',
      `an areas question (${quoted(turn.body)}), answered from the areas row`,
      'general_question',
      turn.body,
    );
}
