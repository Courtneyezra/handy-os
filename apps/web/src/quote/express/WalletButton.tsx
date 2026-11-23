/**
 * Paying on a booking sheet: the provider's script loaded once for the sheet (`usePaySession`), the
 * wallet's own button mounted where the page's Book button would be (`WalletButton`), and the card
 * fields beneath it (`CardFields`). The provider draws the button, the fields and the bank's check;
 * the phone draws the wallet sheet; the page only answers the moments in between (`WalletHandlers`,
 * `CardHandlers`).
 *
 * A script that cannot be loaded, or a device with no wallet, leaves the card fields; with no script
 * at all the sheet says plainly that payment cannot be taken just now.
 */
import { useEffect, useRef, useState } from 'react';
import type { CardHandlers, WalletHandlers, WalletLoader, WalletSession, WalletStart } from './wallet';

/**
 * The sheet's one payment session: loaded when there is first an amount to ask for, and destroyed
 * with the sheet. `failed` once the provider's script could not be loaded.
 */
export function usePaySession(
  load: WalletLoader | undefined,
  start: WalletStart | null,
): { session: WalletSession | null; failed: boolean } {
  const [session, setSession] = useState<WalletSession | null>(null);
  const [failed, setFailed] = useState(false);
  const first = useRef(start);
  first.current ??= start;
  const ready = start !== null;
  useEffect(() => {
    if (!load || !ready || !first.current) return;
    let gone = false;
    let made: WalletSession | null = null;
    void load(first.current)
      .then((loaded) => {
        if (gone) return loaded?.destroy();
        if (!loaded) return setFailed(true);
        made = loaded;
        setSession(loaded);
      })
      .catch(() => {
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
      made?.destroy();
      setSession(null);
    };
  }, [load, ready]);
  return { session, failed: failed || !load };
}

export function WalletButton({
  session,
  start,
  handlers,
}: {
  session: WalletSession | null;
  start: WalletStart;
  handlers: WalletHandlers;
}) {
  const node = useRef<HTMLDivElement>(null);
  // The handlers close over the page's latest state: the session calls whichever are current.
  const latest = useRef(handlers);
  latest.current = handlers;
  const sheetOpen = useRef(false);
  const amount = useRef(start.amountPence);
  amount.current = start.amountPence;

  useEffect(() => {
    if (!session || !node.current) return;
    const live: WalletHandlers = {
      onReady: (kind) => latest.current.onReady(kind),
      onClick: (kind) => {
        const sheet = latest.current.onClick(kind);
        sheetOpen.current = sheet !== null;
        return sheet;
      },
      onVisitDayChange: (id) => latest.current.onVisitDayChange(id),
      onCancel: () => {
        sheetOpen.current = false;
        session.setAmount(amount.current);
        latest.current.onCancel();
      },
      onApprove: async (id) => {
        const result = await latest.current.onApprove(id);
        if (result.kind === 'refused-and-explained') {
          sheetOpen.current = false;
          session.setAmount(amount.current);
        }
        return result;
      },
      onPaid: () => {
        sheetOpen.current = false;
        latest.current.onPaid();
      },
      onFailed: (message, declined) => {
        sheetOpen.current = false;
        session.setAmount(amount.current);
        latest.current.onFailed(message, declined);
      },
    };
    session.mount(node.current, live);
    // The amount may have moved while the script loaded.
    session.setAmount(amount.current);
  }, [session]);

  useEffect(() => {
    if (!sheetOpen.current) session?.setAmount(start.amountPence);
  }, [session, start.amountPence]);

  return <div ref={node} className="ex-wallet-slot" data-testid="wallet-slot" />;
}

/** The provider's card fields, drawn into the sheet once its script is loaded. */
export function CardFields({ session, handlers }: { session: WalletSession | null; handlers: CardHandlers }) {
  const node = useRef<HTMLDivElement>(null);
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    if (!session || !node.current || !session.mountCard) return;
    session.mountCard(node.current, {
      onReady: () => latest.current.onReady(),
      onChange: (complete) => latest.current.onChange(complete),
    });
  }, [session]);
  return <div ref={node} className="ex-card-fields" data-testid="card-fields" />;
}
