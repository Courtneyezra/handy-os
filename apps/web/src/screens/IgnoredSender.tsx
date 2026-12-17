/** On the customer card of a sender tagged as spam: the tick, since when, and what it means. */
import type { DeskCustomerView } from '@handy-os/contracts';
import { timeLabel } from '../lib/format';
import { SpamTick } from './SpamTick';

export function IgnoredSender({ customer, now }: { customer: DeskCustomerView; now: Date }) {
  const { spam } = customer;
  if (!spam) return null;
  const since = timeLabel(spam.since, now);
  return (
    <div className="dk-ignored">
      <SpamTick partyId={customer.partyId} ticked={spam.ticked} label="Spam">
        <b>{spam.ticked ? `Spam since ${since}` : `Not spam, unticked ${since}`}</b>
        <span>
          {spam.ticked
            ? 'No reply and no card, and calls go to voicemail. Untick and the desk answers their latest message.'
            : 'The desk answers them. Tick to stop that again.'}
        </span>
      </SpamTick>
    </div>
  );
}
