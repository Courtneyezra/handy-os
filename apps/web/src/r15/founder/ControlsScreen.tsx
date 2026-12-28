import { BandFrame, PillButton } from '@handy-os/ui';
import './founder.css';
import { PowerRow, Suggestions, Untouched } from './parts';
import type { ControlsScreenProps } from './types';

/**
 * Founder Controls: the four money powers, each off until it has a limit and a review date, the share
 * of paid jobs nobody touched, and Handy's suggestions beside Ben's decisions. Nothing here reads data
 * or writes a setting; the preview form only draws what a limit would look like.
 */
export function ControlsScreen({
  band,
  powers,
  preview,
  untouched,
  suggestions,
  suggestionsNote,
}: ControlsScreenProps) {
  const previewed = preview ? powers.find((p) => p.id === preview.powerId) : undefined;
  return (
    <div className="r15f-frame" data-screen="founder-controls">
      <BandFrame headline={band}>
        <div className="r15f-canvas">
          <div className="r15f-main">
            <section className="bk-card r15f-card" aria-label="Four powers you control">
              <div className="bk-eyebrow">Four powers you control</div>
              <ul className="r15f-powers">
                {powers.map((power) => (
                  <PowerRow key={power.id} power={power} />
                ))}
              </ul>
            </section>
            {preview && previewed ? (
              <section className="bk-card r15f-card" aria-label={`Preview a ${previewed.name} limit`}>
                <div className="bk-eyebrow">Preview a limit · {previewed.name}</div>
                <div className="r15f-form">
                  <label>
                    <span>{preview.limitLabel}</span>
                    <input readOnly value={preview.limit} />
                  </label>
                  <label>
                    <span>{preview.reviewLabel}</span>
                    <input readOnly value={preview.reviewOn} />
                  </label>
                </div>
                <p className="r15f-note">{preview.result}</p>
                <div className="r15f-actions">
                  <PillButton>Preview this limit</PillButton>
                  <PillButton ghost>Cancel</PillButton>
                </div>
              </section>
            ) : (
              <div className="r15f-actions">
                <PillButton>Preview a goodwill limit</PillButton>
                <PillButton ghost>Change review date</PillButton>
              </div>
            )}
          </div>
          <aside className="r15f-side">
            <Untouched share={untouched} />
            <Suggestions rows={suggestions} note={suggestionsNote} />
          </aside>
        </div>
      </BandFrame>
    </div>
  );
}
