import { BandFrame } from '@handy-os/ui';
import './handyman.css';
import { Buttons, Fields, ScopeList } from './parts';
import { HANDYMAN_TABS, type HandyCamLive, type HandyCamProps } from './types';

const BARS = [4, 9, 6, 14, 10, 18, 12, 7, 15, 9, 5, 11, 16, 8, 6, 12, 7, 4];

/**
 * HandyCam: record a voice note, show Handy's read as a scope revision for the handyman to confirm,
 * then waiting, approved, declined and no signal. Agreed work carries on throughout; only the changed
 * lines wait. A draft made without signal stays on the phone as pending and is checked against the
 * latest scope before it goes. No amount is drawn.
 */
export function HandyCamScreen({
  band,
  stage,
  signal,
  recording,
  read,
  scope,
  draft,
  obligation,
  note,
  actions,
  questions,
  live,
}: HandyCamProps & { live?: HandyCamLive }) {
  const body = (
    <div className="r15h-stack">
      {signal === 'none' ? (
        <p className="r15h-signal" role="status">
          No signal. Nothing is lost: your note stays on this phone.
        </p>
      ) : null}
      {recording ? (
        <section className="bk-card r15h-card" aria-label="Voice note">
          <div className="bk-eyebrow">{recording.live ? 'Recording' : 'Voice note'}</div>
          <div className="r15h-wave" aria-hidden>
            {BARS.map((h, i) => (
              <i key={i} style={{ height: h + 6 }} className={recording.live ? 'r15h-live' : ''} />
            ))}
          </div>
          <p className="r15h-meta">{recording.elapsed}</p>
        </section>
      ) : null}
      {read ? (
        <section className="bk-card r15h-card" aria-label="Handy’s read">
          <div className="bk-eyebrow">Handy’s read</div>
          <p className="r15h-quote">“{read.heard}”</p>
          <p className="r15h-meta">{read.made}</p>
        </section>
      ) : null}
      {questions && questions.length > 0 ? (
        <section className="bk-card r15h-card" aria-label="Handy’s questions">
          <div className="bk-eyebrow">Handy’s questions</div>
          <ul className="r15h-list">
            {questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {draft ? (
        <section className="bk-card r15h-card r15h-draft" aria-label="Draft on this phone">
          <div className="bk-eyebrow">Pending on this phone</div>
          <p>Saved {draft.savedAt}. It has not been sent.</p>
          <p className="r15h-meta">
            {draft.checkedAgainst
              ? `Checked against scope version ${draft.checkedAgainst} before it goes.${
                  draft.changedSince ? ` ${draft.changedSince}` : ''
                }`
              : 'When signal returns it is checked against the latest scope before it goes.'}
          </p>
        </section>
      ) : null}
      <ScopeList version={scope.version} items={scope.items} />
      {note ? <p className="r15h-note">{note}</p> : null}
      <section className="bk-card r15h-card" aria-label="Obligation">
        <div className="bk-eyebrow">What this needs</div>
        <Fields o={obligation} label="scope change" />
        <Buttons actions={actions} {...(live ? { onAction: live.onAction, busy: live.busy ?? false } : {})} />
      </section>
      {live?.children}
    </div>
  );
  return (
    <div className="r15h-frame" data-screen="handyman-handycam" data-stage={stage}>
      {live ? (
        <BandFrame headline={band}>{body}</BandFrame>
      ) : (
        <BandFrame headline={band} tabs={{ tabs: HANDYMAN_TABS, active: 'Today' }}>
          {body}
        </BandFrame>
      )}
    </div>
  );
}
