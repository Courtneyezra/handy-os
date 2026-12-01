/**
 * A Wistia video shown click to play: a facade that costs the page one image until the customer
 * asks for the video.
 *
 * The frame is the video's own shape from the first paint, so nothing moves when it loads. Inside it
 * is the poster, or, once the frame is near the screen and the customer has not asked for less
 * motion, the business's short muted preview clip looping over it. A play button sits on top.
 * Pointing at the button (a hover, a touch starting, a keyboard focus) warms the connection to
 * Wistia; tapping it loads Wistia's player script, once for the page, and puts the player in the
 * frame over the poster. Nothing from Wistia but the poster and the preview loads before that tap.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export type PageVideo = NonNullable<QuotePageView['videos']>[number];

/** Wistia's player script, loaded on the first tap of any video on the page. */
export const WISTIA_PLAYER_SCRIPT = 'https://fast.wistia.com/assets/external/E-v1.js';
/** The hosts the player reaches first: warmed on intent so the tap starts sooner. */
const WISTIA_ORIGINS = ['https://fast.wistia.com', 'https://embed-ssl.wistia.com'];

/** How far from the screen the preview clip starts loading. */
const PREVIEW_MARGIN = '200px';

interface WistiaQueue {
  push(entry: { id: string; onReady: (video: { play(): void }) => void }): void;
}
declare global {
  interface Window {
    _wq?: WistiaQueue | unknown[];
  }
}

/** Open the connections to Wistia's hosts, once for the page. */
export function warmWistia(doc: Document = document): void {
  for (const origin of WISTIA_ORIGINS) {
    if (doc.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) continue;
    const link = doc.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous';
    doc.head.appendChild(link);
  }
}

/** Add Wistia's player script to the page, once: it finds the player boxes and starts them. */
export function loadWistiaPlayer(doc: Document = document): void {
  if (doc.head.querySelector(`script[src="${WISTIA_PLAYER_SCRIPT}"]`)) return;
  const script = doc.createElement('script');
  script.src = WISTIA_PLAYER_SCRIPT;
  script.async = true;
  doc.head.appendChild(script);
}

const prefersLessMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether the element has come within `margin` of the screen; true at once where nothing can tell. */
function useNear(margin: string, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!enabled || near) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: margin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, near, margin]);
  return { ref, near };
}

export function WistiaVideo({
  video,
  load = loadWistiaPlayer,
  warm = warmWistia,
}: {
  video: PageVideo;
  /** Load the player script; replaced in tests. */
  load?: () => void;
  /** Warm the connection; replaced in tests. */
  warm?: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const wantsPreview = !!video.previewUrl && !prefersLessMotion();
  const { ref, near } = useNear(PREVIEW_MARGIN, wantsPreview);
  const warmed = useRef(false);
  const onIntent = () => {
    if (warmed.current) return;
    warmed.current = true;
    warm();
  };
  const play = () => {
    onIntent();
    // Ask the player to start as soon as it is ready: the tap was the customer's yes.
    const queue = (window._wq ??= []) as WistiaQueue;
    queue.push({ id: video.wistiaId, onReady: (player) => player.play() });
    load();
    setPlaying(true);
  };

  return (
    <figure className="w-full">
      <div
        ref={ref}
        className="relative w-full overflow-hidden rounded-2xl bg-slate-900 shadow-lg"
        style={{ aspectRatio: String(video.aspect) }}
        data-testid="wistia-frame"
      >
        <img
          src={video.posterUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
          decoding="async"
        />
        {wantsPreview && near && !playing && (
          <video
            src={video.previewUrl}
            className="absolute inset-0 h-full w-full object-cover"
            muted
            loop
            autoPlay
            playsInline
            preload="none"
            aria-hidden="true"
          />
        )}
        {playing ? (
          <div className="absolute inset-0">
            <div
              className={`wistia_embed wistia_async_${video.wistiaId} videoFoam=false autoPlay=true`}
              style={{ width: '100%', height: '100%' }}
            />
          </div>
        ) : (
          <button
            type="button"
            className="absolute inset-0 flex items-center justify-center bg-gradient-to-t from-slate-900/50 via-transparent to-transparent focus-visible:outline focus-visible:outline-4 focus-visible:outline-[#7DB00E]"
            onPointerEnter={onIntent}
            onTouchStart={onIntent}
            onFocus={onIntent}
            onClick={play}
            aria-label={`Play video: ${video.caption}`}
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#7DB00E] text-white shadow-xl ring-4 ring-white/30">
              <Play size={28} strokeWidth={2.4} fill="currentColor" className="ml-1" aria-hidden="true" />
            </span>
          </button>
        )}
      </div>
      <figcaption className="mt-2 text-[13px] font-medium text-slate-600 text-center">
        {video.caption}
      </figcaption>
    </figure>
  );
}
