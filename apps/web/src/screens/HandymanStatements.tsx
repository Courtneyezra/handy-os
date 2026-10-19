/** His paperwork: the monthly payment and deduction statements issued to him, and a statement for each job. */
import { formatPence } from '@handy-os/domain';
import { Card, Chip } from '@handy-os/ui';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';

const PAY_WORDS: Record<string, string> = {
  due: 'Owed, goes with the next weekly run',
  sending: 'With the bank',
  paid: 'Paid',
  failed: 'The bank refused it; Handy is on it',
  reversed: 'Reversed by Handy; not owed',
};

export function HandymanStatements() {
  const view = useRoute('handymanStatements', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (view.isPending) return <Loading label="Loading your statements" />;
  if (view.isError) return <Failed what="your statements" onRetry={() => void view.refetch()} />;
  const { monthly, jobs } = view.data;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        title="Statements"
        about="Your payment and deduction statement for each tax month, and a statement for every job you were paid for."
      />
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
      <Section title="Job statements">
        {jobs.length ? (
          <ul className="hs-stack">
            {jobs.map((job) => (
              <li key={job.payoutId}>
                <Card>
                  <div className="hs-stack">
                    <h2 className="hs-big">
                      {job.document === 'self_billed_invoice' ? 'Self-billed invoice' : 'Statement'}{' '}
                      {job.statementNumber}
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
          <Empty title="No job statements yet" />
        )}
      </Section>
    </div>
  );
}
