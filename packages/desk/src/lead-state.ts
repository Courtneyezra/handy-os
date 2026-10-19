/**
 * The lead agent's reading of a file's stage (PRD.md section 8). The desk walks a file through its
 * stages; the lead agent works under one state config entry per lead state, so each stage reads as
 * exactly one state. Pure: the stage is the record, the lead state only a view of it.
 */
import type { LeadState } from '@handy-os/contracts';
import type { Stage } from './case-file';

/**
 * The lead state a file at this stage is in. First contact and scoping are both the agent scoping in
 * chat; a quote out and a quote accepted are both `quoted`, because nothing is booked until the
 * customer has paid; a done file is `post_job`. `jobDone` is accepted for a caller that knows the job
 * finished while the file still reads booked, so the agent works the after-job state.
 */
export function leadStateOf(stage: Stage, opts: { jobDone?: boolean } = {}): LeadState {
  switch (stage) {
    case 'first_contact':
    case 'scoping':
      return 'chat_scoping';
    case 'ready':
      return 'ready';
    case 'quoted':
    case 'accepted':
      return 'quoted';
    case 'booked':
      return opts.jobDone ? 'post_job' : 'booked';
    case 'done':
      return 'post_job';
    case 'not_serviceable':
      return 'not_serviceable';
  }
}
