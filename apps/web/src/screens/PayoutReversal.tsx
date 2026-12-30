/**
 * Reversing a paid payout, and the reason pickers the ops console's money actions share (WP9; PRD
 * section 6 requirements 25 and 26). A reversal is recorded in the books only: it sends no money,
 * and asks no bank for money back. Each needs a reason from its closed list.
 */
import {
  PAYOUT_REVERSAL_REASONS,
  REFUND_REASONS,
  type ApiRouteKey,
  type PayoutReversalReason,
  type RefundReason,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { usePost } from '../api/hooks';
import { wordsOf } from '../lib/format';
import { Muted } from '../ui/chrome';

export function RefundReasonPicker({
  value,
  onChange,
}: {
  value: RefundReason | '';
  onChange: (reason: RefundReason | '') => void;
}) {
  return (
    <label className="hs-stack">
      Why the refund is given
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as RefundReason | '')}
        className="hs-field"
      >
        <option value="">Choose a reason</option>
        {REFUND_REASONS.map((reason) => (
          <option key={reason} value={reason}>
            {wordsOf(reason)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Reverse one paid payout. The routes in `changes` are read again once it is recorded. */
export function ReversePayout({
  payoutId,
  netPence,
  handymanName,
  changes,
}: {
  payoutId: string;
  /** Whose payout it is, when the caller knows it: a job can have paid two handymen the same amount. */
  handymanName?: string;
  /** What he was sent, when the caller knows it. */
  netPence?: number;
  changes: readonly ApiRouteKey[];
}) {
  const reverse = usePost('deskReversePayout', { payoutId }, changes);
  const [reason, setReason] = useState<PayoutReversalReason | ''>('');
  const [said, setSaid] = useState<string | null>(null);
  return (
    <form
      className="hs-stack"
      aria-label="Reverse the payout"
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason) return;
        setSaid(null);
        void reverse
          .mutateAsync({ reason })
          .then(() => setSaid('Payout reversed in the books.'))
          .catch(() => setSaid('The payout could not be reversed. It may not be paid.'));
      }}
    >
      <Muted>
        Reversing takes the {netPence === undefined ? '' : `${formatPence(netPence)} `}payout
        {handymanName ? ` to ${handymanName}` : ''} out of the books. It sends no money and asks no bank for
        any back: arrange that with the handyman yourself.
      </Muted>
      <label className="hs-stack">
        Why it is reversed
        <select
          value={reason}
          onChange={(event) => setReason(event.target.value as PayoutReversalReason | '')}
          className="hs-field"
        >
          <option value="">Choose a reason</option>
          {PAYOUT_REVERSAL_REASONS.map((word) => (
            <option key={word} value={word}>
              {wordsOf(word)}
            </option>
          ))}
        </select>
      </label>
      <Button variant="ghost" block={false} type="submit" disabled={!reason || reverse.isPending}>
        Reverse the payout
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}
