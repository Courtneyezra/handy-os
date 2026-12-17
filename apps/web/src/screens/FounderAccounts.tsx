/**
 * The founder's figures for the accountant, on the settings page: a quarter's VAT return and a
 * bookkeeping export for a period, each as a file. Code works them from the ledger; nothing is
 * filed with HMRC, and an adviser checks the figures before anything is.
 */
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Failed, Loading } from '../ui/states';

const csvLink = (csv: string) => `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;

/** The UK calendar date at an instant, as the ledger dates a payment: 23:30 UTC on 31 March is 1 April. */
export const londonDate = (now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(now);

/**
 * The first day of the last calendar quarter (January, April, July or October) to have ended, a
 * suggestion only: a business's own VAT quarters follow its stagger and are picked by hand.
 */
export function lastEndedQuarterStart(now: Date): string {
  const [year, month] = londonDate(now).split('-').map(Number) as [number, number, number];
  const thisQuarter = Math.floor((month - 1) / 3) * 3;
  const start = new Date(Date.UTC(year, thisQuarter - 3, 1));
  return start.toISOString().slice(0, 10);
}

function VatReturnFigures({ quarterStart }: { quarterStart: string }) {
  const view = useRoute('founderVatReturn', { quarterStart });
  if (view.isPending) return <Loading label="Loading the VAT return" />;
  if (view.isError) return <Failed what="the VAT return" onRetry={() => void view.refetch()} />;
  const { boxes, scheme, flatRateBps, periodStart, periodEnd, settlement } = view.data;
  const settles = {
    payable: 'to pay to HMRC',
    reclaimable: 'to reclaim from HMRC',
    nil: 'nothing to pay or reclaim',
  }[settlement];
  const rows: [string, number | null][] = [
    ['Box 1 VAT due on sales', boxes.vatDueOnSalesPence],
    ['Box 3 Total VAT due', boxes.totalVatDuePence],
    ['Box 4 VAT reclaimed on purchases', boxes.vatReclaimedPence],
    [`Box 5 Net VAT ${settles}`, boxes.netVatPence],
    ['Box 6 Total value of sales', boxes.salesPence],
    ['Box 7 Total value of purchases', boxes.purchasesPence],
  ];
  return (
    <div className="hs-stack">
      <p className="hs-tiny hs-mut">
        {periodStart} to {periodEnd}:{' '}
        {scheme === 'not_registered'
          ? view.data.schemeBasis === 'recorded'
            ? 'not registered for VAT, so nothing is owed.'
            : 'not registered for VAT on the entries that show a scheme.'
          : scheme === 'flat_rate'
            ? `Flat Rate Scheme${flatRateBps === null ? '' : ` (today's rate is ${flatRateBps / 100}%)`}.`
            : scheme === 'unknown'
              ? 'no record proves the scheme of its sales, so none is stated; the VAT posted is shown as recorded.'
              : scheme === 'mixed'
                ? 'the scheme changed inside this quarter; each payment is read under the scheme it was taken under.'
                : 'standard accounting.'}
        {view.data.schemeBasis === 'current_fallback'
          ? ' Some of this quarter, or all of it, has no recorded scheme (no payment, or a plan fee or refund no history reaches), so no scheme is claimed for them.'
          : ''}
      </p>
      <p className="hs-tiny hs-mut">
        Not supplied by the ledger: {view.data.unavailableBoxes.join(', ')}. The return is not complete
        without them.
      </p>
      {view.data.unprovenBoxes.map((u) => (
        <p key={u.box} className="hs-tiny hs-mut">
          {u.box} is unavailable: {u.reason}. It is left blank rather than guessed.
        </p>
      ))}
      <table className="hs-tiny" aria-label="VAT return boxes">
        <tbody>
          {rows.map(([label, pence]) => {
            return (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{pence === null ? 'Unavailable' : formatPence(pence)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p role="note">{view.data.adviserNote}</p>
      <a
        className="hs-btn hs-btn-dark"
        href={csvLink(view.data.csv)}
        download={`vat-return-${periodStart}-to-${periodEnd}.csv`}
      >
        Download the VAT return (CSV)
      </a>
    </div>
  );
}

function BookkeepingFigures({ from, to }: { from: string; to: string }) {
  const view = useRoute('founderBookkeepingExport', { from, to });
  if (view.isPending) return <Loading label="Loading the export" />;
  if (view.isError) return <Failed what="the export" onRetry={() => void view.refetch()} />;
  return (
    <div className="hs-stack">
      <p className="hs-tiny hs-mut">
        {view.data.rowCount} rows from {view.data.periodStart} to {view.data.periodEnd}.
      </p>
      <p role="note">{view.data.adviserNote}</p>
      <a
        className="hs-btn hs-btn-dark"
        href={csvLink(view.data.csv)}
        download={`bookkeeping-${view.data.periodStart}-to-${view.data.periodEnd}.csv`}
      >
        Download the bookkeeping export (CSV)
      </a>
    </div>
  );
}

export function FounderAccounts() {
  const me = useRoute('me');
  // Both routes need business.manage; an admin who may open Settings would only be refused.
  if (!me.data?.capabilities.includes('business.manage')) return null;
  return <FounderAccountsControls />;
}

function FounderAccountsControls() {
  const now = useNow();
  const quarter = lastEndedQuarterStart(now);
  const [quarterStart, setQuarterStart] = useState(quarter);
  const [from, setFrom] = useState(quarter);
  const [to, setTo] = useState(londonDate(now));
  const [shown, setShown] = useState<'vat' | 'book' | null>(null);
  const quarterOk = /^\d{4}-\d{2}-01$/.test(quarterStart);
  const periodOk = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  return (
    <section aria-label="For the accountant" className="fp-group">
      <h2>For the accountant</h2>
      <p className="hs-tiny hs-mut">
        Worked from the ledger, never by a model. Nothing here is filed with HMRC: an adviser checks the
        figures before filing.
      </p>
      <div className="hs-stack">
        <label className="hs-stack">
          VAT quarter starting
          <input
            className="hs-field"
            type="date"
            value={quarterStart}
            onChange={(event) => {
              setQuarterStart(event.target.value);
              setShown(null);
            }}
          />
        </label>
        <p className="hs-tiny hs-mut">
          Suggested: the last calendar quarter. Pick the start of your own VAT quarter if it differs.
        </p>
        <Button disabled={!quarterOk} onClick={() => setShown('vat')}>
          Show the VAT return
        </Button>
        {shown === 'vat' && quarterOk ? <VatReturnFigures quarterStart={quarterStart} /> : null}
        {quarterOk ? null : <p role="alert">A quarter starts on the first of a month.</p>}
      </div>
      <div className="hs-stack">
        <label className="hs-stack">
          Bookkeeping export from
          <input
            className="hs-field"
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              setShown(null);
            }}
          />
        </label>
        <label className="hs-stack">
          to
          <input
            className="hs-field"
            type="date"
            value={to}
            onChange={(event) => {
              setTo(event.target.value);
              setShown(null);
            }}
          />
        </label>
        <Button disabled={!periodOk} onClick={() => setShown('book')}>
          Show the bookkeeping export
        </Button>
        {shown === 'book' && periodOk ? <BookkeepingFigures from={from} to={to} /> : null}
      </div>
    </section>
  );
}
