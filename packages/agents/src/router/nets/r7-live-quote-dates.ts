/**
 * R7: date words from a person with a live quote add Scheduling if the router left it out; "help me book" is
 * R10's. A live quote is one the customer holds: live for figures, or the conversation's quote at the quoted or
 * accepted stage; what its picker shows now is the diary's to read (an expired one is "cannot book", answer 144).
 */
import { bookingHelpMatch, dateQuestionMatch } from '@handy-os/desk';
import { quoted } from '../types';
import { netAsk, type NetContext } from './context';

export function liveQuoteDatesNet(ctx: NetContext, liveFigureRefs: ReadonlySet<string>): void {
  const { file, turn } = ctx;
  const liveQuote =
    !!file.job.quoteRef &&
    (liveFigureRefs.has(file.job.quoteRef) || file.stage === 'quoted' || file.stage === 'accepted');
  const dateWords = dateQuestionMatch(turn.body);
  if (dateWords && liveQuote && !bookingHelpMatch(turn.body))
    netAsk(
      ctx,
      'R7',
      `date words (${quoted(dateWords)}) from a person with a live quote: Scheduling`,
      'booking',
      turn.body,
    );
}
