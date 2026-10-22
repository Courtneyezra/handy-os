/**
 * The monthly return (CIS300) for a tax month: each subcontractor's line, the totals, and the same
 * figures as a file to download. It is an export for whoever files the return; nothing here is
 * filed with HMRC.
 */
import { formatPence } from '@handy-os/domain';
import { useState } from 'react';
import { useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

/** A tax month runs from the 6th to the 5th: `2026-09` names the one from 6 September to 5 October. */
export const taxMonthStart = (month: string) => `${month}-06`;

/** The last tax month to have ended on this day: the one whose return is due next. */
export function lastEndedTaxMonth(now: Date): string {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' })
    .format(now)
    .split('-')
    .map(Number) as [number, number, number];
  // From the 6th the current tax month began this calendar month, so the last one began a month back.
  const back = day >= 6 ? 1 : 2;
  const start = new Date(Date.UTC(year, month - 1 - back, 1));
  return `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}`;
}

function CisReturnFigures({ month }: { month: string }) {
  const view = useRoute('deskCisReturn', { date: taxMonthStart(month) });
  if (view.isPending) return <Loading label="Loading the return" />;
  if (view.isError) return <Failed what="the return" onRetry={() => void view.refetch()} />;
  const figures = view.data;
  const file = `cis-return-${figures.taxMonthStartsOn}-to-${figures.taxMonthEndsOn}.csv`;
  return (
    <section className="hs-stack" aria-label="The return">
      <h2 className="hs-big">
        Tax month {figures.taxMonthStartsOn} to {figures.taxMonthEndsOn}
      </h2>
      <p>Due to HMRC by {figures.dueOn}.</p>
      {figures.employerReference ? (
        <Muted>Employer reference {figures.employerReference}</Muted>
      ) : (
        <p role="alert">
          No employer reference is set for the business. The return cannot be filed without one.
        </p>
      )}
      {figures.rows.length ? (
        <div style={{ overflowX: 'auto' }}>
          <table className="hs-tiny" aria-label="Subcontractors on the return">
            <thead>
              <tr>
                <th scope="col">Subcontractor</th>
                <th scope="col">UTR</th>
                <th scope="col">Verification number</th>
                <th scope="col">Gross</th>
                <th scope="col">Materials</th>
                <th scope="col">Deducted</th>
              </tr>
            </thead>
            <tbody>
              {figures.rows.map((row) => (
                <tr key={row.partyId}>
                  <th scope="row">{row.legalName}</th>
                  <td>{row.utr ?? 'Not on file'}</td>
                  <td>{row.verificationReference ?? 'Not verified'}</td>
                  <td>{formatPence(row.grossPence)}</td>
                  <td>{formatPence(row.materialsPence)}</td>
                  <td>{formatPence(row.deductedPence)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={3}>
                  Totals
                </th>
                <td>{formatPence(figures.totals.grossPence)}</td>
                <td>{formatPence(figures.totals.materialsPence)}</td>
                <td>{formatPence(figures.totals.deductedPence)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <Empty title="No payments under the scheme this tax month">
          A nil return may still be due if the business is registered as a contractor.
        </Empty>
      )}
      <a
        className="hs-btn hs-btn-dark"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(figures.csv)}`}
        download={file}
      >
        Download the return (CSV)
      </a>
    </section>
  );
}

export function DeskCisReturn() {
  const now = useNow();
  const latest = lastEndedTaxMonth(now);
  const [month, setMonth] = useState(latest);
  const valid = /^\d{4}-\d{2}$/.test(month);
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Monthly CIS return"
        about="The figures the monthly return asks for, from the payments made under the scheme. Nothing here is filed with HMRC."
      />
      <label className="hs-stack">
        Tax month starting the 6th of
        <input
          className="hs-field"
          type="month"
          max={latest}
          value={month}
          onChange={(event) => setMonth(event.target.value)}
        />
      </label>
      {valid ? <CisReturnFigures month={month} /> : <Muted>Pick a month.</Muted>}
    </div>
  );
}
