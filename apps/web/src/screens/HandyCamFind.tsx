/**
 * HandyCam's find screens, live: after a recording from the HandyCam button, the drawn Headline band
 * screens in place of Found Work's steps. What they show is the find's view from the API, which the
 * server checked for the handyman's role; what their buttons do is today's: send, not-right and
 * replies. Pricing, the quote link, the invoice and placement are not touched here.
 */
import type { HandycamFind } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { liveHandyCamProps } from '../r15/handyman/fromView';
import { HandyCamScreen } from '../r15/handyman/HandyCamScreen';
import { Describe, FoundWork, refusalWords, type Found } from './FoundWork';

/** How often the screen looks again while the customer has not answered: Handy's price takes about a minute. */
const POLL_MS = 5_000;

/** A find Handy never prices: today's Found Work words, unchanged, since they carry the safety step. */
function SafetyFind({ jobId }: { jobId: string }) {
  const sheet = useRoute('jobSheet', { jobId });
  return <FoundWork jobId={jobId} extra={sheet.data?.extraWork} />;
}

/** Handy's questions, answered once; the price follows. */
function Answers({ jobId, find }: { jobId: string; find: HandycamFind }) {
  const reply = usePost('jobExtraWorkReplies', { jobId }, ['handymanHandycamFind', 'jobSheet']);
  const [answers, setAnswers] = useState<string[]>(() => find.questions.map(() => ''));
  const ready = find.questions.every((_, i) => answers[i]?.trim()) && !reply.isPending;
  return (
    <form
      className="hs-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          reply.mutate({ extraWorkId: find.extraWorkId, answers: answers.map((answer) => answer.trim()) });
      }}
    >
      {find.questions.map((question, index) => (
        <label key={index} className="hs-stack">
          {question}
          <input
            value={answers[index] ?? ''}
            maxLength={500}
            onChange={(event) =>
              setAnswers((held) => held.map((was, at) => (at === index ? event.target.value : was)))
            }
            className="hs-field"
          />
        </label>
      ))}
      <Button type="submit" disabled={!ready} busy={reply.isPending}>
        Get the price
      </Button>
      {reply.isError && <p role="alert">{refusalWords(reply.error)}</p>}
    </form>
  );
}

export function HandyCamFind({ jobId }: { jobId: string }) {
  const [, go] = useLocation();
  const found = useRoute('handymanHandycamFind', { jobId }, { refetchInterval: POLL_MS });
  const send = usePost('jobExtraWorkSend', { jobId }, ['handymanHandycamFind', 'jobSheet']);
  const notRight = usePost('jobExtraWorkNotRight', { jobId }, ['handymanHandycamFind', 'jobSheet']);
  const [correcting, setCorrecting] = useState(false);
  const data = found.data;

  if (!data)
    return found.isError ? (
      <p role="alert">HandyCam did not load. Try again.</p>
    ) : (
      <p role="status">Loading</p>
    );
  if (!data.find)
    return (
      <p role="status">{data.enabled ? 'Nothing has been found on this job yet.' : 'HandyCam is off.'}</p>
    );
  const { find } = data;
  // Gas and asbestos words are safety steps and stay where they are today.
  if (!find.view || !find.spec) return <SafetyFind jobId={jobId} />;
  const props = liveHandyCamProps({ view: find.view, spec: find.spec });

  const correct = (again: Found) =>
    notRight.mutate({ extraWorkId: find.extraWorkId, ...again }, { onSuccess: () => setCorrecting(false) });

  const act = (id: string) => {
    if (id === 'confirm') send.mutate({ extraWorkId: find.extraWorkId });
    else if (id === 'again') {
      if (find.canCorrect) setCorrecting(true);
      else correct({});
    } else if (id === 'go') go(`/jobs/${jobId}`);
    else if (id === 'back') go('/day');
  };
  const failure = send.error ?? notRight.error;

  return (
    <HandyCamScreen
      {...props}
      live={{
        onAction: act,
        busy: send.isPending || notRight.isPending,
        children: (
          <>
            {props.stage === 'asking' && <Answers jobId={jobId} find={find} />}
            {correcting && (
              <div className="hs-stack">
                <p>Say what is different. Handy prices it once more.</p>
                <Describe
                  jobId={jobId}
                  again={{ words: '', photos: 0 }}
                  action="Get the price again"
                  busy={notRight.isPending}
                  error={notRight.error}
                  onSubmit={correct}
                />
                <Button type="button" variant="ghost" onClick={() => setCorrecting(false)}>
                  Back
                </Button>
              </div>
            )}
            {failure ? <p role="alert">{refusalWords(failure)}</p> : null}
          </>
        ),
      }}
    />
  );
}
