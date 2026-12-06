/**
 * The provider's card fields in the ready-to-pay sheet. The script is loaded when the fields are
 * first shown, and the session is handed up so the footer's one button can check and charge it.
 */
import { useEffect, useRef, type MutableRefObject } from 'react';
import type { CardLoader, CardSession, WalletStart } from './wallet';

export function CardFields({
  load,
  start,
  session,
  onReady,
  onUnavailable,
}: {
  load: CardLoader;
  start: Omit<WalletStart, 'visitDays'>;
  /** Set while the fields are there to be paid with. */
  session: MutableRefObject<CardSession | null>;
  /** Whether the fields are there to be typed in: false again once they leave the page. */
  onReady: (ready: boolean) => void;
  onUnavailable: () => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const made = useRef<CardSession | null>(null);
  const latest = useRef({ onReady, onUnavailable });
  latest.current = { onReady, onUnavailable };
  const first = useRef(start);
  const amount = useRef(start.amountPence);
  amount.current = start.amountPence;

  useEffect(() => {
    let gone = false;
    void load(first.current)
      .then((card) => {
        if (gone || !node.current) return card?.destroy();
        if (!card) return latest.current.onUnavailable();
        made.current = card;
        card.mount(node.current, {
          onReady: () => {
            session.current = card;
            latest.current.onReady(true);
          },
          onUnavailable: () => latest.current.onUnavailable(),
        });
        // The amount may have moved while the script loaded.
        if (amount.current !== first.current.amountPence) card.setAmount(amount.current);
      })
      .catch(() => {
        if (!gone) latest.current.onUnavailable();
      });
    return () => {
      gone = true;
      made.current?.destroy();
      made.current = null;
      session.current = null;
      latest.current.onReady(false);
    };
  }, [load, session]);

  useEffect(() => {
    made.current?.setAmount(start.amountPence);
  }, [start.amountPence]);

  return <div ref={node} className="ex-card-fields" data-testid="card-fields" />;
}
