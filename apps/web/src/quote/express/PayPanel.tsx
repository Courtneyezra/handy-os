/**
 * Paying in place, for a booking sheet that has one amount to take: the device wallet's own button
 * first where the phone has one, then the card typed into the provider's fields, then Pay. She never
 * leaves the page. The handyman's booking sheet and the older quote page pay through it; Handy AI's
 * sheet lays the same pieces out round its own price (`ReviewSheet`).
 *
 * `begin` asks the API to hold the date and start the one payment (the same for the card and the
 * wallet); the provider confirms it here, the bank's check shown over the page where it asks; and
 * only the provider's webhook books the visit, which the page then waits for (`onPaid`). A declined
 * card is said here, and she can try again on the same payment.
 */
import { QUOTE_CHECKOUT_REFUSALS, type QuoteCheckoutStarted } from '@handy-os/contracts';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { CardFields, usePaySession, WalletButton } from './WalletButton';
import type {
  WalletApproval,
  WalletHandlers,
  WalletKind,
  WalletLineItem,
  WalletLoader,
  WalletStart,
} from './wallet';

/** Off the sheet but still laid out: the provider's button mounts before the page can use it. */
export const PARKED = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  opacity: 0,
  pointerEvents: 'none',
} as const;

export const CARD_INCOMPLETE = 'Please check your card details.';
export const PAYMENTS_UNAVAILABLE =
  'We can’t take payment just now. Please try again in a moment, or message us and we’ll help.';
export const PRICE_MOVED =
  'The price changed while you were paying, so we stopped. Please check it and book again.';

/** A refusal by the card or the bank, as she reads it: what the provider said, and that she can try again. */
export function declinedWords(message: string | null): string {
  return `${message ?? 'Your payment didn’t go through.'} Nothing was taken. Please try again, or use another card.`;
}

/** Whether an error is one of the API's worded refusals to start a booking. */
export function isCheckoutRefusal(error: unknown): error is QuoteFailure {
  return (
    error instanceof QuoteFailure &&
    error.status >= 400 &&
    error.status < 500 &&
    QUOTE_CHECKOUT_REFUSALS.some((code) => code === error.code)
  );
}

/**
 * Start a booking's payment. A payment still under way for another choice (she changed it after a
 * declined card) is withdrawn first, so the one she is paying for now is the one that is taken.
 */
export async function beginAfresh<T>(client: QuoteClient, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof QuoteFailure) || error.code !== 'payment_in_progress') throw error;
    await client.cancel();
    return ask();
  }
}

/** Where the provider sends her back after a bank's check that leaves the page: this quote, paid. */
export const returnUrlHere = () => `${window.location.href.split('?')[0]}?paid=1`;

export function PayPanel({
  load,
  publishableKey,
  amountPence,
  lineItems,
  theme = 'dark',
  payLabel,
  begin,
  refusal,
  onPaid,
  onUnknown,
}: {
  load: WalletLoader | undefined;
  /** The provider's public key, from the page; absent when no payment can be taken. */
  publishableKey: string | null;
  /** What is taken today, as the API gave it. */
  amountPence: number;
  /** The wallet sheet's rows: they add up to `amountPence`. */
  lineItems: WalletLineItem[];
  theme?: 'dark' | 'light';
  /** The words on Pay, with the amount. */
  payLabel: string;
  /** Hold the date and start the one payment. Throws the API's refusal as a `QuoteFailure`. */
  begin: () => Promise<QuoteCheckoutStarted>;
  /** The words for a refusal of `begin`, or null to say nothing (the page shows it already). */
  refusal: (error: QuoteFailure) => string | null;
  /** The provider took it: wait for the booking. */
  onPaid: () => void;
  /** It is not known how it ended: the page checks. */
  onUnknown: () => void;
}) {
  const start: WalletStart | null = publishableKey
    ? { publishableKey, amountPence, visitDays: false, theme }
    : null;
  const { session, failed } = usePaySession(load, start);
  const [walletKind, setWalletKind] = useState<WalletKind | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const shown = useRef({ amountPence, lineItems });
  shown.current = { amountPence, lineItems };
  useEffect(() => setProblem(null), [amountPence]);

  // The same start for the card and the wallet: the payment is for what she was shown, or it is not
  // confirmed at all.
  const approve = async (amount: number): Promise<WalletApproval> => {
    try {
      const started = await begin();
      if (started.amountPence !== amount) {
        setProblem(PRICE_MOVED);
        return { kind: 'refused-and-explained' };
      }
      return { kind: 'started', clientSecret: started.clientSecret, returnUrl: returnUrlHere() };
    } catch (error) {
      // Nothing was confirmed, so nothing was taken: the API's refusal, or its failure, is said here.
      if (error instanceof QuoteFailure) {
        setProblem(error.status === 503 ? PAYMENTS_UNAVAILABLE : refusal(error));
        return { kind: 'refused-and-explained' };
      }
      return { kind: 'unhandled' };
    }
  };

  const walletAmount = useRef(amountPence);
  const handlers: WalletHandlers = {
    onReady: setWalletKind,
    onClick: () => {
      if (paying) return null;
      setProblem(null);
      walletAmount.current = shown.current.amountPence;
      return { lineItems: shown.current.lineItems };
    },
    onVisitDayChange: () => null,
    onCancel: () => undefined,
    onApprove: () => approve(walletAmount.current),
    onPaid,
    onFailed: (message, declined) => (declined ? setProblem(declinedWords(message)) : onUnknown()),
  };

  const payByCard = async () => {
    if (!session || paying) return;
    setProblem(null);
    setPaying(true);
    const outcome = await session.payByCard(() => approve(amountPence));
    setPaying(false);
    if (outcome.kind === 'paid' || outcome.kind === 'processing') return onPaid();
    if (outcome.kind === 'declined') return setProblem(declinedWords(outcome.message));
    if (outcome.kind === 'incomplete') return setProblem(outcome.message ?? CARD_INCOMPLETE);
    if (outcome.kind === 'unhandled') onUnknown();
  };

  const unavailable = !start || failed;
  return (
    <div className="ex-pay-panel" aria-label="Pay" role="group">
      {start && (
        <div style={walletKind ? undefined : PARKED}>
          <WalletButton session={session} start={start} handlers={handlers} />
        </div>
      )}
      {walletKind && cardReady && (
        <p className="ex-pay-or" aria-hidden="true">
          <span>or pay by card</span>
        </p>
      )}
      {!unavailable && (
        <CardFields
          session={session}
          handlers={{ onReady: () => setCardReady(true), onChange: () => setProblem(null) }}
        />
      )}
      {(problem || unavailable) && (
        <p className="ex-bar-alert" role="alert">
          {problem ?? PAYMENTS_UNAVAILABLE}
        </p>
      )}
      <button
        type="button"
        className="ex-book pk-review-pay"
        disabled={unavailable || !cardReady || paying}
        onClick={() => void payByCard()}
      >
        {paying ? 'Paying…' : payLabel}
        <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </div>
  );
}
