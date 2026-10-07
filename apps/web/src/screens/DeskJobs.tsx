/** Every open job in the business, to look through. Read-only: nothing here changes a job. */
import { Chip } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural, STAGE_LABELS, timeLabel } from '../lib/format';
import { CardLink, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { jobHref } from './HandymanWork';
import { JobFacts } from './JobFacts';

export function DeskJobs() {
  const list = useRoute('deskJobs');
  const now = useNow();

  if (list.isPending) return <Loading label="Loading the jobs" />;
  if (list.isError) return <Failed what="the jobs" onRetry={() => void list.refetch()} />;
  const { jobs } = list.data;

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="All jobs"
        about={`${plural(jobs.length, 'open job')}, newest first. To look, not to change.`}
      />
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) => (
            <li key={job.jobId}>
              <CardLink href={jobHref(job.jobId)}>
                <div className="hs-row">
                  <Chip>{STAGE_LABELS[job.stage]}</Chip>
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
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No open jobs" />
      )}
    </div>
  );
}
