/**
 * Media opens in a modal with focus returned to its opener. Hero mode uses full-width swipe slides;
 * visible videos autoplay unless reduced motion or a manual pause prevents it. Every video starts
 * muted; the speaker button on a video turns sound on for every video in the app (`./sound`).
 */
import { useEffect, useRef, useState } from 'react';
import { SoundButton, setSoundOn, useSoundOn } from './sound';

export interface MediaItem {
  url: string;
  kind: 'photo' | 'video';
  /** What a screen reader says for this one: "Photo 2 of 3". */
  label: string;
}

/** Keeps a video's muting with the app's sound setting. React does not keep `muted` in step itself. */
function useSound(video: React.RefObject<HTMLVideoElement | null>) {
  const on = useSoundOn();
  useEffect(() => {
    if (video.current) video.current.muted = !on;
  }, [on, video]);
  return on;
}

function AutoVideo({ item }: { item: MediaItem }) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(true);
  const [manualPause, setManualPause] = useState(false);
  const soundOn = useSound(video);
  useEffect(() => {
    const node = video.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !manualPause && !reduced.matches) {
          void node.play().catch(() => setPaused(true));
        } else node.pause();
      },
      { threshold: 0.6 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      node.pause();
    };
  }, [manualPause]);
  return (
    <>
      <video
        ref={video}
        src={item.url}
        muted={!soundOn}
        loop
        playsInline
        preload="metadata"
        aria-label={item.label}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
      />
      <button
        type="button"
        className="hs-media-play"
        aria-label={`${paused ? 'Play' : 'Pause'} ${item.label.toLowerCase()}`}
        onClick={() => {
          if (!video.current) return;
          if (paused) {
            setManualPause(false);
            void video.current.play().catch(() => setPaused(true));
          } else {
            setManualPause(true);
            video.current.pause();
          }
        }}
      >
        {paused ? 'Play' : 'Pause'}
      </button>
      <SoundButton
        onUnmute={() => {
          // Sound on starts a paused video, unless he paused it himself.
          if (video.current?.paused && !manualPause)
            void Promise.resolve(video.current.play()).catch(() => setPaused(true));
        }}
      />
    </>
  );
}

function Viewer({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const sound = useRef<HTMLDivElement>(null);
  const soundOn = useSound(video);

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
    const speaker = sound.current?.querySelector('button');
    if (speaker) stops.push(speaker);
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
        <>
          <video
            ref={video}
            src={item.url}
            controls
            muted={!soundOn}
            playsInline
            aria-label={item.label}
            // Its own mute control is the same switch as the speaker.
            onVolumeChange={(event) => setSoundOn(!event.currentTarget.muted)}
          />
          <div ref={sound} className="hs-lightbox-sound">
            <SoundButton />
          </div>
        </>
      ) : (
        <img src={item.url} alt={item.label} />
      )}
    </div>
  );
}

export function MediaStrip({
  items,
  hero = false,
  wholePhoto = false,
}: {
  items: MediaItem[];
  hero?: boolean;
  /** Offer variant C: preserve the whole photo over a blurred copy. Opt-in for other screens. */
  wholePhoto?: boolean;
}) {
  const [active, setActive] = useState(0);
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
      <div className={hero ? `hs-media-hero${wholePhoto ? ' hs-media-whole' : ''}` : undefined}>
        <ul
          className={hero ? 'hs-media hs-media-swipe' : 'hs-media'}
          onScroll={(event) => {
            if (hero) setActive(Math.round(event.currentTarget.scrollLeft / event.currentTarget.clientWidth));
          }}
        >
          {items.map((entry, index) => (
            <li key={entry.url}>
              {hero && wholePhoto && entry.kind === 'photo' && (
                <img className="hs-media-blur" src={entry.url} alt="" aria-hidden="true" />
              )}
              {hero && entry.kind === 'video' && <AutoVideo item={entry} />}
              <button
                type="button"
                className="hs-media-t"
                aria-label={`Enlarge ${entry.label.toLowerCase()}`}
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  setOpen(index);
                }}
              >
                {hero ? (
                  entry.kind === 'photo' ? (
                    // Only the photo on screen is fetched at once; the rest wait until they are near.
                    <img src={entry.url} alt="" loading={index === 0 ? 'eager' : 'lazy'} decoding="async" />
                  ) : (
                    <span className="hs-sr">Full screen</span>
                  )
                ) : entry.kind === 'video' ? (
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
        {hero && (
          <>
            <span className="hs-media-count">
              {active + 1} / {items.length}
            </span>
            <div className="hs-media-dots" aria-hidden="true">
              {items.map((entry, index) => (
                <i key={entry.url} className={index === active ? 'on' : undefined} />
              ))}
            </div>
          </>
        )}
      </div>
      {item && <Viewer item={item} onClose={shut} />}
    </>
  );
}
