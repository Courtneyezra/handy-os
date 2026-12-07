/**
 * Every open job in the business, with the quote card, thread takeover and customer erasure.
 */
import { Link } from 'wouter';
import { Chip } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { quotePath } from '../lib/deskQuote';
import { plural, STAGE_LABELS, timeLabel } from '../lib/format';
import { CardLink, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { CustomerPhone } from './CustomerPhone';
import { DeskTabs } from './DeskTabs';
import { EraseCustomer } from './EraseCustomer';
import { jobHref } from './HandymanWork';
import { JobFacts } from './JobFacts';
import { ThreadControl } from './ThreadControl';

export function DeskJobs({
  canBuildQuote = false,
  canTakeThread = false,
  canErase = false,
}: {
  canBuildQuote?: boolean;
  /** Ben may take any customer's thread from the list, and give it back (PRD 11, non-negotiable 7). */
  canTakeThread?: boolean;
  canErase?: boolean;
}) {
  const list = useRoute('deskJobs');
  const now = useNow();

  if (list.isPending) return <Loading label="Loading the jobs" />;
  if (list.isError) return <Failed what="the jobs" onRetry={() => void list.refetch()} />;
  const { jobs } = list.data;

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="All jobs" about={`${plural(jobs.length, 'job')}, newest first.`} />
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) => (
            <li key={job.jobId}>
              <CardLink href={jobHref(job.jobId)}>
                <div className="hs-row">
                  <Chip>{STAGE_LABELS[job.stage]}</Chip>
                  {/* An urgent job is answered and scoped as any other; Ben sees it here, with no card (ruling 284). */}
                  {job.customerTimeframe?.urgency === 'urgent' && <Chip tone="a">Priority</Chip>}
                  {job.keepAnEye && <Chip tone="s">Keep an eye: {job.keepAnEye.join(', ')}</Chip>}
                  {job.leadName ? (
                    <span className="hs-tiny hs-mut">{job.leadName}</span>
                  ) : (
                    <Chip tone="a">Nobody yet</Chip>
                  )}
                  <span className="hs-tiny hs-mut" style={{ marginLeft: 'auto' }}>
                    {timeLabel(job.createdAt, now)}
                  </span>
                </div>
                <div>
                  <h2 className="hs-big">{job.title}</h2>
                  <p className="hs-tiny hs-mut">For {job.customerName}</p>
                </div>
                <JobFacts job={job} />
              </CardLink>
              {job.customerPhone && (
                <div style={{ paddingBlock: 'var(--space-tight)' }}>
                  <CustomerPhone phone={job.customerPhone} />
                </div>
              )}
              {canTakeThread && <ThreadControl jobId={job.jobId} compact />}
              {canBuildQuote && ['enquiry', 'scoping', 'quoted'].includes(job.stage) && (
                <Link className="hs-tap" href={quotePath(job.jobId)}>
                  {job.stage === 'quoted' ? 'Change quote' : 'Build a quote'}
                </Link>
              )}
              {canErase && <EraseCustomer partyId={job.customerPartyId} name={job.customerName} />}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No jobs" />
      )}
    </div>
  );
}
