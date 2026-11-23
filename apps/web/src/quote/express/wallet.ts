/**
 * Paying on the page, as the page sees it: the device wallet (a button the provider draws, a sheet
 * the phone draws, and a handful of moments the page answers) and the card typed into the
 * provider's own fields, beneath it. She never leaves the page. The provider's script is behind this
 * seam (`stripeWallet.ts`), so the page never names it and a test can stand in for it.
 *
 * Both are one payment per booking attempt, the same on the server. The page hands the provider
 * amounts the API gave it and nothing else. The payment is created by the API when she approves the
 * wallet sheet or presses Pay, for the amount the API holds, and the page refuses to confirm one
 * whose amount is not the one she was shown. Only the provider's webhook books the visit.
 */
import type { QuoteWalletKind } from '@handy-os/contracts';

export type WalletKind = Exclude<QuoteWalletKind, 'card'>;

/** A row of the wallet sheet: a label and a signed amount in pence. */
export interface WalletLineItem {
  name: string;
  amount: number;
}

/** A visit the wallet sheet offers in its delivery options: only when the business has switched that on. */
export interface WalletVisitDay {
  id: string;
  /** The day, and its price in words: the wallet's own amount column is for a delivery charge. */
  displayName: string;
  detail: string;
}

/** What the sheet shows when it opens. */
export interface WalletSheet {
  lineItems: WalletLineItem[];
  visitDays?: WalletVisitDay[];
}

export type WalletApproval =
  | { kind: 'started'; clientSecret: string; returnUrl: string }
  | { kind: 'refused-and-explained' }
  | { kind: 'unhandled' };

export interface WalletHandlers {
  /** The button is ready: which wallet this device has, or null when it has none. */
  onReady(kind: WalletKind | null): void;
  /**
   * The button was tapped. Answered at once from what the page already holds (the provider allows
   * a second): the sheet to show, or null to keep it shut.
   */
  onClick(kind: WalletKind): WalletSheet | null;
  /** The customer picked another visit in the sheet: its amount today and its rows, or null to refuse it. */
  onVisitDayChange(id: string): { amountPence: number; lineItems: WalletLineItem[] } | null;
  /** The sheet was closed without paying. */
  onCancel(): void;
  /**
   * The customer approved the sheet: hold the date and start the payment. Answers the provider's
   * secret for it in an explicit approval outcome.
   */
  onApprove(visitDayId: string | undefined): Promise<WalletApproval>;
  /** The provider confirmed the payment. The booking is the API's to confirm. */
  onPaid(): void;
  /**
   * The provider could not take the payment. `declined` when the card or the bank refused it, in
   * the provider's own words: the payment still stands and she may try again. Otherwise it is not
   * known how it ended.
   */
  onFailed(message: string | null, declined?: boolean): void;
}

/** The card fields, as the page hears from them. */
export interface CardHandlers {
  /** The fields are drawn and can be typed into. */
  onReady(): void;
  /** Whether what is typed is a whole card the provider would try. */
  onChange(complete: boolean): void;
}

/** How paying by card ended, in the page's words. */
export type CardOutcome =
  /** The provider took it, after the bank's check where the bank asked for one. */
  | { kind: 'paid' }
  /** The provider has it and the bank is still confirming: the booking waits on the webhook. */
  | { kind: 'processing' }
  /** The card or the bank refused it, or the bank's check failed: the payment stands, try again. */
  | { kind: 'declined'; message: string | null }
  /** What is typed is not a card yet: nothing was started. */
  | { kind: 'incomplete'; message: string | null }
  /** The API would not start it, and the page has said why. */
  | { kind: 'refused-and-explained' }
  /** Something went wrong that the page cannot name: it is not known whether money was taken. */
  | { kind: 'unhandled' };

/** Paying on the page for one sheet, from opening to closing: the wallet button and the card fields. */
export interface WalletSession {
  mount(node: HTMLElement, handlers: WalletHandlers): void;
  /** Draw the card fields in `node`. */
  mountCard(node: HTMLElement, handlers: CardHandlers): void;
  /**
   * Pay by the card typed in: check it, then start the payment (`start`, the API holding the date),
   * then confirm it with the provider, the bank's check (3-D Secure) shown in place where it asks.
   */
  payByCard(start: () => Promise<WalletApproval>): Promise<CardOutcome>;
  /** The amount due today changed: the sheet must open on the new one. */
  setAmount(amountPence: number): void;
  destroy(): void;
}

export interface WalletStart {
  publishableKey: string;
  amountPence: number;
  /** Offer the visit day in the sheet's delivery options, which makes the wallet ask for an address. */
  visitDays: boolean;
  theme: 'dark' | 'light';
}

/** Load the provider's script and prepare the wallet and the card fields. Null when it cannot be loaded. */
export type WalletLoader = (start: WalletStart) => Promise<WalletSession | null>;
