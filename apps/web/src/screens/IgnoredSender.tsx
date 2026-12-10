/** On the customer card of a sender Ben called spam: since when, and the way back. */
import type { DeskCustomerView } from '@handy-os/contracts';
import { usePost } from '../api/hooks';
import { timeLabel } from '../lib/format';

export function IgnoredSender({ customer, now }: { customer: DeskCustomerView; now: Date }) {
  const undo = usePost('stopIgnoringSender', { partyId: customer.partyId }, [
    'deskCustomer',
    'deskJobCustomer',
  ]);
  if (!customer.ignored) return null;
  return (
    <div className="dk-ignored">
      <p>
        <b>{`Ignored as spam since ${timeLabel(customer.ignored.since, now)}`}</b>
        <span>What they send is kept, but nobody answers it and you get no card.</span>
      </p>
      <button
        type="button"
        className="hs-btn hs-btn-ghost"
        disabled={undo.isPending}
        onClick={() => undo.mutate({})}
      >
        Undo
      </button>
      {undo.isError && (
        <p role="alert" className="hs-alert">
          That did not go through. Try again.
        </p>
      )}
    </div>
  );
}
