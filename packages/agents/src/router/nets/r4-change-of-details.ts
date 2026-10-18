/** R4: a change of details. Service reads the new value; the desk reads it back, and the customer's yes writes it (answer 253). */
import { asksToChangeDetails } from '@handy-os/desk';
import { quoted } from '../types';
import { netAsk, type NetContext } from './context';

export function changeOfDetailsNet(ctx: NetContext): void {
  const { turn } = ctx;
  if (asksToChangeDetails(turn.body))
    netAsk(
      ctx,
      'R4',
      `a change of details asked (${quoted(turn.body)}): read back to them, and their yes updates the record`,
      'change_of_details',
      turn.body,
    );
}
