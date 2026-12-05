/**
 * The wallet's own button, mounted where the page's Book button would be. The provider draws it
 * and the phone draws the sheet; the page only answers the moments in between (`WalletHandlers`).
 *
 * The script is loaded once, when the page first has an amount to ask for. A wallet that cannot be
 * loaded, or a device with none, leaves the card path exactly as it was.
 */
import { useEffect, useRef } from 'react';
import type { WalletHandlers, WalletLoader, WalletSession, WalletStart } from './wallet';

export function WalletButton({
  load,
  start,
  handlers,
}: {
  load: WalletLoader;
  start: WalletStart;
  handlers: WalletHandlers;
}) {
  const node = useRef<HTMLDivElement>(null);
  const session = useRef<WalletSession | null>(null);
  // The handlers close over the page's latest state: the session calls whichever are current.
  const latest = useRef(handlers);
  latest.current = handlers;
  const sheetOpen = useRef(false);
  const first = useRef(start);
  const amount = useRef(start.amountPence);
  amount.current = start.amountPence;

  useEffect(() => {
    let gone = false;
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
        session.current?.setAmount(amount.current);
        latest.current.onCancel();
      },
      onApprove: async (id) => {
        const result = await latest.current.onApprove(id);
        if (result.kind === 'refused-and-explained') {
          sheetOpen.current = false;
          session.current?.setAmount(amount.current);
        }
        return result;
      },
      onPaid: (billing) => {
        sheetOpen.current = false;
        latest.current.onPaid(billing);
      },
      onFailed: (message) => {
        sheetOpen.current = false;
        session.current?.setAmount(amount.current);
        latest.current.onFailed(message);
      },
    };
    void load(first.current)
      .then((made) => {
        if (gone || !node.current) return made?.destroy();
        if (!made) return latest.current.onReady(null);
        session.current = made;
        made.mount(node.current, live);
        // The amount may have moved while the script loaded.
        if (amount.current !== first.current.amountPence) made.setAmount(amount.current);
      })
      .catch(() => {
        if (!gone) latest.current.onReady(null);
      });
    return () => {
      gone = true;
      session.current?.destroy();
      session.current = null;
    };
  }, [load]);

  useEffect(() => {
    if (!sheetOpen.current) session.current?.setAmount(start.amountPence);
  }, [start.amountPence]);

  return <div ref={node} className="ex-wallet-slot" data-testid="wallet-slot" />;
}
