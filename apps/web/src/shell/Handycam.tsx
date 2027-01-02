/**
 * HandyCam in the handyman app: the button in the bar's middle slot, its small menu, Amend job's
 * list of his booked jobs, and the full-screen camera. What he films goes through the job's own
 * found-work route (`jobExtraWork`), after which the drawn HandyCam screens take over.
 * None of it shows a customer price: the list's contract holds none. What he films is first kept on the
 * phone as a draft and sent from there when he taps Send: a find made with no signal waits there, and
 * nothing goes by itself when signal returns.
 */
import type { HandycamJob } from '@handy-os/contracts';
import { Button, HandycamButton, HandycamMenu, HandycamMenuItem, HandycamSlot, Sheet } from '@handy-os/ui';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { refusalOf, useApiClient, usePost, useRoute, LIVE_REFRESH_MS } from '../api/hooks';
import { dayWords } from '../lib/format';
import { Describe } from '../screens/FoundWork';
import type { Draft } from '../lib/drafts';
import { useOutbox, type Outbox, type OutboxOutcome } from './outbox';

const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day', evening: 'evening' } as const;

/** What each answer other than sent and the two that keep him on the form says. */
type Kept = Exclude<OutboxOutcome, 'sent' | 'busy' | 'unsaved' | 'closed'>;
const WHY_KEPT: Record<Kept, string> = {
  offline: 'Open Saved on your phone and tap Send when you have signal.',
  waiting: 'Another find on this job is still with Handy. Tap Send again once that is answered.',
  review: 'The job’s scope changed since you recorded it. Open Saved on your phone to read it again first.',
  failed: 'It did not go through. Open Saved on your phone to try again or discard it.',
  stuck: 'Handy has it, but this phone could not clear its copy. Open Saved on your phone and discard it.',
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
  const [kept, setKept] = useState<Kept>();
  // The job and what it had agreed when he opened the camera are what the find is made for and checked
  // against: a later refresh of his list (every half minute) moves neither under a recording he is making.
  const [opened] = useState({ jobId: job.jobId, scopeVersion: job.scopeVersion, title: job.title });
  // One key for this recording however often Get the price is tapped after a failed save.
  const key = useRef(crypto.randomUUID());
  const [unsaved, setUnsaved] = useState(false);
  return (
    // Closing it mid-send would leave him not knowing whether the find went: it waits for the answer.
    <Sheet title="HandyCam" full onClose={sending ? () => undefined : onClose}>
      <p>{opened.title}</p>
      {kept ? (
        <div className="hs-stack">
          <p role="status">
            <b>{kept === 'stuck' ? 'Sent.' : 'Saved on your phone.'}</b> {WHY_KEPT[kept]}
          </p>
          <Button onClick={onClose}>Done</Button>
        </div>
      ) : (
        <Describe
          jobId={opened.jobId}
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
              effectKey: key.current,
              partyId,
              jobId: opened.jobId,
              title: opened.title,
              scopeVersion: opened.scopeVersion,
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
                setUnsaved(outcome === 'unsaved');
                // Not saved and not sent: he still holds the recording, and it is not cleared.
                if (outcome === 'unsaved' || outcome === 'busy' || outcome === 'closed') return;
                done();
                if (outcome === 'sent') {
                  onClose();
                  go(`/jobs/${opened.jobId}/handycam`);
                } else setKept(outcome);
              })
              .finally(() => setSending(false));
          }}
        />
      )}
      {unsaved && (
        <p role="alert">Your phone could not keep this. Check its storage, then tap Get the price again.</p>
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

/** What he gave, as the saved draft holds it. */
function gaveOf(draft: Draft): string {
  const files = [
    ...(draft.video ? ['1 video'] : []),
    ...(draft.voice ? ['1 voice note'] : []),
    ...(draft.photos.length ? [`${draft.photos.length} photo${draft.photos.length === 1 ? '' : 's'}`] : []),
  ];
  return files.join(', ');
}

/**
 * A draft whose job's scope moved on. He reads what he saved beside what the job now agrees, and a
 * tap sends it against exactly the version shown. The two come from one answer; if the scope moves
 * again before he taps, the server refuses it and the newer one is shown for him to read.
 */
function ReviewDraft({ draft, outbox }: { draft: Draft; outbox: Outbox }) {
  const client = useApiClient();
  const [now, setNow] = useState<HandycamJob | null | 'loading'>('loading');
  const [problem, setProblem] = useState<string>();
  const [checking, setChecking] = useState(false);
  const load = async () => {
    try {
      const view = await client.get('handymanHandycam');
      setNow(view.jobs.find((job) => job.jobId === draft.jobId) ?? null);
    } catch {
      setNow('loading');
      setProblem('Could not read the job just now. Try again when you have signal.');
    }
  };
  useEffect(() => {
    void load();
  }, [draft.effectKey]);
  const shown = now !== 'loading' && now?.scopeVersion ? now : null;
  const confirm = async () => {
    if (!shown?.scopeVersion) return;
    setProblem(undefined);
    setChecking(true);
    try {
      const outcome = await outbox.send({ ...draft, scopeVersion: shown.scopeVersion, state: 'pending' });
      if (outcome === 'review') {
        setProblem('The job changed again. Read it once more.');
        await load();
      } else if (outcome !== 'sent' && outcome !== 'busy')
        setProblem(
          outcome === 'offline' ? 'No signal. Try again when you have it.' : WHY_KEPT[outcome as Kept],
        );
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="hs-stack">
      <p role="status">The job’s scope changed since you recorded this. Read it again before it goes.</p>
      <p className="hs-tiny hs-mut">What you saved</p>
      {draft.description && <p>{draft.description}</p>}
      <p className="hs-tiny hs-mut">{gaveOf(draft)}</p>
      <p className="hs-tiny hs-mut">What the job now agrees</p>
      {now === null || (now !== 'loading' && !now.scopeVersion) ? (
        <p className="hs-tiny hs-mut">This job has no agreed scope on your list now. Discard this one.</p>
      ) : shown ? (
        <ul aria-label="The job now" className="hs-tiny">
          {shown.scopeLines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      ) : null}
      <Button disabled={!shown || outbox.sending} busy={checking} onClick={() => void confirm()}>
        It still fits: send it
      </Button>
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

/** What is kept on the phone: each draft, why it waits, and the two things he can do with it. */
function Saved({ outbox, onClose }: { outbox: Outbox; onClose: () => void }) {
  const [stuck, setStuck] = useState(false);
  return (
    <Sheet title="Saved on your phone" full onClose={outbox.sending ? () => undefined : onClose}>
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
                      {outcome && outcome in WHY_KEPT ? WHY_KEPT[outcome as Kept] : WHY_KEPT.offline}
                    </p>
                    <Button variant="ghost" busy={outbox.sending} onClick={() => void outbox.send(draft)}>
                      Send
                    </Button>
                  </>
                )}
                <Button
                  variant="ghost"
                  disabled={outbox.sending}
                  onClick={() => void outbox.discard(draft.effectKey).then((removed) => setStuck(!removed))}
                >
                  Discard
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {stuck && <p role="alert">Your phone would not delete it. Try again.</p>}
    </Sheet>
  );
}

/**
 * The button and what it opens. While he is on site at a job, Amend job skips the list and opens
 * that job's camera. With the setting off it renders nothing, and the bar is the bar it was.
 */
export function useHandycam(enabled: boolean) {
  const view = useRoute('handymanHandycam', undefined, { enabled, refetchInterval: LIVE_REFRESH_MS });
  // A dropped connection keeps the last answer (the cache holds it): an open recording and the drafts
  // must outlast it. Only the setting turned off, or his access gone, takes the button away.
  const revoked = ['unauthenticated', 'forbidden'].includes(refusalOf(view.error) ?? '');
  return view.data?.enabled && !revoked ? view.data : null;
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
