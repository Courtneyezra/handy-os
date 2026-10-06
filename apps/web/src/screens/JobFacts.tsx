import type { JobCard } from '@handy-os/contracts';
import { Camera, Clock, MapPin, Package } from 'lucide-react';
import { minutesLabel, plural } from '../lib/format';
import { Fact, Facts } from '../ui/fact';

/** What every job card says about the job: where, how long, and what there is to look at and bring. */
export function JobFacts({ job }: { job: JobCard }) {
  return (
    <Facts>
      {job.area && <Fact icon={MapPin}>{job.area}</Fact>}
      {job.estimatedMinutes !== null && <Fact icon={Clock}>{minutesLabel(job.estimatedMinutes)}</Fact>}
      {job.photoCount > 0 && <Fact icon={Camera}>{plural(job.photoCount, 'photo')}</Fact>}
      {job.materialCount > 0 && <Fact icon={Package}>{plural(job.materialCount, 'material')}</Fact>}
    </Facts>
  );
}
