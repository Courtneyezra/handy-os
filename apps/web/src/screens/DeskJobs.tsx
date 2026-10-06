/** Every open job in the business, to look through. Read-only: nothing here changes a job. */
import { useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural, STAGE_LABELS, timeLabel } from '../lib/format';
import { Badge } from '../ui/badge';
import { CardLink } from '../ui/card';
import { Empty, Failed, Loading } from '../ui/states';
import { PageTitle } from '../ui/text';
import { jobHref } from './HandymanWork';
import { JobFacts } from './JobFacts';

export function DeskJobs() {
  const list = useRoute('deskJobs');
  const now = useNow();

  if (list.isPending) return <Loading label="Loading the jobs" />;
  if (list.isError) return <Failed what="the jobs" onRetry={() => void list.refetch()} />;
  const { jobs } = list.data;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title="All jobs"
        about={`${plural(jobs.length, 'open job')}, newest first. To look, not to change.`}
      />
      {jobs.length ? (
        <ul className="grid gap-3 md:grid-cols-2">
          {jobs.map((job) => (
            <li key={job.jobId}>
              <CardLink href={jobHref(job.jobId)} className="h-full">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>{STAGE_LABELS[job.stage]}</Badge>
                  {job.leadName ? (
                    <span className="text-xs text-slate-400">{job.leadName}</span>
                  ) : (
                    <Badge tone="outline">Nobody yet</Badge>
                  )}
                  <span className="ml-auto text-xs text-slate-500">{timeLabel(job.createdAt, now)}</span>
                </div>
                <div>
                  <h2 className="text-base leading-snug font-bold text-white">{job.title}</h2>
                  <p className="text-sm text-slate-400">For {job.customerName}</p>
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
