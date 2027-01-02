/**
 * HandyCam in the handyman app: the button in the bar's middle slot, its small menu, and the
 * full-screen camera. Amend job lists his booked jobs; what he films goes through the job's own
 * found-work route (`jobExtraWork`), so the job's page then shows the steps Found Work already has.
 * New quote lists the customers of his jobs this week; what he types makes a separate new job with its
 * own first quote, a draft only Ben sees (`jobSiteQuote`). None of it shows a customer price: the contracts hold none.
 */
import type { HandycamCustomer, HandycamJob } from '@handy-os/contracts';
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
        allowVoice
        action="Get the price"
        busy={report.isPending}
        error={report.error}
        onSubmit={(found, done) => {
          if (!found.videoId && !found.voiceId) return;
          report.mutate(found, {
            onSuccess: () => {
              done();
              onClose();
              go(`/jobs/${job.jobId}/handycam`);
            },
          });
        }}
      />
    </Sheet>
  );
}

/**
 * New quote's words, for the job the customer's new quote made. What he types stays on this screen
 * until he sends it: closing it, or signing out, drops it.
 */
function SiteWords({
  jobId,
  customer,
  onClose,
}: {
  jobId: string;
  customer: HandycamCustomer;
  onClose: () => void;
}) {
  const [, go] = useLocation();
  const [words, setWords] = useState('');
  const report = usePost('jobSiteQuote', { jobId }, ['handymanSiteQuote']);
  return (
    <Sheet title="New quote" full onClose={onClose}>
      <p>
        {customer.customerName} · {customer.address}
      </p>
      <label className="hs-stack">
        What do they want done?
        <textarea
          value={words}
          maxLength={1000}
          rows={5}
          onChange={(event) => setWords(event.target.value)}
          className="hs-field"
        />
      </label>
      {report.error && <p role="alert">{refusalOf(report.error)}</p>}
      <Button
        busy={report.isPending}
        disabled={!words.trim()}
        onClick={() =>
          report.mutate(
            { description: words.trim() },
            {
              onSuccess: () => {
                onClose();
                go(`/jobs/${jobId}/site-quote`);
              },
            },
          )
        }
      >
        Get the price
      </Button>
    </Sheet>
  );
}

/** One customer he can quote for; tapping makes their new job and opens the camera on it. */
function CustomerRow({
  customer,
  onFilm,
}: {
  customer: HandycamCustomer;
  onFilm: (jobId: string, customer: HandycamCustomer) => void;
}) {
  const start = usePost('jobSiteQuoteStart', { jobId: customer.fromJobId }, []);
  const [refused, setRefused] = useState(false);
  return (
    <li className="hs-stack">
      <b>{customer.customerName}</b>
      <span className="hs-tiny hs-mut">
        {customer.address} · {customer.today ? 'Today' : dayWords(new Date(`${customer.day}T12:00:00Z`))}
      </span>
      <Button
        busy={start.isPending}
        onClick={() => {
          setRefused(false);
          start.mutate(
            {},
            {
              onSuccess: (made) => onFilm(made.jobId, customer),
              onError: () => setRefused(true),
            },
          );
        }}
      >
        Quote for {customer.customerName}
      </Button>
      {refused && <p role="alert">That did not go through. Try again.</p>}
    </li>
  );
}

/** Whose quote it is: a customer of one of his jobs this week, at a home on record for them. */
function NewQuote({ customers, onClose }: { customers: readonly HandycamCustomer[]; onClose: () => void }) {
  const [filming, setFilming] = useState<{ jobId: string; customer: HandycamCustomer }>();
  if (filming) return <SiteWords jobId={filming.jobId} customer={filming.customer} onClose={onClose} />;
  return (
    <Sheet title="New quote" full onClose={onClose}>
      {customers.length === 0 ? (
        <p role="status">None of your customers this week has a home on record to quote for.</p>
      ) : (
        <ul className="hs-stack" aria-label="Whose quote">
          {customers.map((customer) => (
            <CustomerRow
              key={customer.fromJobId}
              customer={customer}
              onFilm={(jobId, picked) => setFilming({ jobId, customer: picked })}
            />
          ))}
        </ul>
      )}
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

export function HandycamCentre({
  jobs,
  customers,
}: {
  jobs: readonly HandycamJob[];
  customers: readonly HandycamCustomer[];
}) {
  const [menu, setMenu] = useState(false);
  const [amending, setAmending] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const onSite = jobs.find((job) => job.today && job.step === 'arrived');
  const close = () => {
    setMenu(false);
    setAmending(false);
    setQuoting(false);
  };
  return (
    <HandycamSlot>
      <HandycamButton open={menu} onClick={() => setMenu((open) => !open)} />
      {menu && !amending && !quoting && (
        <HandycamMenu onClose={() => setMenu(false)}>
          <HandycamMenuItem onClick={() => setQuoting(true)}>New quote</HandycamMenuItem>
          <HandycamMenuItem onClick={() => setAmending(true)}>Amend job</HandycamMenuItem>
        </HandycamMenu>
      )}
      {quoting && <NewQuote customers={customers} onClose={close} />}
      {amending &&
        (onSite ? <Camera job={onSite} onClose={close} /> : <AmendJob jobs={jobs} onClose={close} />)}
    </HandycamSlot>
  );
}
