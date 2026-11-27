/**
 * Which handymen's prices are new to her: sent since she last opened the link on this browser, or
 * arriving while she has it open. On a first visit, and for a link opened before this was kept,
 * every price already there counts as seen: she has just been shown them.
 *
 * What is kept is the offers' ids alone, with the link (the page keeps it, `QuoteApp`): never a
 * name or a price. Another browser has none, so there every price is seen on arrival, and the worst
 * a lost record does is mark a price new once more.
 */
import { useEffect, useMemo, useRef } from 'react';

export interface FreshOffers {
  /** The offers to mark new on the page. */
  fresh: ReadonlySet<string>;
  /** The first names of those that came while she was away, in the order shown: for one toast. */
  away: readonly string[];
}

export function useFreshOffers(
  offers: readonly { id: string; firstName: string }[] | null,
  /** The offers she had seen when she last left, or null when nothing is kept. */
  seen: readonly string[] | null,
  /** Keep what she has now seen. */
  onSeen?: (ids: string[]) => void,
): FreshOffers {
  // What she had seen when the page opened, fixed for the visit so a new price stays marked; and
  // who came while she was away, decided once, the first time the offers are known.
  const base = useRef<ReadonlySet<string> | null>(seen ? new Set(seen) : null);
  const away = useRef<readonly string[] | null>(null);
  if (offers && away.current === null) {
    const opened = base.current ?? new Set(offers.map((offer) => offer.id));
    base.current = opened;
    away.current = offers.filter((offer) => !opened.has(offer.id)).map((offer) => offer.firstName);
  }
  const ids = offers?.map((offer) => offer.id).join(',') ?? null;
  useEffect(() => {
    if (ids !== null) onSeen?.(ids ? ids.split(',') : []);
  }, [ids, onSeen]);
  const opened = base.current;
  const fresh = useMemo(
    () =>
      new Set(
        opened && offers ? offers.filter((offer) => !opened.has(offer.id)).map((offer) => offer.id) : [],
      ),
    [opened, offers],
  );
  return { fresh, away: away.current ?? [] };
}

/** The toast for prices that came while she was away; null when none did. */
export function arrivedWords(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} sent his price since you last looked`;
  if (names.length === 2) return `${names[0]} and ${names[1]} sent their prices since you last looked`;
  return `${names.length} handymen sent their prices since you last looked`;
}
