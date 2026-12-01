/**
 * Which one card Ben has in front of him. The queue is read again every few seconds, so the card he
 * is on is held by its key: nothing that arrives, leaves or moves up the queue changes it under him.
 * What he puts aside is remembered on this screen only, until something newer arrives on it.
 */
import { useCallback, useState } from 'react';

export interface PileCard {
  /** Whose card it is: a customer's stack, or the settings waiting for him. */
  key: string;
  /** Changes when something newer arrives on it, which brings it back after being put aside. */
  stamp: string;
  title: string;
}

interface Held {
  key: string;
  title: string;
  /** Its place in the pile, where it stays if it leaves the queue while he is on it. */
  at: number;
}

export interface Pile {
  /** The card in front, its place, and whether it has left the queue. Null when none is up. */
  current: (Held & { gone: boolean }) | null;
  count: number;
  /** Cards that arrived after the screen was first read and have not been in front of him. */
  unseen: string[];
  step: (by: 1 | -1) => void;
  show: (key: string) => void;
  putAside: () => void;
  /** Leave the place a resolved card held, for the next card or the brief. */
  dismiss: () => void;
}

export function useDeskPile(cards: readonly PileCard[] | undefined, showing: boolean): Pile {
  const [held, setHeld] = useState<Held | null>(null);
  const [aside, setAside] = useState<Readonly<Record<string, string>>>({});
  /** Null until the queue has been read once: what was there then is not news. */
  const [known, setKnown] = useState<readonly string[] | null>(null);

  const up = (cards ?? []).filter((card) => aside[card.key] !== card.stamp);
  const stillThere = held ? up.findIndex((card) => card.key === held.key) : -1;
  const gone = !!held && !!cards && !cards.some((card) => card.key === held.key);

  let current: Pile['current'] = null;
  let count = up.length;
  if (held && gone) {
    current = { ...held, at: Math.min(held.at, up.length), gone: true };
    count += 1;
  } else if (stillThere >= 0) {
    const card = up[stillThere]!;
    current = { key: card.key, title: card.title, at: stillThere, gone: false };
  } else if (up.length) {
    const at = Math.min(held?.at ?? 0, up.length - 1);
    current = { key: up[at]!.key, title: up[at]!.title, at, gone: false };
  }

  // Settled while rendering, so the first frame already holds the card it shows.
  if (
    cards &&
    current &&
    (held?.key !== current.key || held.at !== current.at || held.title !== current.title)
  )
    setHeld({ key: current.key, title: current.title, at: current.at });
  if (cards && known === null) setKnown(cards.map((card) => card.key));
  else if (showing && current && !current.gone && known && !known.includes(current.key))
    setKnown([...known, current.key]);

  const unseen = known
    ? up.map((card) => card.key).filter((key) => !known.includes(key) && key !== current?.key)
    : [];

  const hold = (list: readonly PileCard[], at: number) => {
    const card = list[at];
    setHeld(card ? { key: card.key, title: card.title, at } : null);
  };

  const step = (by: 1 | -1) => {
    if (!current || count < 2) return;
    // A resolved card's place is not in `up`: stepping on from it starts at the card that closed in.
    const from = current.gone && by === 1 ? current.at - 1 : current.at;
    hold(up, (((from + by) % up.length) + up.length) % up.length);
  };

  const show = useCallback(
    (key: string) => {
      setAside(({ [key]: _back, ...rest }) => rest);
      const back = (cards ?? []).filter((card) => card.key === key || aside[card.key] !== card.stamp);
      const at = back.findIndex((card) => card.key === key);
      if (at >= 0) setHeld({ key, title: back[at]!.title, at });
      // A row can be pressed while the settings are still being read, before the pile is laid.
      else if (!cards) setHeld({ key, title: '', at: 0 });
    },
    [cards, aside],
  );

  const putAside = () => {
    const card = current && up[current.at];
    if (!current || current.gone || !card) return;
    setAside({ ...aside, [card.key]: card.stamp });
    const rest = up.filter((one) => one.key !== card.key);
    hold(rest, current.at % Math.max(1, rest.length));
  };

  const dismiss = () => {
    if (current) hold(up, current.at % Math.max(1, up.length));
  };

  return { current, count, unseen, step, show, putAside, dismiss };
}
