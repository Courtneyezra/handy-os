import { useEffect, useRef } from 'react';
import { Star } from 'lucide-react';
import { useLanding } from './context';
import { rated } from './parts';
import { ROSTER } from './roster';

const GAP_PX = 16;
const TURN_EVERY_MS = 3200;
const RESUME_AFTER_MS = 4000;

/**
 * The handymen as a strip that moves on one card at a time. It stops while someone drags, swipes or
 * scrolls it, and never moves by itself for a visitor who asks for less motion.
 */
export function TeamCarousel() {
  const { cityName, showcase } = useLanding();
  const track = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const strip = track.current;
    if (!strip) return;
    const stop = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      then: (event: HTMLElementEventMap[K]) => void,
    ): void => strip.addEventListener(type, then, { signal: stop.signal, passive: true });

    // Touch already scrolls the strip; only a mouse needs dragging done for it.
    let dragFrom: { x: number; scroll: number } | null = null;
    let paused = false;
    let resume: ReturnType<typeof setTimeout> | undefined;
    const pause = (): void => {
      paused = true;
      clearTimeout(resume);
    };
    const resumeSoon = (): void => {
      clearTimeout(resume);
      resume = setTimeout(() => {
        paused = false;
      }, RESUME_AFTER_MS);
    };
    on('pointerdown', (event) => {
      pause();
      if (event.pointerType !== 'mouse') return;
      dragFrom = { x: event.clientX, scroll: strip.scrollLeft };
      strip.setPointerCapture(event.pointerId);
    });
    on('pointermove', (event) => {
      if (dragFrom) strip.scrollLeft = dragFrom.scroll - (event.clientX - dragFrom.x);
    });
    const release = (): void => {
      dragFrom = null;
      resumeSoon();
    };
    on('pointerup', release);
    on('pointercancel', release);
    on('touchstart', pause);
    on('touchend', resumeSoon);
    on('wheel', () => {
      pause();
      resumeSoon();
    });

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const turn = still
      ? undefined
      : setInterval(() => {
          const card = strip.firstElementChild as HTMLElement | null;
          if (paused || !card) return;
          const atEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;
          strip.scrollTo({
            left: atEnd ? 0 : strip.scrollLeft + card.offsetWidth + GAP_PX,
            behavior: 'smooth',
          });
        }, TURN_EVERY_MS);
    return () => {
      stop.abort();
      clearInterval(turn);
      clearTimeout(resume);
    };
  }, []);

  return (
    <div
      ref={track}
      className="flex gap-4 overflow-x-auto snap-x snap-proximity pb-4 mb-8 lg:mb-12 -mx-4 px-4 lg:mx-0 lg:px-0 cursor-grab active:cursor-grabbing select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {ROSTER.map((person) => (
        <div
          key={person.name}
          className="snap-center shrink-0 w-[68%] sm:w-[240px] relative rounded-3xl overflow-hidden shadow-2xl aspect-[4/5]"
        >
          <img
            src={person.portrait}
            alt={`${person.name}, your ${cityName} handyman`}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-900/90 via-slate-900/10 to-transparent" />
          <div className="absolute bottom-0 left-0 right-0 p-4">
            <div className="text-white text-xl font-extrabold leading-none">{person.name}</div>
            <div className="flex items-center gap-1.5 mt-2 text-white/90 text-xs">
              <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400" />
              <span className="text-white/80">
                {person.rated ? rated(showcase.reviews?.rating, person.line) : person.line}
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
