/**
 * Ben's unfinished payments remain here until a verified bank transfer is recorded. No bank is
 * connected in this release (packages/money/README.md), so the weekly run sends no money and the
 * words here promise none: Ben pays by hand and records it on the job.
 */
import type { DeskVisitMoneyView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Chip } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { CardLink, Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { dayOf } from './landlordWords';
import { jobHref } from './HandymanWork';
import { BLOCKER_WORDS } from './JobMoney';

const RUN_WORDS: Record<string, string> = {
  running: 'Running',
  reconciled: 'Reconciled to the ledger',
  unreconciled: 'Not reconciled: see Needs you',
};

/** What is approved and waiting to be paid by hand, and whether each past run reconciled. */
export function PayoutRuns() {
  const runs = useRoute('deskPayoutRuns', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (runs.isPending) return <Loading label="Loading weekly runs" />;
  if (runs.isError) return <Failed what="weekly runs" onRetry={() => void runs.refetch()} />;
  const view = runs.data;
  return (
    <section className="hs-stack" aria-label="Weekly runs">
      <h2 className="hs-big">Weekly runs</h2>
      <p>
        {view.waiting} {view.waiting === 1 ? 'payout' : 'payouts'} approved and waiting to be paid by hand
      </p>
      <Muted>No bank is connected, so the weekly run sends no money.</Muted>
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
      ) : null}
    </section>
  );
}

function OwedCard({
  href,
  title,
  about,
  money,
  children,
}: {
  href: string;
  title: string;
  about: string;
  money: DeskVisitMoneyView;
  children: ReactNode;
}) {
  return (
    <CardLink href={href}>
      <h2 className="hs-big">{title}</h2>
      <p>{about}</p>
      <Chip tone={money.blockers.length ? 'a' : undefined}>
        {money.blockers.length
          ? 'Waiting'
          : money.payoutId
            ? 'Approved: pay by bank transfer, then record it'
            : 'Ready for payout approval'}
      </Chip>
      {children}
      {!money.payoutId && (
        <Muted>Approved pay before tax; the exact transfer amount is fixed at payout approval.</Muted>
      )}
      {money.blockers.map((word) => (
        <Muted key={word}>{BLOCKER_WORDS[word] ?? word}</Muted>
      ))}
    </CardLink>
  );
}

export function DeskPayouts() {
  const list = useRoute('deskPayouts', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (list.isPending) return <Loading label="Loading owed money" />;
  if (list.isError) return <Failed what="owed money" onRetry={() => void list.refetch()} />;
  const { jobs, visits } = list.data;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Owed money" about="Finished work waiting to be paid, oldest first." />
      <Muted>
        Payments are made by hand. Open a job or home visit to approve its payout, pay the handyman from the
        business bank account, then choose Record bank transfer there to mark it as paid. Recording a transfer
        sends no money.
      </Muted>
      <PayoutRuns />
      <Link className="hs-tap" href="/desk/cis-return">
        Monthly CIS return
      </Link>
      {jobs.length > 0 && (
        <ul className="hs-stack">
          {jobs.map(({ jobId, title, handymanName, money }) => (
            <li key={jobId}>
              <OwedCard
                href={jobHref(jobId)}
                title={title}
                about={handymanName ?? 'No lead handyman'}
                money={money}
              >
                <p>
                  Owed {formatPence(money.owedPence)} · Materials {formatPence(money.materialsPence)}
                </p>
              </OwedCard>
            </li>
          ))}
        </ul>
      )}
      {visits.length > 0 && (
        <section className="hs-stack" aria-label="Home visits">
          <h2 className="hs-big">Home visits</h2>
          <ul className="hs-stack">
            {visits.map(({ visitId, address, visitedOn, handymanName, money }) => (
              <li key={visitId}>
                <OwedCard
                  href={`/desk/visits/${visitId}`}
                  title={address}
                  about={`${handymanName} · visited ${dayOf(visitedOn)}`}
                  money={money}
                >
                  <p>Owed {formatPence(money.owedPence)}</p>
                </OwedCard>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!jobs.length && !visits.length && <Empty title="No handyman payments outstanding" />}
    </div>
  );
}
