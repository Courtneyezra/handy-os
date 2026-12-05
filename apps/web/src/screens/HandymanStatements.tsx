/**
 * His paperwork: his pay week by week (PRD requirement 19), the monthly payment and deduction
 * statements issued to him, and a statement for each job and home visit.
 */
import type { WeeklyStatement } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Card, Chip } from '@handy-os/ui';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { CardsSkeleton } from '../ui/skeleton';
import { Empty, Failed } from '../ui/states';

const PAY_WORDS: Record<string, string> = {
  due: 'Approved, Handy will pay you by bank transfer',
  sending: 'With the bank',
  paid: 'Paid',
  failed: 'The bank refused it; Handy is on it',
  reversed: 'Reversed by Handy; not owed',
};

function weekWords(week: WeeklyStatement): string {
  if (week.upcoming) return 'Approved, to be paid by bank transfer';
  if (week.lines.some((line) => line.status === 'failed'))
    return 'The bank refused a payment; Handy is on it';
  if (week.lines.some((line) => line.status === 'sending')) return 'With the bank';
  if (week.owedPence) return 'Payment still owed';
  if (!week.lines.some((line) => line.status === 'paid')) return 'Reversed by Handy; not owed';
  return week.run ? 'Paid by the weekly run' : 'Paid by bank transfer';
}

/**
 * His pay by week: what he was paid, line by line, and what is approved and still to be paid. No
 * bank is connected in this release, so nothing here names a run day: Handy pays him by bank transfer.
 */
function WeeklyPay() {
  const view = useRoute('handymanWeeklyStatements', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (view.isPending) return <CardsSkeleton label="Loading your weekly pay" />;
  if (view.isError) return <Failed what="your weekly pay" onRetry={() => void view.refetch()} />;
  const { weeks } = view.data;
  return (
    <Section
      title="Weekly pay"
      about="Handy pays you by bank transfer once a job or home visit is signed off."
    >
      {weeks.length ? (
        <ul className="hs-stack" aria-label="Weeks">
          {weeks.map((week) => (
            <li key={week.run?.runId ?? `${week.weekEndingOn}:${week.upcoming}`}>
              <Card>
                <div className="hs-stack">
                  <h2 className="hs-big">Week ending {week.weekEndingOn}</h2>
                  <Chip tone={week.upcoming || week.owedPence ? 'a' : undefined}>{weekWords(week)}</Chip>
                  <p>
                    Paid to you {formatPence(week.paidPence)}
                    {week.owedPence ? ` · Still owed ${formatPence(week.owedPence)}` : ''}
                  </p>
                  <ul className="hs-stack" aria-label={`Payouts in the week ending ${week.weekEndingOn}`}>
                    {week.lines.map((line) => (
                      <li key={line.payoutId} className="hs-stack">
                        <p>
                          <b>Statement {line.statementNumber}</b>
                          {line.homeVisitId ? ' · Home visit' : ''} · {PAY_WORDS[line.status] ?? line.status}
                        </p>
                        <Muted>
                          Labour {formatPence(line.labourPence)} · Materials{' '}
                          {formatPence(line.materialsPence)}
                          {line.cisDeductionPence
                            ? ` · Tax withheld ${formatPence(line.cisDeductionPence)}`
                            : ''}
                          {line.vatPence ? ` · VAT ${formatPence(line.vatPence)}` : ''} · To you{' '}
                          {formatPence(line.netPence)}
                        </Muted>
                        <Muted>
                          Signed off {line.signedOffOn}
                          {line.paidOn ? `, paid ${line.paidOn}` : ''}
                        </Muted>
                      </li>
                    ))}
                  </ul>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No weekly pay yet">
          Once a job or home visit of yours is signed off, its pay is approved and Handy pays you by bank
          transfer.
        </Empty>
      )}
    </Section>
  );
}

export function HandymanStatements() {
  const view = useRoute('handymanStatements', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (view.isPending) return <CardsSkeleton label="Loading your statements" />;
  if (view.isError) return <Failed what="your statements" onRetry={() => void view.refetch()} />;
  const { monthly, jobs } = view.data;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        title="Statements"
        about="Your pay week by week, your payment and deduction statement for each tax month, and a statement for every job and home visit you were paid for."
      />
      <WeeklyPay />
      <Section title="Monthly deduction statements">
        {monthly.length ? (
          <ul className="hs-stack">
            {monthly.map((statement) => (
              <li key={statement.statementId}>
                <Card>
                  <div className="hs-stack">
                    <h2 className="hs-big">
                      Tax month {statement.taxMonthStartsOn} to {statement.taxMonthEndsOn}
                    </h2>
                    <Chip tone={statement.current ? undefined : 'a'}>
                      Version {statement.version} · {statement.current ? 'Current' : 'Superseded'}
                    </Chip>
                    <p>
                      Gross {formatPence(statement.grossPence)} · Materials{' '}
                      {formatPence(statement.materialsPence)} · Deducted{' '}
                      {formatPence(statement.deductedPence)} · Paid to you{' '}
                      {formatPence(statement.payablePence)}
                    </p>
                    <Muted>
                      Issued {statement.issuedAt.slice(0, 10)}, due by {statement.dueOn}. {statement.payments}{' '}
                      {statement.payments === 1 ? 'payment' : 'payments'} under the scheme.
                    </Muted>
                    <details>
                      <summary>Read the statement</summary>
                      <pre className="hs-tiny">{statement.text}</pre>
                    </details>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="No monthly statement yet">
            One is issued after each tax month in which you were paid for work under the Construction Industry
            Scheme, by the 19th.
          </Empty>
        )}
      </Section>
      <Section title="Job and visit statements">
        {jobs.length ? (
          <ul className="hs-stack">
            {jobs.map((job) => (
              <li key={job.payoutId}>
                <Card>
                  <div className="hs-stack">
                    <h2 className="hs-big">
                      {job.document === 'self_billed_invoice' ? 'Self-billed invoice' : 'Statement'}{' '}
                      {job.statementNumber}
                      {job.homeVisitId ? ' · Home visit' : ''}
                    </h2>
                    <Chip tone={job.status === 'paid' ? undefined : 'a'}>
                      {PAY_WORDS[job.status] ?? job.status}
                    </Chip>
                    <p>
                      Labour {formatPence(job.labourPence)} · Materials {formatPence(job.materialsPence)}
                      {job.cisDeductionPence ? ` · Tax withheld ${formatPence(job.cisDeductionPence)}` : ''}
                      {job.vatPence ? ` · VAT ${formatPence(job.vatPence)}` : ''} · To you{' '}
                      {formatPence(job.netPence)}
                    </p>
                    <Muted>
                      Signed off {job.signedOffOn}
                      {job.paidOn ? `, paid ${job.paidOn}` : ''}
                    </Muted>
                    <details>
                      <summary>Read the statement</summary>
                      <pre className="hs-tiny">{job.text}</pre>
                    </details>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="No job or visit statements yet" />
        )}
      </Section>
    </div>
  );
}
