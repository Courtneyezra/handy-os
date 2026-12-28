import { BandFrame } from '@handy-os/ui';
import './handyman.css';
import { Buttons, Fields, ScopeList } from './parts';
import { HANDYMAN_TABS, type FoundWorkProps } from './types';

/**
 * Found Work in the band: the steps of today's Found Work (film it, Handy asks, the customer answers)
 * with the same states as HandyCam. He reads what changes and the time, never a price.
 */
export function FoundWorkScreen({
  band,
  stage,
  steps,
  given,
  question,
  scope,
  draft,
  obligation,
  note,
  actions,
}: FoundWorkProps) {
  return (
    <div className="r15h-frame" data-screen="handyman-found-work" data-stage={stage}>
      <BandFrame headline={band} tabs={{ tabs: HANDYMAN_TABS, active: 'Today' }}>
        <div className="r15h-stack">
          {stage === 'no-signal' ? (
            <p className="r15h-signal" role="status">
              No signal. Nothing is lost: your find stays on this phone.
            </p>
          ) : null}
          <ol className="bk-card r15h-card r15h-steps" aria-label="Steps">
            {steps.map((s, i) => (
              <li
                key={s.id}
                aria-current={s.status === 'current' ? 'step' : undefined}
                data-status={s.status}
              >
                <b>{s.status === 'done' ? '✓' : i + 1}</b>
                {s.label}
              </li>
            ))}
          </ol>
          {given ? (
            <section className="bk-card r15h-card" aria-label="What you gave">
              <div className="bk-eyebrow">What you gave</div>
              <ul className="r15h-list">
                {given.video ? (
                  <li className="r15h-scope">
                    <b>Video</b>
                    <span>{given.video}</span>
                  </li>
                ) : null}
                {given.words ? (
                  <li className="r15h-scope">
                    <b>Words</b>
                    <span>{given.words}</span>
                  </li>
                ) : null}
                {given.photos ? (
                  <li className="r15h-scope">
                    <b>Photos</b>
                    <span>{given.photos}</span>
                  </li>
                ) : null}
              </ul>
            </section>
          ) : null}
          {question ? (
            <section className="bk-card r15h-card" aria-label="Handy asks">
              <div className="bk-eyebrow">Handy asks</div>
              <p className="r15h-quote">{question.text}</p>
              {question.answer ? <p className="r15h-meta">You said: {question.answer}</p> : null}
            </section>
          ) : null}
          {draft ? (
            <section className="bk-card r15h-card r15h-draft" aria-label="Draft on this phone">
              <div className="bk-eyebrow">Pending on this phone</div>
              <p>
                Saved {draft.savedAt}. When signal returns it is checked against the latest scope before it
                goes.
              </p>
            </section>
          ) : null}
          {scope.items.length > 0 ? <ScopeList version={scope.version} items={scope.items} /> : null}
          {note ? <p className="r15h-note">{note}</p> : null}
          <section className="bk-card r15h-card" aria-label="Obligation">
            <div className="bk-eyebrow">What this needs</div>
            <Fields o={obligation} label="found work" />
            <Buttons actions={actions} />
          </section>
        </div>
      </BandFrame>
    </div>
  );
}
