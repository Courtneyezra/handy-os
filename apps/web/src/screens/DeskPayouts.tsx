/** Ben's unfinished payments remain here until a verified bank transfer is recorded. */
import { formatPence } from '@handy-os/domain';
import { Chip } from '@handy-os/ui';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { CardLink, Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { jobHref } from './HandymanWork';
import { BLOCKER_WORDS } from './JobMoney';

export function DeskPayouts() {
  const list = useRoute('deskPayouts', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (list.isPending) return <Loading label="Loading owed money" />;
  if (list.isError) return <Failed what="owed money" onRetry={() => void list.refetch()} />;
  const { jobs } = list.data;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Owed money" about="Finished work awaiting a manual bank transfer, oldest first." />
      <Muted>Open a job to approve its payout or record the exact transfer. Recording sends no money.</Muted>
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
                      ? 'Ready to record transfer'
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
