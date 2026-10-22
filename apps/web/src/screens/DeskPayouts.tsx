/** Ben's unfinished payments remain here until the weekly run pays them or a verified bank transfer is recorded. */
import { formatPence } from '@handy-os/domain';
import { Chip } from '@handy-os/ui';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { CardLink, Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { jobHref } from './HandymanWork';
import { BLOCKER_WORDS } from './JobMoney';

const RUN_WORDS: Record<string, string> = {
  running: 'Running',
  reconciled: 'Reconciled to the ledger',
  unreconciled: 'Not reconciled: see Needs you',
};

/** The weekly runs: when the next goes, what waits for it, and whether each past run reconciled. */
export function PayoutRuns() {
  const runs = useRoute('deskPayoutRuns', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (runs.isPending) return <Loading label="Loading weekly runs" />;
  if (runs.isError) return <Failed what="weekly runs" onRetry={() => void runs.refetch()} />;
  const view = runs.data;
  return (
    <section className="hs-stack" aria-label="Weekly runs">
      <h2 className="hs-big">Weekly runs</h2>
      <p>
        Next run {view.nextRunOn} · {view.waiting} {view.waiting === 1 ? 'payout' : 'payouts'} approved and
        waiting
      </p>
      {view.runs.length ? (
        <ul className="hs-stack">
          {view.runs.map((run) => (
            <li key={run.runId} className="hs-stack">
              <p>
                Run of {run.weekEndingOn} through {run.provider}:{' '}
                <Chip tone={run.status === 'reconciled' ? undefined : 'a'}>
                  {RUN_WORDS[run.status] ?? run.status}
                </Chip>
              </p>
              <Muted>
                {run.payoutsSent} sent for {formatPence(run.sentPence)}, ledger {formatPence(run.postedPence)}
                {run.payoutsFailed ? `, ${run.payoutsFailed} refused` : ''}
              </Muted>
            </li>
          ))}
        </ul>
      ) : (
        <Muted>No run has gone yet.</Muted>
      )}
    </section>
  );
}

export function DeskPayouts() {
  const list = useRoute('deskPayouts', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (list.isPending) return <Loading label="Loading owed money" />;
  if (list.isError) return <Failed what="owed money" onRetry={() => void list.refetch()} />;
  const { jobs } = list.data;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Owed money"
        about="Finished work waiting for the weekly run or a manual bank transfer, oldest first."
      />
      <Muted>
        Open a job to approve its payout. Approved payouts go with the weekly run; recording a transfer by
        hand sends no money.
      </Muted>
      <PayoutRuns />
      <Link className="hs-tap" href="/desk/cis-return">
        Monthly CIS return
      </Link>
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map(({ jobId, title, handymanName, money }) => (
            <li key={jobId}>
              <CardLink href={jobHref(jobId)}>
                <h2 className="hs-big">{title}</h2>
                <p>{handymanName ?? 'No lead handyman'}</p>
                <Chip tone={money.blockers.length ? 'a' : undefined}>
                  {money.blockers.length
                    ? 'Waiting'
                    : money.payoutId
                      ? 'Approved: goes with the weekly run'
                      : 'Ready for payout approval'}
                </Chip>
                <p>
                  Owed {formatPence(money.owedPence)} · Materials {formatPence(money.materialsPence)}
                </p>
                {!money.payoutId && (
                  <Muted>
                    Approved pay before tax; the exact transfer amount is fixed at payout approval.
                  </Muted>
                )}
                {money.blockers.map((word) => (
                  <Muted key={word}>{BLOCKER_WORDS[word] ?? word}</Muted>
                ))}
              </CardLink>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No handyman payments outstanding" />
      )}
    </div>
  );
}
