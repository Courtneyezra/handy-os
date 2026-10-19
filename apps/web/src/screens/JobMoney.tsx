import type { JobPayView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card } from '@handy-os/ui';
import { useState } from 'react';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { Muted, Section } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { ReversePayout } from './PayoutReversal';

export function PayAmounts({ pay }: { pay: JobPayView }) {
  return (
    <div className="hs-stack">
      {pay.approvedPayPence !== null && (
        <p>
          Your approved pay {formatPence(pay.approvedPayPence)}, including materials{' '}
          {formatPence(pay.materialsPence)}.
        </p>
      )}
      <p>
        Owed {formatPence(pay.owedPence)} · Paid {formatPence(pay.paidPence)}
      </p>
      {pay.status === 'awaiting_sign_off' && <Muted>Awaiting payout approval; tax is worked out then.</Muted>}
      {!!pay.taxDeductionPence && <Muted>Tax withheld {formatPence(pay.taxDeductionPence)}</Muted>}
      {!!pay.vatPence && <Muted>VAT added {formatPence(pay.vatPence)}</Muted>}
      {pay.status === 'sending' && <Muted>Bank payment awaiting confirmation.</Muted>}
      {pay.paidOn && <Muted>Paid on {pay.paidOn}</Muted>}
      {pay.status === 'reversed' && <Muted>This payout was reversed.</Muted>}
    </div>
  );
}

export function JobPay({ jobId }: { jobId: string }) {
  const pay = useRoute('jobPay', { jobId }, { refetchInterval: LIVE_REFRESH_MS });
  const quote = useRoute('handymanQuote', { jobId });
  if (pay.data?.approvedPayPence != null) return <PayAmounts pay={pay.data} />;
  if (!quote.data) return null;
  return <p>This job pays you {formatPence(quote.data.payPence)}.</p>;
}

export const BLOCKER_WORDS: Record<string, string> = {
  completion_not_validated: 'Awaiting both completion confirmations and validation',
  no_completion_photos: 'Completion photos missing',
  payout_paperwork_missing: 'Payout statement or self-billing paperwork missing',
  balance_unpaid: 'Customer balance unpaid',
  job_not_done: 'Work not finished',
  approved_pay_missing: 'Approved pay missing',
  lead_missing: 'No lead handyman',
  tax_profile_missing: 'Tax paperwork missing',
  agreement_missing: 'Agreement missing',
  cis_verification_missing: 'Not yet verified with HMRC',
  receipt_not_checked: 'Receipt waiting for Ben to check',
};

/** Ben checks the bank himself; recording a transfer sends no money. */
export function DeskJobMoney({ jobId }: { jobId: string }) {
  const view = useRoute('deskJobMoney', { jobId }, { refetchInterval: LIVE_REFRESH_MS });
  const me = useRoute('me');
  const canDecide = me.data?.capabilities.includes('approvals.decide') ?? false;
  const changed = ['deskJobMoney', 'deskPayouts', 'deskJobs', 'jobSheet', 'handymanWork', 'jobPay'] as const;
  const sign = usePost('signOffJob', { jobId }, changed);
  const record = usePost('recordManualPayout', { jobId }, changed);
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [verified, setVerified] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  if (view.isPending) return <Loading label="Loading job money" />;
  if (view.isError) return <Failed what="job money" onRetry={() => void view.refetch()} />;
  const money = view.data;
  const busy = sign.isPending || record.isPending;
  return (
    <Section title="Handyman payment">
      <Card>
        <div className="hs-stack">
          <p>
            Handyman pay{' '}
            {money.approvedPayPence === null ? 'not approved' : formatPence(money.approvedPayPence)}. Owed{' '}
            {formatPence(money.owedPence)} · Paid {formatPence(money.paidPence)}.
          </p>
          <Muted>Materials {formatPence(money.materialsPence)}</Muted>
          {!!money.taxDeductionPence && <Muted>Tax withheld {formatPence(money.taxDeductionPence)}</Muted>}
          {!!money.vatPence && <Muted>VAT added {formatPence(money.vatPence)}</Muted>}
          <p>{money.customerPaid ? 'Customer paid in full.' : 'Customer balance outstanding.'}</p>
          {money.blockers.map((word) => (
            <Muted key={word}>{BLOCKER_WORDS[word] ?? word}</Muted>
          ))}
          {!money.payoutId && canDecide && (
            <Button
              variant="dark"
              disabled={busy || money.blockers.length > 0}
              onClick={() => {
                setSaid(null);
                void sign
                  .mutateAsync({})
                  .then(() => setSaid('Payout approved. The handyman is owed his pay.'))
                  .catch(() =>
                    setSaid(
                      'Payout approval is waiting on completion, payment, receipts or paperwork. Check the records and try again.',
                    ),
                  );
              }}
            >
              Approve handyman payout
            </Button>
          )}
          {money.payoutId && money.status === 'owed' && canDecide && (
            <form
              className="hs-stack"
              onSubmit={(event) => {
                event.preventDefault();
                setSaid(null);
                void record
                  .mutateAsync({ reference, paidOn, amountPence: money.owedPence, verified })
                  .then(() => setSaid('Bank transfer recorded.'))
                  .catch(() =>
                    setSaid('That transfer could not be recorded. Check the amount, reference and date.'),
                  );
              }}
            >
              <Muted>
                Transfer {formatPence(money.owedPence)} through your bank, then record it here. This records
                your transfer; it sends no money.
              </Muted>
              <label className="hs-stack">
                Bank transfer reference
                <input
                  className="hs-field"
                  required
                  maxLength={200}
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                />
              </label>
              <label className="hs-stack">
                Transfer date
                <input
                  className="hs-field"
                  type="date"
                  required
                  value={paidOn}
                  onChange={(event) => setPaidOn(event.target.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={verified}
                  onChange={(event) => setVerified(event.target.checked)}
                />{' '}
                I checked the bank transfer reached this handyman for {formatPence(money.owedPence)}.
              </label>
              <Button
                variant="dark"
                disabled={
                  busy ||
                  money.blockers.length > 0 ||
                  !money.customerPaid ||
                  !verified ||
                  !reference.trim() ||
                  !paidOn
                }
                type="submit"
              >
                Record bank transfer
              </Button>
            </form>
          )}
          {money.status === 'paid' && (
            <p>
              Paid on {money.paidOn}. Reference: {money.transferReference}
            </p>
          )}
          {money.status === 'paid' && money.payoutId && canDecide && (
            <ReversePayout payoutId={money.payoutId} netPence={money.paidPence} changes={changed} />
          )}
          {money.status === 'reversed' && <p>This payout was reversed. Nothing is owed or paid on it.</p>}
          {said && <p role="status">{said}</p>}
        </div>
      </Card>
    </Section>
  );
}
