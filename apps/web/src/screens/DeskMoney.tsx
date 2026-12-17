/**
 * What a customer has been quoted and billed, drawn on the desk's Customer card from the read that
 * holds it (`DeskCustomerView`): the money line under the contact, the Quotes and Invoices tabs, and
 * the quote lines of a job that was moved over. It adds no data and starts nothing: the preview of
 * a quote page is the desk's read-only one, which holds no price and offers no booking.
 */
import type {
  Channel,
  DeskCustomerView,
  DeskInvoiceRow,
  DeskQuoteRow,
  DeskQuoteState,
} from '@handy-os/contracts';
import { useState } from 'react';
import { useApiClient, useRoute } from '../api/hooks';
import { dayTimeLabel, dayWords, poundsLabel } from '../lib/format';

const STATE_WORDS: Record<DeskQuoteState, { words: string; tone: 'good' | 'bad' | 'wait' }> = {
  paid: { words: 'Paid', tone: 'good' },
  opened: { words: 'Opened, not booked', tone: 'wait' },
  not_opened: { words: 'Not opened', tone: 'wait' },
  replaced: { words: 'Replaced', tone: 'wait' },
  lapsed: { words: 'Lapsed', tone: 'bad' },
  declined: { words: 'Declined', tone: 'bad' },
  from_old_app: { words: 'From the old app', tone: 'wait' },
};

const CHANNEL_WORDS: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'text',
  email: 'email',
  form: 'the form',
  call: 'a call',
};

const KIND_WORDS = { deposit: 'Deposit', balance: 'Balance', full: 'Paid in full' } as const;
const STATUS_WORDS = { open: 'Open', paid: 'Paid', void: 'Void' } as const;

/** What they owe and have paid, and the standing request to stop contact, under the contact line. */
export function MoneyLine({ customer }: { customer: DeskCustomerView }) {
  const { money, stopContact } = customer;
  if (!money.owedPence && !money.paidPence && !stopContact) return null;
  return (
    <div className="dm-line">
      <p>
        <span>Owes {poundsLabel(money.owedPence)}</span>
        <span>Paid {poundsLabel(money.paidPence)} in all</span>
      </p>
      {stopContact && (
        <p className="dm-stop">{`Asked us to stop contact since ${dayTimeLabel(stopContact.since)}.`}</p>
      )}
    </div>
  );
}

function StateTag({ row }: { row: Pick<DeskQuoteRow, 'state' | 'fromOldApp'> }) {
  const one = STATE_WORDS[row.state];
  return (
    <>
      <span className={`dk-tag dk-${one.tone}`}>{one.words}</span>
      {row.fromOldApp && row.state !== 'from_old_app' && (
        <span className="dk-tag dk-wait">From the old app</span>
      )}
    </>
  );
}

function QuoteItem({
  row,
  preview,
  onPreview,
}: {
  row: DeskQuoteRow;
  preview: boolean;
  onPreview: (jobId: string) => void;
}) {
  return (
    <li className="dm-item">
      <p className="dm-head">
        <b>{`${row.title} · version ${row.versionNo}`}</b>
        <strong>{poundsLabel(row.totalPence)}</strong>
      </p>
      <p className="dm-tags">
        <StateTag row={row} />
      </p>
      <dl className="dm-facts">
        <div>
          <dt>Sent</dt>
          <dd>
            {row.sentAt
              ? `${dayTimeLabel(row.sentAt)}${row.channel ? ` by ${CHANNEL_WORDS[row.channel]}` : ''}`
              : 'Not sent from here'}
          </dd>
        </div>
        <div>
          <dt>Opened</dt>
          <dd>{row.openedAt ? dayTimeLabel(row.openedAt) : 'Not yet'}</dd>
        </div>
        {row.priceHeldUntil && (
          <div>
            <dt>Price held to</dt>
            <dd>{dayTimeLabel(row.priceHeldUntil)}</dd>
          </div>
        )}
        <div>
          <dt>Follow-ups</dt>
          <dd>{row.followUps}</dd>
        </div>
        {row.paid && (
          <div>
            <dt>Paid</dt>
            <dd>{`${poundsLabel(row.paid.amountPence)}, ${dayTimeLabel(row.paid.at)}`}</dd>
          </div>
        )}
        {row.handyman && (
          <div>
            <dt>Handyman</dt>
            <dd>{row.handyman}</dd>
          </div>
        )}
        {row.invoice && (
          <div>
            <dt>Invoice</dt>
            <dd>{`No. ${row.invoice.number}`}</dd>
          </div>
        )}
      </dl>
      {!preview && !row.fromOldApp && row.state !== 'replaced' && (
        <button type="button" className="dk-link" onClick={() => onPreview(row.jobId)}>
          Open as they see it
        </button>
      )}
    </li>
  );
}

/** The quote page as the desk's read gives it: what the customer is told, with nothing to press. */
function QuotePreview({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const found = useRoute('deskQuotePreview', { jobId });
  const view = found.data;
  const quote = view?.quote;
  return (
    <section className="dm-preview" aria-label="The quote as they see it">
      <p className="dm-head">
        <b>As they see it</b>
        <button type="button" className="dk-link" onClick={onClose}>
          Close preview
        </button>
      </p>
      {!view ? (
        <p className="dk-quiet">
          {found.isError ? 'The quote page could not be loaded.' : 'Loading the quote page'}
        </p>
      ) : !quote ? (
        <p className="dk-quiet">There is no price on this quote yet.</p>
      ) : (
        <>
          <h4>{view.jobTitle}</h4>
          {quote.explanation && <p>{quote.explanation}</p>}
          <ul className="dm-lines">
            {quote.lines.map((line) => (
              <li key={line.key}>
                <span>{line.description}</span>
                <span>{poundsLabel(line.pricePence)}</span>
              </li>
            ))}
          </ul>
          <p className="dm-head">
            <b>Total</b>
            <strong>{poundsLabel(quote.totalPence)}</strong>
          </p>
          <p className="dk-quiet">
            {`Deposit ${poundsLabel(quote.deposit.duePence)}, or ${poundsLabel(quote.payInFull.duePence)} in full. `}
            This is a look only: it holds no price and books nothing.
          </p>
        </>
      )}
    </section>
  );
}

export function QuotesTab({ customer }: { customer: DeskCustomerView }) {
  const [previewing, setPreviewing] = useState<string | null>(null);
  const live = customer.quotes.filter((row) => row.state !== 'replaced');
  const earlier = customer.quotes.filter((row) => row.state === 'replaced');
  if (!customer.quotes.length) return <p className="dk-quiet">No quote has reached them yet.</p>;
  return (
    <>
      {previewing && <QuotePreview jobId={previewing} onClose={() => setPreviewing(null)} />}
      <ul className="dm-list">
        {live.map((row) => (
          <QuoteItem
            key={row.versionId}
            row={row}
            preview={previewing === row.jobId}
            onPreview={setPreviewing}
          />
        ))}
      </ul>
      {earlier.length > 0 && (
        <details className="dk-fold">
          <summary>{`Earlier (${earlier.length})`}</summary>
          <ul className="dm-list">
            {earlier.map((row) => (
              <QuoteItem key={row.versionId} row={row} preview onPreview={setPreviewing} />
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function PdfButton({ path }: { path: string }) {
  const client = useApiClient();
  const [failed, setFailed] = useState(false);
  const open = async () => {
    setFailed(false);
    try {
      const url = URL.createObjectURL(await client.file(path));
      window.open(url, '_blank', 'noopener');
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <button type="button" className="dk-link" onClick={() => void open()}>
        Open the PDF
      </button>
      {failed && <span className="dk-quiet"> The PDF could not be opened.</span>}
    </>
  );
}

function InvoiceItem({ invoice }: { invoice: DeskInvoiceRow }) {
  const title = invoice.openingBalance ? 'Opening balance' : `Invoice ${invoice.number}`;
  return (
    <li className="dm-item">
      <p className="dm-head">
        <b>{`${title} · ${invoice.title}`}</b>
        <strong>{poundsLabel(invoice.totalPence)}</strong>
      </p>
      <p className="dm-tags">
        <span
          className={`dk-tag dk-${invoice.status === 'paid' ? 'good' : invoice.status === 'void' ? 'bad' : 'wait'}`}
        >
          {STATUS_WORDS[invoice.status]}
        </span>
        {invoice.openingBalance && <span className="dk-tag dk-wait">From the old app</span>}
        <span className="dk-tag dk-wait">
          {invoice.paymentOption === 'pay_in_full' ? 'Paid in full' : 'Deposit, then balance'}
        </span>
      </p>
      <dl className="dm-facts">
        <div>
          <dt>VAT</dt>
          <dd>{poundsLabel(invoice.vatPence)}</dd>
        </div>
        {invoice.discountPence > 0 && (
          <div>
            <dt>Discount</dt>
            <dd>{poundsLabel(invoice.discountPence)}</dd>
          </div>
        )}
        <div>
          <dt>Paid</dt>
          <dd>{poundsLabel(invoice.paidPence)}</dd>
        </div>
        {invoice.refundedPence > 0 && (
          <div>
            <dt>Refunded</dt>
            <dd>{poundsLabel(invoice.refundedPence)}</dd>
          </div>
        )}
        <div>
          <dt>Left</dt>
          <dd>{poundsLabel(invoice.leftPence)}</dd>
        </div>
        {invoice.balanceAskedAt && (
          <div>
            <dt>Balance asked for</dt>
            <dd>
              {dayTimeLabel(invoice.balanceAskedAt)}
              {invoice.balanceDueOn ? `, due ${dayWords(new Date(`${invoice.balanceDueOn}T12:00:00Z`))}` : ''}
            </dd>
          </div>
        )}
      </dl>
      {invoice.balanceUndeliveredAt && (
        <p className="dm-warn">{`The balance message did not arrive (${dayTimeLabel(invoice.balanceUndeliveredAt)}).`}</p>
      )}
      {invoice.payments.length > 0 && (
        <ul className="dm-pays" aria-label="Payments">
          {invoice.payments.map((payment) => (
            <li key={`${payment.kind}-${payment.receivedAt}`}>
              <span>{`${KIND_WORDS[payment.kind]} · ${dayTimeLabel(payment.receivedAt)} · ${payment.provider}`}</span>
              <span>{poundsLabel(payment.amountPence)}</span>
            </li>
          ))}
        </ul>
      )}
      {invoice.pdfPath && <PdfButton path={invoice.pdfPath} />}
    </li>
  );
}

export function InvoicesTab({ customer }: { customer: DeskCustomerView }) {
  if (!customer.invoices.length) return <p className="dk-quiet">No invoice has been made out to them.</p>;
  return (
    <ul className="dm-list">
      {customer.invoices.map((invoice) => (
        <InvoiceItem key={invoice.invoiceId} invoice={invoice} />
      ))}
    </ul>
  );
}

/** The job's own line in the Jobs tab: where it is, when, who and what they paid. */
export function jobDetail(job: DeskCustomerView['jobs'][number]): string {
  return [
    job.address,
    job.bookedDay ? `booked ${dayWords(new Date(`${job.bookedDay}T12:00:00Z`))}` : null,
    job.handyman,
    job.acceptedPence != null ? `accepted ${poundsLabel(job.acceptedPence)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The job card's record of its quote: the version they paid for, with what was paid and what is
 * left, and the versions before it folded. Before any payment the versions are all folded.
 */
export function JobQuotes({ versions }: { versions: readonly DeskQuoteRow[] }) {
  const accepted = versions.find((row) => row.state === 'paid');
  const others = versions.filter((row) => row !== accepted);
  if (!accepted && !others.length) return null;
  return (
    <>
      {accepted && (
        <section className="dp-panel" aria-label="Accepted quote">
          <h3>Accepted quote</h3>
          <p className="dm-head">
            <b>{`Version ${accepted.versionNo}`}</b>
            <strong>{poundsLabel(accepted.totalPence)}</strong>
          </p>
          <p className="dm-tags">
            <StateTag row={accepted} />
          </p>
          <dl className="dm-facts">
            {accepted.paid && (
              <div>
                <dt>Paid</dt>
                <dd>{`${poundsLabel(accepted.paid.amountPence)}, ${dayTimeLabel(accepted.paid.at)}`}</dd>
              </div>
            )}
            <div>
              <dt>Deposit</dt>
              <dd>{poundsLabel(accepted.depositPence)}</dd>
            </div>
            {accepted.invoice && (
              <>
                <div>
                  <dt>Left</dt>
                  <dd>{poundsLabel(accepted.invoice.leftPence)}</dd>
                </div>
                <div>
                  <dt>Invoice</dt>
                  <dd>{`No. ${accepted.invoice.number}`}</dd>
                </div>
              </>
            )}
          </dl>
        </section>
      )}
      {others.length > 0 && (
        <details className="dk-fold">
          <summary>
            {accepted ? `Earlier versions (${others.length})` : `Quote versions (${others.length})`}
          </summary>
          <ul className="dm-pays" aria-label="Quote versions">
            {others.map((row) => (
              <li key={row.versionId}>
                <span>
                  {`Version ${row.versionNo} · ${STATE_WORDS[row.state].words}`}
                  {row.fromOldApp && row.state !== 'from_old_app' ? ' · From the old app' : ''}
                  {row.sentAt ? ` · sent ${dayTimeLabel(row.sentAt)}` : ''}
                </span>
                <span>{poundsLabel(row.totalPence)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
