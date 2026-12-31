import type { LoopRunner, OverseeLoop, OverseeLoopStage, Seat } from '@handy-os/contracts';
import { PillButton } from '@handy-os/ui';
import { useState } from 'react';
import './desk.css';
import { SKILL_WORD } from './OverseeWorkPanel';

const SEAT_WORD: Record<Seat, string> = {
  calls: 'The calls seat',
  complaints: 'The complaints seat',
  outreach: 'The outreach seat',
  sign_offs: 'The sign-offs seat',
};

export function runnerWord(runner: LoopRunner): string {
  switch (runner.kind) {
    case 'skill':
      return `${SKILL_WORD[runner.skill]} skill`;
    case 'rules':
      return 'The rules';
    case 'seat':
      return SEAT_WORD[runner.seat];
    case 'off':
      return 'Switched off';
  }
}

type Open = { stage: string; list: 'week' | 'cards' } | null;

function Stage({
  stage,
  index,
  open,
  setOpen,
  onOpenJob,
}: {
  stage: OverseeLoopStage;
  index: number;
  open: Open;
  setOpen: (o: Open) => void;
  onOpenJob: (jobId: string) => void;
}) {
  const showing = open?.stage === stage.id ? open.list : null;
  const toggle = (list: 'week' | 'cards') => setOpen(showing === list ? null : { stage: stage.id, list });
  const listed = showing === 'week' ? stage.weekJobs : showing === 'cards' ? stage.cardJobs : [];
  return (
    <li
      className="bk-card r15d-card r15d-loop-stage"
      aria-label={stage.label}
      data-runner={stage.runner.kind}
    >
      <div className="r15d-head">
        <div>
          <div className="bk-eyebrow">{`Stage ${index + 1}`}</div>
          <h2 className="bk-title">{stage.label}</h2>
        </div>
        <span className={`r15d-state r15d-loop-${stage.runner.kind}`}>{runnerWord(stage.runner)}</span>
      </div>
      <p className="r15d-meta">{stage.because}</p>
      <div className="r15d-filters" role="group" aria-label={`${stage.label} counts`}>
        <PillButton ghost={showing !== 'week'} pressed={showing === 'week'} onClick={() => toggle('week')}>
          {`${stage.weekCount} this week`}
        </PillButton>
        <PillButton ghost={showing !== 'cards'} pressed={showing === 'cards'} onClick={() => toggle('cards')}>
          {`${stage.openCards} open ${stage.openCards === 1 ? 'card' : 'cards'}`}
        </PillButton>
      </div>
      {showing ? (
        listed.length ? (
          <ul className="r15d-loop-jobs" aria-label={`${stage.label} jobs`}>
            {listed.map((j) => (
              <li key={j.jobId}>
                <button type="button" className="r15d-loop-job" onClick={() => onOpenJob(j.jobId)}>
                  {j.title}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="r15d-meta" aria-label={`${stage.label} jobs`}>
            No job is behind this count.
          </p>
        )
      ) : null}
      <p className="r15d-meta" aria-label={`${stage.label} last job`}>
        {stage.lastJob ? (
          <>
            Last job:{' '}
            <button type="button" className="r15d-loop-job" onClick={() => onOpenJob(stage.lastJob!.jobId)}>
              {stage.lastJob.title}
            </button>
          </>
        ) : (
          'No job has passed through yet.'
        )}
      </p>
    </li>
  );
}

/** The closed growth loop in eight stages, with who runs each and what is open; a job name opens its work record. */
export function OverseeLoopPanel({
  loop,
  onOpenJob,
}: {
  loop: OverseeLoop;
  onOpenJob: (jobId: string) => void;
}) {
  const [open, setOpen] = useState<Open>(null);
  return (
    <div className="r15d-loop">
      <p className="r15d-meta" aria-label="Loop summary">
        {`${loop.reachPerson.count} of ${loop.reachPerson.of} card kinds still reach a person`}
        {loop.untouched
          ? ` · ${
              loop.untouched.rate === null
                ? 'No paid jobs'
                : `${Math.round(loop.untouched.rate * 100)}% of paid jobs`
            } nobody touched (${loop.untouched.numerator} of ${loop.untouched.denominator}, ${loop.untouched.from} to ${loop.untouched.to})`
          : ''}
      </p>
      <ol className="r15d-loop-stages" aria-label="Growth loop">
        {loop.stages.map((s, i) => (
          <Stage key={s.id} stage={s} index={i} open={open} setOpen={setOpen} onOpenJob={onOpenJob} />
        ))}
      </ol>
    </div>
  );
}
