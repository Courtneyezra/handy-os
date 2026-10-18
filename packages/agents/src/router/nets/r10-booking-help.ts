/** R10: "can you help me book?" goes to Scheduling, which makes it a callback while the picker shows no dates (answer 172) and the picker once it shows dates again. */
import { bookingHelpMatch } from '@handy-os/desk';
import { quoted } from '../types';
import { netAsk, type NetContext } from './context';

export function bookingHelpNet(ctx: NetContext): void {
  const bookingHelp = bookingHelpMatch(ctx.turn.body);
  if (bookingHelp)
    netAsk(
      ctx,
      'R10',
      `help to book asked (${quoted(bookingHelp)}): Scheduling, a callback while the picker shows no dates`,
      'booking',
      ctx.turn.body,
    );
}
