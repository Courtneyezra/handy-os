/**
 * While no handyman has priced yet: the handymen at work on her job, drawn. Her photos and video
 * are swept over as they look, three faces are writing, and one line steps through what they do:
 * look, check, price. The pictures are frames, not her own files: the quote page does not carry
 * them. Nothing here is a promise of when; the clock beside it says that.
 */
import { Camera, FileText, PenLine, Search, Video } from 'lucide-react';
import { useEffect, useState } from 'react';
import './picks.css';

/** What the handymen are doing, in the order they do it. */
export const REVIEW_STEPS = [
  { icon: Search, words: 'Looking at your photos and video' },
  { icon: FileText, words: 'Checking the work and materials' },
  { icon: PenLine, words: 'Writing their prices' },
] as const;

const STEP_MS = 2600;

export function Reviewing({ title, note }: { title: string; note?: string | null }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setStep((s) => (s + 1) % REVIEW_STEPS.length), STEP_MS);
    return () => window.clearInterval(timer);
  }, []);
  const { icon: Icon, words } = REVIEW_STEPS[step]!;
  return (
    <div className="pk-review" role="status" aria-label={title}>
      <div className="pk-review-frames" aria-hidden="true">
        <span className="pk-review-frame">
          <Camera size={18} strokeWidth={2} />
        </span>
        <span className="pk-review-frame">
          <Video size={18} strokeWidth={2} />
        </span>
        <span className="pk-review-frame">
          <Camera size={18} strokeWidth={2} />
        </span>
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
