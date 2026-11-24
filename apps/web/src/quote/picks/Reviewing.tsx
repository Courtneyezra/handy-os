/**
 * While no handyman has priced yet: the handymen at work on her job, drawn. Her photos and video
 * are swept over as they look, three faces are writing, and one line steps through what they do:
 * look, check, price. The frames are her own photos and videos when she has sent some, else a
 * camera and a video drawn. Nothing here is a promise of when: no clock, no countdown.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Camera, FileText, PenLine, Play, Search, Video } from 'lucide-react';
import { useEffect, useState } from 'react';
import './picks.css';

/** What the handymen are doing, in the order they do it. */
export const REVIEW_STEPS = [
  { icon: Search, words: 'Looking at your photos and video' },
  { icon: FileText, words: 'Checking the work and materials' },
  { icon: PenLine, words: 'Writing their prices' },
] as const;

const STEP_MS = 2600;
/** The frames, as drawn when she has sent nothing. */
const DRAWN = [Camera, Video, Camera] as const;

type Media = NonNullable<QuotePageView['customerMedia']>[number];

export function Reviewing({
  title,
  note,
  media = [],
}: {
  title: string;
  note?: string | null;
  /** Her own photos and videos: up to three fill the frames, photos first; drawn ones fill the rest. */
  media?: readonly Media[];
}) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setStep((s) => (s + 1) % REVIEW_STEPS.length), STEP_MS);
    return () => window.clearInterval(timer);
  }, []);
  const { icon: Icon, words } = REVIEW_STEPS[step]!;
  const shown = [...media.filter((m) => m.media === 'photo'), ...media.filter((m) => m.media === 'video')];
  return (
    <div className="pk-review" role="status" aria-label={title}>
      <div className="pk-review-frames" aria-hidden="true">
        {DRAWN.map((Drawn, index) => {
          const own = shown[index];
          return (
            <span key={index} className="pk-review-frame" data-own={own ? 'true' : undefined}>
              {!own ? (
                <Drawn size={18} strokeWidth={2} />
              ) : own.media === 'video' ? (
                <>
                  <video src={`${own.url}#t=0.1`} muted playsInline preload="metadata" tabIndex={-1} />
                  <span className="pk-review-play">
                    <Play size={10} strokeWidth={0} fill="currentColor" />
                  </span>
                </>
              ) : (
                <img src={own.url} alt="" loading="lazy" />
              )}
            </span>
          );
        })}
        <span className="pk-review-lens">
          <Search size={14} strokeWidth={2.8} />
        </span>
      </div>
      <b className="pk-review-title">{title}</b>
      <p className="pk-review-step" aria-hidden="true" key={step}>
        <Icon size={13} strokeWidth={2.6} />
        {words}
      </p>
      <div className="pk-review-team" aria-hidden="true">
        <span />
        <span />
        <span />
        <span className="pk-dots">
          <i />
          <i />
          <i />
        </span>
      </div>
      {note && <p className="pk-review-note">{note}</p>}
    </div>
  );
}
