/**
 * HandyCam in the handyman app: the button in the bar's middle slot, its small menu, Amend job's
 * list of his booked jobs, and the full-screen camera. What he films goes through the job's own
 * found-work route (`jobExtraWork`), so the job's page then shows the steps Found Work already has.
 * None of it shows a customer price: the list's contract holds none.
 */
import type { HandycamJob } from '@handy-os/contracts';
import { Button, HandycamButton, HandycamMenu, HandycamMenuItem, HandycamSlot, Sheet } from '@handy-os/ui';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { refusalOf, usePost, useRoute, LIVE_REFRESH_MS } from '../api/hooks';
import { dayWords } from '../lib/format';
import { Describe } from '../screens/FoundWork';

const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day', evening: 'evening' } as const;

/** The camera, full screen and already recording. A sent find takes him to the job's page. */
function Camera({ job, onClose }: { job: HandycamJob; onClose: () => void }) {
  const [, go] = useLocation();
  const report = usePost('jobExtraWork', { jobId: job.jobId }, ['jobSheet', 'handymanHandycamFind']);
  return (
    <Sheet title="HandyCam" full onClose={onClose}>
      <p>{job.title}</p>
      <Describe
        jobId={job.jobId}
        autoRecord
        action="Get the price"
        busy={report.isPending}
        error={report.error}
        onSubmit={({ videoId, ...found }, done) => {
          if (!videoId) return;
          report.mutate(
            { videoId, ...found },
            {
              onSuccess: () => {
                done();
                onClose();
                go(`/jobs/${job.jobId}/handycam`);
              },
            },
          );
        }}
      />
    </Sheet>
  );
}

/** One job in the list, with what he can do with it now. */
function Row({ job, onFilm }: { job: HandycamJob; onFilm: (job: HandycamJob) => void }) {
  const progress = usePost('jobProgress', { jobId: job.jobId }, ['jobSheet', 'handymanHandycam']);
  const [refused, setRefused] = useState<string | null>(null);

  const arrive = async () => {
    setRefused(null);
    try {
      // The route takes arrival only after setting off, so a job he has not started takes both taps.
      if (job.step === null) await progress.mutateAsync({ step: 'on_my_way' });
      await progress.mutateAsync({ step: 'arrived' });
      onFilm(job);
    } catch (error) {
      setRefused(
        refusalOf(error) === 'not_ready'
          ? 'This job has no full address yet. Call Ben.'
          : 'That did not go through. Try again.',
      );
    }
  };

  return (
    <li className="hs-stack">
      <b>{job.title}</b>
      <span className="hs-tiny hs-mut">
        {job.customerName} · {job.today ? 'Today' : dayWords(new Date(`${job.day}T12:00:00Z`))},{' '}
        {SLOT_WORDS[job.slot]}
      </span>
      {job.today && job.step === 'complete' ? (
        <p role="status">You have signed this job off.</p>
      ) : job.today ? (
        <Button busy={progress.isPending} onClick={() => void arrive()}>
          {job.address ? `I’m at ${job.address}` : 'I’m here'}
        </Button>
      ) : (
        <p className="hs-tiny hs-mut">Amend on the day.</p>
      )}
      {refused && <p role="alert">{refused}</p>}
    </li>
  );
}

function AmendJob({ jobs, onClose }: { jobs: readonly HandycamJob[]; onClose: () => void }) {
  const [filming, setFilming] = useState<HandycamJob>();
  if (filming) return <Camera job={filming} onClose={onClose} />;
  return (
    <Sheet title="Amend job" full onClose={onClose}>
      {jobs.length === 0 ? (
        <p role="status">You have no booked jobs to amend.</p>
      ) : (
        <ul className="hs-stack" aria-label="Your jobs">
          {jobs.map((job) => (
            <Row key={job.jobId} job={job} onFilm={setFilming} />
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/**
 * The button and what it opens. While he is on site at a job, Amend job skips the list and opens
 * that job's camera. With the setting off it renders nothing, and the bar is the bar it was.
 */
export function useHandycam(enabled: boolean) {
  const view = useRoute('handymanHandycam', undefined, { enabled, refetchInterval: LIVE_REFRESH_MS });
  return view.data && !view.isError && view.data.enabled ? view.data : null;
}

export function HandycamCentre({ jobs }: { jobs: readonly HandycamJob[] }) {
  const [menu, setMenu] = useState(false);
  const [amending, setAmending] = useState(false);
  const onSite = jobs.find((job) => job.today && job.step === 'arrived');
  const close = () => {
    setMenu(false);
    setAmending(false);
  };
  return (
    <HandycamSlot>
      <HandycamButton open={menu} onClick={() => setMenu((open) => !open)} />
      {menu && !amending && (
        <HandycamMenu onClose={() => setMenu(false)}>
          <HandycamMenuItem onClick={() => setAmending(true)}>Amend job</HandycamMenuItem>
        </HandycamMenu>
      )}
      {amending &&
        (onSite ? <Camera job={onSite} onClose={close} /> : <AmendJob jobs={jobs} onClose={close} />)}
    </HandycamSlot>
  );
}
