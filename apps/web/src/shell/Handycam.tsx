/**
 * HandyCam in the handyman app: the button in the bar's middle slot, its small menu, Amend job's
 * list of his booked jobs, and the full-screen camera. What he films goes through the job's own
 * found-work route (`jobExtraWork`), so the job's page then shows the steps Found Work already has.
 * None of it shows a customer price: the list's contract holds none. What he films is first kept on the
 * phone as a draft and sent from there, so a find made with no signal waits and goes once it is back.
 */
import type { HandycamJob } from '@handy-os/contracts';
import { Button, HandycamButton, HandycamMenu, HandycamMenuItem, HandycamSlot, Sheet } from '@handy-os/ui';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { refusalOf, useApiClient, usePost, useRoute, LIVE_REFRESH_MS } from '../api/hooks';
import { dayWords } from '../lib/format';
import { Describe } from '../screens/FoundWork';
import type { Draft } from '../lib/drafts';
import type { SendOutcome } from '../lib/draft-send';
import { useOutbox, type Outbox } from './outbox';

const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day', evening: 'evening' } as const;

const WHY_KEPT: Record<Exclude<SendOutcome, 'sent'>, string> = {
  offline: 'It goes by itself when you have signal.',
  waiting: 'Another find on this job is still with Handy. This one goes when that is answered.',
  review: 'The job’s scope changed since you recorded it. Open Saved on your phone to read it again first.',
  failed: 'It did not go through. Open Saved on your phone to try again or discard it.',
};

/** The camera, full screen and already recording. A sent find takes him to the job's page. */
function Camera({
  job,
  partyId,
  outbox,
  onClose,
}: {
  job: HandycamJob;
  partyId: string;
  outbox: Outbox;
  onClose: () => void;
}) {
  const [, go] = useLocation();
  const [sending, setSending] = useState(false);
  const [kept, setKept] = useState<Exclude<SendOutcome, 'sent'>>();
  return (
    <Sheet title="HandyCam" full onClose={onClose}>
      <p>{job.title}</p>
      {kept ? (
        <div className="hs-stack">
          <p role="status">
            <b>Saved on your phone.</b> {WHY_KEPT[kept]}
          </p>
          <Button onClick={onClose}>Done</Button>
        </div>
      ) : (
        <Describe
          jobId={job.jobId}
          autoRecord
          allowVoice
          hold
          action="Get the price"
          busy={sending}
          error={null}
          onSubmit={(found, done, files) => {
            const video = found.videoId ? files.get(found.videoId) : undefined;
            const voice = found.voiceId ? files.get(found.voiceId) : undefined;
            if (!video && !voice) return;
            setSending(true);
            const draft: Draft = {
              effectKey: crypto.randomUUID(),
              partyId,
              jobId: job.jobId,
              title: job.title,
              scopeVersion: job.scopeVersion,
              state: 'pending',
              ...(video ? { video } : {}),
              ...(voice ? { voice: { file: voice, seconds: found.voiceSeconds ?? 1 } } : {}),
              ...(found.description ? { description: found.description } : {}),
              photos: (found.photoIds ?? []).flatMap((id) => files.get(id) ?? []),
              savedAt: Date.now(),
            };
            void outbox
              .send(draft)
              .then((outcome) => {
                done();
                if (outcome === 'sent') {
                  onClose();
                  go(`/jobs/${job.jobId}/handycam`);
                } else if (outcome !== 'busy') setKept(outcome);
              })
              .finally(() => setSending(false));
          }}
        />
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

function AmendJob({
  jobs,
  partyId,
  outbox,
  onClose,
}: {
  jobs: readonly HandycamJob[];
  partyId: string;
  outbox: Outbox;
  onClose: () => void;
}) {
  const [filming, setFilming] = useState<HandycamJob>();
  if (filming) return <Camera job={filming} partyId={partyId} outbox={outbox} onClose={onClose} />;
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
 * A draft whose job's scope moved on: he reads the latest scope, then confirms it still fits. The
 * version it is then sent against is read at that moment, so it is the latest there is.
 */
function ReviewDraft({ draft, outbox }: { draft: Draft; outbox: Outbox }) {
  const client = useApiClient();
  const sheet = useRoute('jobSheet', { jobId: draft.jobId });
  const [problem, setProblem] = useState<string>();
  const [checking, setChecking] = useState(false);
  const scope = sheet.data?.scope;
  const confirm = async () => {
    setProblem(undefined);
    setChecking(true);
    try {
      const latest = (await client.get('handymanHandycam')).jobs.find((job) => job.jobId === draft.jobId);
      if (!latest?.scopeVersion) setProblem('This job is no longer on your list. Discard this one.');
      else await outbox.send({ ...draft, scopeVersion: latest.scopeVersion, state: 'pending' });
    } catch {
      setProblem('Could not check the job just now. Try again when you have signal.');
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="hs-stack">
      <p role="status">The job’s scope changed since you recorded this. Read it again before it goes.</p>
      {scope?.summary && <p>{scope.summary}</p>}
      {scope?.lines && (
        <ul aria-label="The job now" className="hs-tiny">
          {scope.lines.map((line, index) => (
            <li key={index}>{line.description}</li>
          ))}
        </ul>
      )}
      <Button disabled={!scope} busy={checking} onClick={() => void confirm()}>
        It still fits: send it
      </Button>
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

/** What is kept on the phone: each draft, why it waits, and the two things he can do with it. */
function Saved({ outbox, onClose }: { outbox: Outbox; onClose: () => void }) {
  return (
    <Sheet title="Saved on your phone" full onClose={onClose}>
      {outbox.drafts.length === 0 ? (
        <p role="status">Nothing is waiting on your phone.</p>
      ) : (
        <ul className="hs-stack" aria-label="Waiting to go">
          {outbox.drafts.map((draft) => {
            const outcome = outbox.outcomes[draft.effectKey];
            return (
              <li key={draft.effectKey} className="hs-stack">
                <b>{draft.title}</b>
                {draft.state === 'review' ? (
                  <ReviewDraft draft={draft} outbox={outbox} />
                ) : (
                  <>
                    <p className="hs-tiny hs-mut">
                      {outcome === 'failed' || outcome === 'waiting' ? WHY_KEPT[outcome] : WHY_KEPT.offline}
                    </p>
                    <Button variant="ghost" onClick={() => void outbox.send(draft)}>
                      Send now
                    </Button>
                  </>
                )}
                <Button variant="ghost" onClick={() => void outbox.discard(draft.effectKey)}>
                  Discard
                </Button>
              </li>
            );
          })}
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

export function HandycamCentre({ jobs, partyId }: { jobs: readonly HandycamJob[]; partyId: string }) {
  const outbox = useOutbox(partyId);
  const [menu, setMenu] = useState(false);
  const [amending, setAmending] = useState(false);
  const [saved, setSaved] = useState(false);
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
          {outbox.drafts.length > 0 && (
            <HandycamMenuItem
              onClick={() => {
                setMenu(false);
                setSaved(true);
              }}
            >
              Saved on your phone ({outbox.drafts.length})
            </HandycamMenuItem>
          )}
        </HandycamMenu>
      )}
      {amending &&
        (onSite ? (
          <Camera job={onSite} partyId={partyId} outbox={outbox} onClose={close} />
        ) : (
          <AmendJob jobs={jobs} partyId={partyId} outbox={outbox} onClose={close} />
        ))}
      {saved && <Saved outbox={outbox} onClose={() => setSaved(false)} />}
    </HandycamSlot>
  );
}
