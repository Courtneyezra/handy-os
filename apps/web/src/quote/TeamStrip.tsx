/**
 * The team on the price card: small round photos, each with a first name and a short role,
 * as the business curates them (`quoting.team`). Never a rating, a job count or a check per person:
 * what the page claims of the business comes from its settings, and is said once, elsewhere. Hidden
 * while the business has added nobody.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { teamLayout, type StripSpace } from './team-layout';

/** The strip's width and its widest word, measured again when either can have changed. */
function useStripSpace(
  list: RefObject<HTMLUListElement | null>,
  team: QuotePageView['team'],
): StripSpace | undefined {
  const [space, setSpace] = useState<StripSpace>();
  useLayoutEffect(() => {
    const strip = list.current;
    if (!strip) return;
    const measure = () => {
      const width = strip.clientWidth;
      // Zero while the strip is not laid out: there is nothing to measure against.
      if (!width) return;
      let longestWord = 0;
      for (const words of strip.querySelectorAll<HTMLElement>('li > span')) {
        // At its min-content width a span is as wide as its widest word, as long as it wraps with
        // `break-word`: `anywhere` would count every letter as a place to break.
        words.style.width = 'min-content';
        words.style.maxWidth = 'none';
        // `offsetWidth` is a rounded whole number: one more keeps a column from falling short.
        longestWord = Math.max(longestWord, words.offsetWidth + 1);
        words.style.width = '';
        words.style.maxWidth = '';
      }
      setSpace((was) =>
        was?.width === width && was.longestWord === longestWord ? was : { width, longestWord },
      );
    };
    measure();
    // The page's font can arrive after the first measure, and draws wider than its fallback.
    const fonts = 'fonts' in document ? document.fonts : undefined;
    fonts?.addEventListener('loadingdone', measure);
    void fonts?.ready.then(measure);
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watch?.observe(strip);
    return () => {
      fonts?.removeEventListener('loadingdone', measure);
      watch?.disconnect();
    };
  }, [list, team]);
  return space;
}

export function TeamStrip({ team }: { team: QuotePageView['team'] }) {
  const list = useRef<HTMLUListElement>(null);
  const space = useStripSpace(list, team);
  if (!team?.length) return null;
  const { columns, columnWidth, places } = teamLayout(team.length, space);
  return (
    <section className="mt-4 border-t border-white/10 pt-4" aria-labelledby="team-heading">
      <h3 id="team-heading" className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Meet the team
      </h3>
      {/* Each person spans two half-columns, so a shorter row sits centred under a longer one. */}
      <ul
        ref={list}
        className="mt-2.5 grid justify-center gap-y-3"
        style={{ gridTemplateColumns: `repeat(${columns * 2}, minmax(0, ${columnWidth / 2}px))` }}
        data-testid="team-strip"
      >
        {team.map((member, index) => (
          <li
            key={member.photoUrl}
            className="flex min-w-0 flex-col items-center px-0.5 text-center"
            style={{ gridRow: places[index]!.row, gridColumn: `${places[index]!.start} / span 2` }}
          >
            <img
              src={member.photoUrl}
              alt=""
              width={48}
              height={48}
              className="h-12 w-12 rounded-full object-cover bg-slate-700 ring-2 ring-white/20"
              loading="lazy"
              decoding="async"
            />
            <span className="mt-1.5 max-w-full text-[12.5px] font-semibold leading-tight text-white [overflow-wrap:break-word]">
              {member.firstName}
            </span>
            <span className="max-w-full text-[10.5px] leading-tight text-slate-400 [overflow-wrap:break-word]">
              {member.role}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
