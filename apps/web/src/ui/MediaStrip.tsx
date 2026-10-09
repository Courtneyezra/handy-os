/**
 * A row of photo and video thumbnails. Tapping one opens it large in a modal: it takes focus, Esc
 * or the Close button shuts it, and focus goes back to the thumbnail that opened it.
 */
import { useEffect, useRef, useState } from 'react';

export interface MediaItem {
  url: string;
  kind: 'photo' | 'video';
  /** What a screen reader says for this one: "Photo 2 of 3". */
  label: string;
}

function Viewer({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    close.current?.focus();
  }, []);

  const keys = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    // Focus stays inside the dialog: the Close button and, for a video, its controls.
    const stops: HTMLElement[] = [];
    if (close.current) stops.push(close.current);
    if (video.current) stops.push(video.current);
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
    event.preventDefault();
    stops[next]?.focus();
  };

  return (
    <div
      className="hs-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={item.label}
      onKeyDown={keys}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button ref={close} type="button" className="hs-lightbox-x" onClick={onClose}>
        Close
      </button>
      {item.kind === 'video' ? (
        <video ref={video} src={item.url} controls playsInline aria-label={item.label} />
      ) : (
        <img src={item.url} alt={item.label} />
      )}
    </div>
  );
}

export function MediaStrip({ items }: { items: MediaItem[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const item = open === null ? null : items[open];

  useEffect(() => {
    // Behind an open dialog the page does not scroll.
    if (open === null) return undefined;
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, [open]);

  const shut = () => {
    setOpen(null);
    opener.current?.focus();
  };

  if (!items.length) return null;
  return (
    <>
      <ul className="hs-media">
        {items.map((entry, index) => (
          <li key={entry.url}>
            <button
              type="button"
              className="hs-media-t"
              aria-label={`Enlarge ${entry.label.toLowerCase()}`}
              onClick={(event) => {
                opener.current = event.currentTarget;
                setOpen(index);
              }}
            >
              {entry.kind === 'video' ? (
                <>
                  <video src={entry.url} preload="metadata" muted playsInline tabIndex={-1} aria-hidden />
                  <span className="hs-media-v" aria-hidden="true">
                    Video
                  </span>
                </>
              ) : (
                <img src={entry.url} alt="" />
              )}
            </button>
          </li>
        ))}
      </ul>
      {item && <Viewer item={item} onClose={shut} />}
    </>
  );
}
