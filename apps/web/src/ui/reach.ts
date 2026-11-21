/**
 * How close a piece of media is to the screen, so a video far down a list fetches nothing, the one
 * coming up is ready, and the one after the one playing is warmed.
 *
 *  - `far`: more than a screen away in any direction. No poster, no source.
 *  - `near`: within a screen. Its still image, and the start of the file (its index and first frame).
 *  - `next`: on screen, or the one coming up (below, or the next slide across). On a good connection
 *    the browser may buffer it, so the swipe plays at once.
 *
 * It only ever moves closer: a source once attached stays, so scrolling back never refetches.
 * Positions are read on scroll rather than with an IntersectionObserver, whose margin does not see
 * past a scrolling ancestor's edge: the Feed and its swipe strip are both scrollers.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

export type Reach = 'far' | 'near' | 'next';

const RANK: Record<Reach, number> = { far: 0, near: 1, next: 2 };

function reachOf(node: Element): Reach {
  const rect = node.getBoundingClientRect();
  const width = window.innerWidth;
  const height = window.innerHeight;
  const within =
    rect.bottom > -height && rect.top < 2 * height && rect.right > -width && rect.left < 2 * width;
  if (!within) return 'far';
  // Behind him (above, or a slide already passed) it is only kept ready, not buffered.
  return rect.top > -1 && rect.left > -1 ? 'next' : 'near';
}

const watched = new Map<Element, () => void>();
let frame = 0;

function check() {
  frame = 0;
  for (const look of [...watched.values()]) look();
}
function schedule() {
  if (!frame) frame = requestAnimationFrame(check);
}
function watch(node: Element, look: () => void): () => void {
  if (!watched.size) {
    // Capture: a scroll inside any scroller is seen here, not only the page's own.
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
  }
  watched.set(node, look);
  return () => {
    watched.delete(node);
    if (!watched.size) {
      document.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    }
  };
}

export function useReach(node: RefObject<Element | null>): Reach {
  const [reach, setReach] = useState<Reach>('far');
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return undefined;
    let now: Reach = 'far';
    let stop = () => {};
    const look = () => {
      const seen = reachOf(element);
      if (RANK[seen] <= RANK[now]) return;
      now = seen;
      setReach(seen);
      if (seen === 'next') stop();
    };
    stop = watch(element, look);
    look();
    return () => stop();
  }, [node]);
  return reach;
}

interface Connection {
  saveData?: boolean;
  effectiveType?: string;
}

/**
 * Whether to fetch only what he is looking at: he asked his phone to save data, or the connection
 * is slow or metered as far as the browser can tell. Then nothing ahead is buffered.
 */
export function sparingData(): boolean {
  const connection = (navigator as Navigator & { connection?: Connection }).connection;
  if (connection?.saveData) return true;
  if (connection?.effectiveType && connection.effectiveType !== '4g') return true;
  return (
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-data: reduce)').matches
  );
}
