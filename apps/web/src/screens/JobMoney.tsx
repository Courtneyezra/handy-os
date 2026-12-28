import type {
  DeskVisitMoneyView,
  JobPayView,
  LeftJobPartView,
  ManualPayoutRequest,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card } from '@handy-os/ui';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { poundsToPence } from '../lib/format';
import { Muted, Section } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { ReversePayout } from './PayoutReversal';

/** `label` replaces the job's words for the pay figure, for work with no materials to include. */
export function PayAmounts({ pay, label }: { pay: JobPayView; label?: string }) {
  return (
    <div className="hs-stack">
      {pay.approvedPayPence !== null && (
        <p>
          {label
            ? `${label} ${formatPence(pay.approvedPayPence)}.`
            : `Your approved pay ${formatPence(pay.approvedPayPence)}, including materials ${formatPence(pay.materialsPence)}.`}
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

const CHANGED_BY_JOB_PAY = [
  'deskJobMoney',
  'deskPayouts',
  'deskJobs',
  'jobSheet',
  'handymanWork',
  'jobPay',
] as const;

export function DeskJobMoney({ jobId }: { jobId: string }) {
  const view = useRoute('deskJobMoney', { jobId }, { refetchInterval: LIVE_REFRESH_MS });
  const sign = usePost('signOffJob', { jobId }, CHANGED_BY_JOB_PAY);
  const record = usePost('recordManualPayout', { jobId }, CHANGED_BY_JOB_PAY);
  const part = usePost('approveLeftJobPart', { jobId }, CHANGED_BY_JOB_PAY);
  if (view.isPending) return <Loading label="Loading job money" />;
  if (view.isError) return <Failed what="job money" onRetry={() => void view.refetch()} />;
  const money = view.data;
  return (
    <DeskPayment
      money={money}
      busy={sign.isPending || record.isPending}
      approve={() => sign.mutateAsync({})}
      record={(transfer) => record.mutateAsync(transfer)}
      changes={CHANGED_BY_JOB_PAY}
      waiting="Payout approval is waiting on completion, payment, receipts or paperwork. Check the records and try again."
      unpaidByCustomer={!money.customerPaid}
    >
      <p>{money.customerPaid ? 'Customer paid in full.' : 'Customer balance outstanding.'}</p>
      {money.leftJob?.map((left) => (
        <LeftJobPart
          key={left.contractorPartyId}
          left={left}
          busy={part.isPending}
          approve={(partPence) => part.mutateAsync({ contractorPartyId: left.contractorPartyId, partPence })}
          record={(transfer) => record.mutateAsync(transfer)}
        />
      ))}
    </DeskPayment>
  );
}

/**
 * A handyman who started the job and left it: the row he agreed to, and Ben's own part of it. The part
 * is a figure Ben types, never worked out from the hours the handyman spent. A part of £0 is his decision
 * to pay him nothing.
 */
function LeftJobPart({
  left,
  busy,
  approve,
  record,
}: {
  left: LeftJobPartView;
  busy: boolean;
  approve: (partPence: number) => Promise<unknown>;
  record: (transfer: ManualPayoutRequest) => Promise<unknown>;
}) {
  const me = useRoute('me');
  const canDecide = me.data?.capabilities.includes('approvals.decide') ?? false;
  const [pounds, setPounds] = useState('');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [verified, setVerified] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const pence = partToPence(pounds);
  const valid = pence !== null && pence <= left.agreedPayPence;
  return (
    <div className="hs-stack">
      <p>
        {left.handymanName} left this job after starting it. He agreed to {formatPence(left.agreedPayPence)}.
      </p>
      {left.partPence === 0 && <p>Decided: nothing is paid to {left.handymanName} for it.</p>}
      {!!left.partPence && (
        <p>
          Part approved: {formatPence(left.partPence)}. Owed {formatPence(left.owedPence)} · Paid{' '}
          {formatPence(left.paidPence)}.
        </p>
      )}
      {left.status === 'paid' && (
        <p>
          Paid on {left.paidOn}. Reference: {left.transferReference}
        </p>
      )}
      {left.blockers.map((word) => (
        <Muted key={word}>{BLOCKER_WORDS[word] ?? word}</Muted>
      ))}
      {left.partPence === null && canDecide && (
        <form
          className="hs-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (pence === null) return;
            setSaid(null);
            void approve(pence)
              .then(() => setSaid('Part decided.'))
              .catch(() => setSaid('That part could not be approved.'));
          }}
        >
          <label className="hs-stack">
            Part to pay him, up to {formatPence(left.agreedPayPence)} (£, or 0 to pay nothing)
            <input
              className="hs-field"
              inputMode="decimal"
              value={pounds}
              onChange={(event) => setPounds(event.target.value)}
            />
          </label>
          <Button variant="dark" type="submit" disabled={busy || !valid || left.blockers.length > 0}>
            Approve part for {left.handymanName}
          </Button>
        </form>
      )}
      {left.status === 'owed' && canDecide && left.payoutId && (
        <form
          className="hs-stack"
          onSubmit={(event) => {
            event.preventDefault();
            setSaid(null);
            void record({
              reference,
              paidOn,
              amountPence: left.owedPence,
              verified: true,
              payoutId: left.payoutId!,
            })
              .then(() => setSaid('Bank transfer recorded.'))
              .catch(() =>
                setSaid('That transfer could not be recorded. Check the amount, reference and date.'),
              );
          }}
        >
          <Muted>
            Transfer {formatPence(left.owedPence)} through your bank, then record it here. This records your
            transfer; it sends no money.
          </Muted>
          <label className="hs-stack">
            Bank transfer reference for {left.handymanName}
            <input
              className="hs-field"
              required
              maxLength={200}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </label>
          <label className="hs-stack">
            Transfer date for {left.handymanName}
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
            I checked the bank transfer reached {left.handymanName} for {formatPence(left.owedPence)}.
          </label>
          <Button
            variant="dark"
            type="submit"
            disabled={busy || left.blockers.length > 0 || !verified || !reference.trim() || !paidOn}
          >
            Record bank transfer for {left.handymanName}
          </Button>
        </form>
      )}
      {said && <p role="status">{said}</p>}
    </div>
  );
}

/** Exact pounds and pence: 0 is a decision to pay nothing, anything that is not an amount is null. */
const partToPence = (text: string): number | null =>
  /^0(?:\.0{1,2})?$/.test(text.trim()) ? 0 : poundsToPence(text);

/**
 * One payout as Ben approves it, pays it and records the transfer, for a job or a home visit.
 * He checks the bank himself; recording a transfer sends no money.
 */
export function DeskPayment({
  money,
  busy,
  approve,
  record,
  changes,
  waiting,
  unpaidByCustomer = false,
  children,
}: {
  money: DeskVisitMoneyView;
  busy: boolean;
  approve: () => Promise<unknown>;
  record: (transfer: ManualPayoutRequest) => Promise<unknown>;
  changes: ComponentProps<typeof ReversePayout>['changes'];
  /** What to say when approval is refused. */
  waiting: string;
  /** A job's transfer is recorded only once its customer has paid; a visit has no customer to wait for. */
  unpaidByCustomer?: boolean;
  children?: ReactNode;
}) {
  const me = useRoute('me');
  const canDecide = me.data?.capabilities.includes('approvals.decide') ?? false;
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [verified, setVerified] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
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
          {children}
          {money.blockers.map((word) => (
            <Muted key={word}>{BLOCKER_WORDS[word] ?? word}</Muted>
          ))}
          {!money.payoutId && canDecide && (
            <Button
              variant="dark"
              disabled={busy || money.blockers.length > 0}
              onClick={() => {
                setSaid(null);
                void approve()
                  .then(() => setSaid('Payout approved. The handyman is owed his pay.'))
                  .catch(() => setSaid(waiting));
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
                // The form's button stays shut until the box is ticked.
                void record({ reference, paidOn, amountPence: money.owedPence, verified: true })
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
                  unpaidByCustomer ||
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
            <ReversePayout payoutId={money.payoutId} netPence={money.paidPence} changes={changes} />
          )}
          {money.status === 'reversed' && <p>This payout was reversed. Nothing is owed or paid on it.</p>}
          {said && <p role="status">{said}</p>}
        </div>
      </Card>
    </Section>
  );
}
