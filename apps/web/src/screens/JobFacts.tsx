import type { JobCard } from '@handy-os/contracts';
import { minutesLabel, plural } from '../lib/format';

/** What every job card says about the job: where, how long, and what there is to look at and bring. */
export function JobFacts({ job }: { job: JobCard }) {
  return (
    <div className="hs-row">
      {job.customerTimeframe && <span>{job.customerTimeframe.label}</span>}
      {job.area && <span>{job.area}</span>}
      {job.estimatedMinutes !== null && <span>{minutesLabel(job.estimatedMinutes)}</span>}
      {job.photoCount > 0 && <span>{plural(job.photoCount, 'photo')}</span>}
      {job.materialCount > 0 && <span>{plural(job.materialCount, 'material')}</span>}
    </div>
  );
}
