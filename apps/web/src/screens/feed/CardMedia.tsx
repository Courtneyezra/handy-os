/**
 * The job card's picture: one photo or video filling the whole card, with everything else floating
 * over it. A slide with several pictures shows them as thumbnails to tap, never a sideways swipe:
 * sideways is the card's own move between slides. A tap on the picture clears the sheet away and
 * brings it back. A photo pinches to zoom; a video plays muted with the app's sound button.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { SoundButton, useSoundOn } from '../../ui/sound';
import { usePinchZoom } from './pinch';
import { reducedMotion } from './shared';

type Media = FeedPostView['media'][number];

/**
 * The pictures for a slide. A part's slide shows the pictures tagged for that part; page one and the
 * last slide show the pictures of the whole job. Where nothing is tagged that way, every picture.
 */
export function mediaFor(media: readonly Media[], part: number | null): Media[] {
  const shown = media.filter((item) => item.url);
  const whole = shown.filter((item) => item.part == null);
  if (part == null) return whole.length ? whole : shown;
  const own = shown.filter((item) => item.part === part);
  return own.length ? own : whole.length ? whole : shown;
}

/**
 * A video that plays while its card is on screen, muted until he turns the sound on. With less
 * movement asked for nothing plays by itself; the pause button starts and stops it either way.
 */
function CardVideo({ url, label }: { url: string; label: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const soundOn = useSoundOn();
  const still = reducedMotion();
  const [paused, setPaused] = useState(true);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (video.current) video.current.muted = !soundOn;
  }, [soundOn]);
  useEffect(() => {
    const node = video.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !still && !stopped)
          void Promise.resolve(node.play()).catch(() => undefined);
        else node.pause();
      },
      { threshold: 0.6 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      node.pause();
    };
  }, [still, stopped, url]);
  const play = () => void Promise.resolve(video.current?.play()).catch(() => undefined);
  return (
    <>
      <video
        ref={video}
        src={url}
        muted={!soundOn}
        loop
        playsInline
        preload="metadata"
        aria-label={label}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
      />
      <button
        type="button"
        className="fj-play"
        aria-label={paused ? 'Play the video' : 'Pause the video'}
        onClick={() => {
          if (paused) {
            setStopped(false);
            play();
          } else {
            setStopped(true);
            video.current?.pause();
          }
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {paused ? <path d="M7 4l13 8-13 8z" /> : <path d="M6 4h4v16H6zM14 4h4v16h-4z" />}
        </svg>
      </button>
      <SoundButton
        onUnmute={() => {
          // Sound on starts a paused video, unless he paused it himself.
          if (video.current?.paused && !stopped) play();
        }}
      />
    </>
  );
}

/**
 * A job with no picture to show (the founder, 24 Nov 2026): never a blank or a shimmer he would wait
 * on. Tools drawn on a drifting plan, and a line saying there is nothing to wait for.
 */
function NoMedia({ broken }: { broken: boolean }) {
  return (
    <div
      className="fj-none"
      role="img"
      aria-label={broken ? 'The picture did not load' : 'No pictures for this job'}
    >
      <div className="fj-none-tools" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8V21h3.2l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.2-.6-.6-2.2 2.4-2.8z" />
        </svg>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 9h18v8H3zM7 9v3M11 9v4M15 9v3M19 9v4" />
        </svg>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M13 5l6 6-2 2-6-6zM12 8l-8.5 8.5a2 2 0 0 0 2.8 2.8L15 11M14 4l3-1 4 4-1 3" />
        </svg>
      </div>
      <p>{broken ? 'The picture did not load' : 'No pictures for this one'}</p>
    </div>
  );
}

export function CardMedia({
  items,
  cleared,
  onTap,
  show = null,
  rail = true,
}: {
  items: readonly Media[];
  /** The picture to put up, by its document, when something outside the picture chose one. */
  show?: string | null;
  /** The thumbnails down the picture's side: off where the sheet has its own strip of them. */
  rail?: boolean;
  /** The sheet is cleared away: the picture is all there is. */
  cleared: boolean;
  onTap: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  usePinchZoom(frame, '.fj-shot');
  const [at, setAt] = useState(0);
  useEffect(() => {
    const found = show ? items.findIndex((entry) => entry.documentId === show) : -1;
    if (found >= 0) setAt(found);
  }, [show, items]);
  const item = items[Math.min(at, items.length - 1)];
  const label = (entry: Media, index: number) =>
    `${entry.media === 'video' ? 'Video' : 'Photo'} ${index + 1} of ${items.length}${entry.caption ? `: ${entry.caption}` : ''}`;
  const [broken, setBroken] = useState<readonly string[]>([]);
  if (!item)
    return (
      <div className="fj-media fj-nomedia" ref={frame}>
        <NoMedia broken={false} />
      </div>
    );
  const index = items.indexOf(item);
  return (
    <div className="fj-media" ref={frame}>
      {item.media === 'video' && (
        <CardVideo key={item.documentId} url={item.url!} label={label(item, index)} />
      )}
      <button
        type="button"
        className="fj-shot"
        aria-pressed={cleared}
        aria-label={cleared ? 'Bring the details back' : 'Clear the details away to see the picture'}
        onClick={onTap}
      >
        {item.media === 'photo' && !broken.includes(item.documentId) && (
          <img
            key={item.documentId}
            src={item.url!}
            alt={label(item, index)}
            decoding="async"
            onError={() => setBroken((was) => [...was, item.documentId])}
            // A mouse drag is a swipe between slides, not the browser dragging the picture away.
            draggable={false}
          />
        )}
      </button>
      {broken.includes(item.documentId) && <NoMedia broken />}
      {item.caption && <p className="fj-caption">{item.caption}</p>}
      {rail && items.length > 1 && (
        <ul className="fj-thumbs" aria-label="Pictures">
          {items.map((entry, i) => (
            <li key={entry.documentId}>
              <button
                type="button"
                aria-label={`Show ${label(entry, i).replace(/^./, (c) => c.toLowerCase())}`}
                aria-current={i === index ? 'true' : undefined}
                onClick={() => setAt(i)}
              >
                {entry.media === 'photo' ? (
                  <img src={entry.url!} alt="" loading="lazy" decoding="async" />
                ) : (
                  <>
                    <video src={entry.url!} preload="metadata" muted playsInline tabIndex={-1} aria-hidden />
                    <span aria-hidden="true">Video</span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
