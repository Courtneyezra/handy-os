/**
 * "See us at work": the business's own short phone clips (gallery videos it marked as its work),
 * shown as a row of portrait reels the customer swipes through, not as square gallery tiles.
 *
 * Each card is a plain muted, looping `<video>`. Nothing of a clip is fetched until its card comes
 * within about a screen's edge of the viewport; then its address is set and it loads. It moves with
 * the clip's short muted preview where there is one, so it starts without waiting for the whole
 * upload. It plays only while most of it is on screen, once it can play, and pauses when scrolled
 * away. A card paints its poster (the clip's first frame) at once, or a dark card while it has none.
 *
 * Sound is off until the customer taps a card's speaker: that one is heard, from the start of the
 * whole clip, and every other is muted, so only one reel speaks at a time. With reduced motion asked
 * for, nothing plays on its own: each card shows its poster and a play button, which plays the whole
 * clip.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Play, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

type GalleryItem = NonNullable<QuotePageView['workGallery']>[number];

/** A gallery item is a reel when it is a video of the business's own work. */
export const isReel = (item: GalleryItem): boolean => item.media === 'video' && item.real === true;

/** The page's reels, in the gallery's order. */
export const reelItems = (view: QuotePageView): GalleryItem[] => (view.workGallery ?? []).filter(isReel);

/** How far beyond the viewport a card starts to load its clip. */
export const REEL_LOAD_MARGIN = '200px';
/** How much of a card must be on screen for it to play. */
export const REEL_PLAY_SHARE = 0.6;

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function ReelCard({
  item,
  voiced,
  onVoice,
  reduced,
}: {
  item: GalleryItem;
  /** This card is the one with sound. */
  voiced: boolean;
  /** The customer tapped this card's speaker: true to hear it, false to mute it. */
  onVoice: (on: boolean) => void;
  reduced: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  /** The clip's address has been set and it was asked to load. */
  const loaded = useRef(false);
  /** The clip has said it can play. */
  const ready = useRef(false);
  /** Most of the card is on screen. */
  const onScreen = useRef(false);
  /** The card holds the preview clip, which has no sound and is only its first seconds. */
  const previewing = useRef(false);
  /** Reduced motion: the customer tapped play, so it may play while on screen. */
  const chosen = useRef(false);
  const [playing, setPlaying] = useState(false);

  const mayPlay = () => onScreen.current && (!reduced || chosen.current);
  const play = () => {
    const node = video.current;
    if (!node || !ready.current || !mayPlay()) return;
    // A rejected play (the browser refused) leaves the poster showing; nothing to tell the customer.
    void node.play()?.catch(() => undefined);
  };
  const load = () => {
    const node = video.current;
    if (!node || loaded.current) return;
    loaded.current = true;
    previewing.current = !reduced && !!item.previewUrl;
    node.src = previewing.current ? item.previewUrl! : item.url;
    node.load();
  };
  /** Put the whole clip where the preview was, so there is sound to hear. */
  const loadWhole = () => {
    const node = video.current;
    if (!node || (loaded.current && !previewing.current)) return;
    loaded.current = true;
    previewing.current = false;
    ready.current = false;
    node.src = item.url;
    node.load();
    // Asked for inside the tap, before the clip can play: iOS lets sound start only from a tap.
    if (mayPlay()) void node.play()?.catch(() => undefined);
  };

  // Muted on the element itself, not only as an attribute: iOS plays a clip on its own only when
  // the element says it is muted.
  useEffect(() => {
    const node = video.current;
    if (!node) return;
    node.defaultMuted = true;
    node.muted = !voiced;
  }, [voiced]);

  useEffect(() => {
    const node = video.current;
    if (!node) return undefined;
    const onCanPlay = () => {
      ready.current = true;
      play();
    };
    node.addEventListener('canplay', onCanPlay);
    if (typeof IntersectionObserver === 'undefined') {
      // No observer to wait on: load now, and play only when asked.
      load();
      return () => node.removeEventListener('canplay', onCanPlay);
    }
    const near = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          load();
          near.disconnect();
        }
      },
      { rootMargin: REEL_LOAD_MARGIN },
    );
    const seen = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        onScreen.current = entry.isIntersecting && entry.intersectionRatio >= REEL_PLAY_SHARE;
        if (onScreen.current) play();
        else node.pause();
      },
      { threshold: [0, REEL_PLAY_SHARE] },
    );
    near.observe(node);
    seen.observe(node);
    return () => {
      near.disconnect();
      seen.disconnect();
      node.removeEventListener('canplay', onCanPlay);
      node.pause();
    };
    // The card's clip and motion preference are fixed for its life; `play` and `load` read refs only.
  }, [item.url, reduced]);

  const label = `Our work: ${item.caption}`;
  return (
    <li className="reel-card relative shrink-0 snap-start w-[70vw] max-w-[300px] md:w-[calc((100%-2.5rem)/3)] md:max-w-none">
      <figure
        className="relative aspect-[9/16] overflow-hidden rounded-2xl bg-slate-900 ring-1 ring-slate-900/10 shadow-md"
        data-testid="reel"
      >
        <video
          ref={video}
          className="absolute inset-0 h-full w-full object-cover"
          muted
          loop
          playsInline
          preload="none"
          {...(item.posterUrl ? { poster: item.posterUrl } : {})}
          aria-label={label}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        <span className="absolute top-2.5 left-2.5 rounded-full bg-slate-900/75 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
          Our work
        </span>
        {reduced && (
          <button
            type="button"
            className="absolute inset-0 flex items-center justify-center"
            aria-label={`${playing ? 'Pause' : 'Play'} video: ${item.caption}`}
            onClick={() => {
              const node = video.current;
              if (!node) return;
              if (playing) {
                chosen.current = false;
                node.pause();
                return;
              }
              chosen.current = true;
              onScreen.current = true;
              if (!loaded.current) load();
              else play();
            }}
          >
            {!playing && (
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow-lg">
                <Play size={24} strokeWidth={2.4} className="ml-0.5" aria-hidden="true" />
              </span>
            )}
          </button>
        )}
        <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-3 pt-10 pb-3 pr-14 text-left text-[13.5px] font-semibold leading-snug text-white">
          {item.caption}
        </figcaption>
        <button
          type="button"
          className="absolute right-2.5 bottom-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-slate-900/70 text-white backdrop-blur-sm"
          aria-label={`${voiced ? 'Mute' : 'Turn on sound for'} ${item.caption}`}
          aria-pressed={voiced}
          onClick={() => {
            const on = !voiced;
            const node = video.current;
            // Unmuted inside the tap itself, so the browser counts it as the customer's choice.
            if (node) node.muted = !on;
            onVoice(on);
            if (on && !reduced) {
              if (previewing.current || !loaded.current) loadWhole();
              else play();
            }
          }}
        >
          {voiced ? (
            <Volume2 size={18} strokeWidth={2.2} aria-hidden="true" />
          ) : (
            <VolumeX size={18} strokeWidth={2.2} aria-hidden="true" />
          )}
        </button>
      </figure>
    </li>
  );
}

/** The row of reels alone, for a page that sets it under its own heading. Nothing while the business has none. */
export function ReelsRow({ view }: { view: QuotePageView }) {
  const items = reelItems(view);
  const [voiced, setVoiced] = useState<string | null>(null);
  const [reduced] = useState(prefersReducedMotion);
  if (!items.length) return null;
  return (
    <ul
      className="reels-row mt-6 -mx-6 flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-6 px-6 pb-2 md:mx-0 md:px-0 md:scroll-px-0"
      aria-label="Clips of our work"
    >
      {items.map((item) => (
        <ReelCard
          key={item.url}
          item={item}
          reduced={reduced}
          voiced={voiced === item.url}
          onVoice={(on) => setVoiced(on ? item.url : null)}
        />
      ))}
    </ul>
  );
}

/** What the reels' heading says under it. */
export const REELS_LEDE = 'Short clips from jobs we have done. Tap the speaker for sound.';

/** The reels row, hidden while the business has none. */
export function Reels({ view }: { view: QuotePageView }) {
  if (!reelItems(view).length) return null;
  return (
    <section className="relative overflow-hidden bg-white py-14 lg:py-20" aria-labelledby="reels-heading">
      <div className="mx-auto w-full max-w-2xl px-6 md:max-w-5xl">
        <h2
          id="reels-heading"
          className="text-center text-3xl md:text-4xl font-extrabold text-slate-900 leading-[1.1] tracking-tight"
        >
          See us at work
        </h2>
        <p className="mt-3 text-center text-[14px] text-slate-500">{REELS_LEDE}</p>
        <ReelsRow view={view} />
      </div>
    </section>
  );
}
