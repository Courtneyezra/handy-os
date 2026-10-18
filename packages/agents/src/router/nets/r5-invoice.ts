/** R5: invoice or receipt words from a customer bound through a proven channel: Service reads that customer's invoice row (answers 11, 111, 126). */
import { asksAboutInvoice } from '@handy-os/desk';
import { quoted } from '../types';
import { netAsk, type NetContext } from './context';

export function invoiceNet(ctx: NetContext): void {
  const { turn } = ctx;
  if (turn.customerId && asksAboutInvoice(turn.body))
    netAsk(
      ctx,
      'R5',
      `invoice words from a bound customer (${quoted(turn.body)}): Service reads their invoice row`,
      'paying',
      turn.body,
    );
}
