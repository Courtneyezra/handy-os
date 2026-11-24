/**
 * Prices arrive above where she may be reading: the lobby grows, and everything under it would be
 * pushed down. When the lobby has grown and it was wholly above the top of her screen, the page
 * scrolls by just that much, so what she is reading stays put. When she can see the lobby, it is
 * left alone: she is watching it fill. Done here, the same on every browser: the page turns the
 * browser's own scroll anchoring off (picks.css), which only some browsers have, so the two never
 * both move her.
 */
import { useEffect, type RefObject } from 'react';

/** `shown`: whether the lobby is on the page, so the watch starts when it appears. */
export function useHoldPlace(ref: RefObject<HTMLElement | null>, shown: boolean): void {
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let height = box.getBoundingClientRect().height;
    const watch = new ResizeObserver(() => {
      const rect = box.getBoundingClientRect();
      const grown = rect.height - height;
      height = rect.height;
      // Its bottom before it grew, on her screen: above the top means she is reading below it.
      if (grown !== 0 && rect.bottom - grown <= 0) window.scrollBy({ top: grown, behavior: 'instant' });
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, [ref, shown]);
}
