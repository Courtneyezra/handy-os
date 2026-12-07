/**
 * "Your photos": the photos and videos she sent of the job, as a small strip under her job list,
 * swiped sideways. A tap opens one full size; a video shows its first frame with a play mark and
 * plays inline in the viewer. Every address is this link's own, which the API answers with a
 * short-lived signed read of her file and nobody else's. Hidden while she has sent none.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { ChevronLeft, ChevronRight, Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './your-photos.css';

type Media = NonNullable<QuotePageView['customerMedia']>[number];

const nameOf = (item: Media, index: number, count: number) =>
  `${item.media === 'video' ? 'Video' : 'Photo'} ${index + 1} of ${count}`;

export function YourPhotos({
  media,
  title = 'Your photos',
}: {
  media: readonly Media[] | undefined;
  title?: string;
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (!media?.length) return null;
  return (
    <section className="yp" aria-labelledby="yp-title">
      <h3 id="yp-title" className="yp-cap">
        {title}
      </h3>
      <ul className="yp-strip">
        {media.map((item, index) => (
          <li key={item.url}>
            <button
              type="button"
              className="yp-thumb"
              aria-label={`${nameOf(item, index, media.length)}, view full size`}
              onClick={() => setOpen(index)}
            >
              {item.media === 'video' ? (
                <>
                  <video src={`${item.url}#t=0.1`} muted playsInline preload="metadata" tabIndex={-1} />
                  <span className="yp-play" aria-hidden="true">
                    <Play size={14} strokeWidth={0} fill="currentColor" />
                  </span>
                </>
              ) : (
                <img src={item.url} alt="" loading="lazy" />
              )}
            </button>
          </li>
        ))}
      </ul>
      {/* On the body, out of the price card's stacking, so the page's bars never cover it. */}
      {open !== null &&
        createPortal(
          <Viewer media={media} at={open} onMove={setOpen} onClose={() => setOpen(null)} />,
          document.body,
        )}
    </section>
  );
}

/** One of her files full size, over the page; swiped or stepped to the next, closed by its cross or Escape. */
function Viewer({
  media,
  at,
  onMove,
  onClose,
}: {
  media: readonly Media[];
  at: number;
  onMove: (index: number) => void;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const start = useRef<number | null>(null);
  const item = media[at]!;
  const last = media.length - 1;
  useEffect(() => {
    close.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight' && at < last) onMove(at + 1);
      if (event.key === 'ArrowLeft' && at > 0) onMove(at - 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [at, last, onClose, onMove]);
  return (
    <div
      className="yp-view"
      role="dialog"
      aria-modal="true"
      aria-label={nameOf(item, at, media.length)}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onTouchStart={(event) => (start.current = event.touches[0]?.clientX ?? null)}
      onTouchEnd={(event) => {
        const from = start.current;
        const to = event.changedTouches[0]?.clientX;
        start.current = null;
        if (from === null || to === undefined || Math.abs(to - from) < 40) return;
        if (to < from && at < last) onMove(at + 1);
        if (to > from && at > 0) onMove(at - 1);
      }}
    >
      <button ref={close} type="button" className="yp-close" aria-label="Close" onClick={onClose}>
        <X size={22} strokeWidth={2.5} />
      </button>
      {item.media === 'video' ? (
        <video key={item.url} className="yp-full" src={item.url} controls autoPlay playsInline />
      ) : (
        <img key={item.url} className="yp-full" src={item.url} alt={nameOf(item, at, media.length)} />
      )}
      {media.length > 1 && (
        <div className="yp-steps">
          <button type="button" aria-label="Previous" disabled={at === 0} onClick={() => onMove(at - 1)}>
            <ChevronLeft size={22} strokeWidth={2.5} />
          </button>
          <span aria-hidden="true">
            {at + 1} / {media.length}
          </span>
          <button type="button" aria-label="Next" disabled={at === last} onClick={() => onMove(at + 1)}>
            <ChevronRight size={22} strokeWidth={2.5} />
          </button>
        </div>
      )}
    </div>
  );
}
