/**
 * The device wallet as the page sees it: a button the provider draws, a sheet the phone draws, and
 * a handful of moments the page answers. The provider's script is behind this seam
 * (`stripeWallet.ts`), so the page never names it and a test can stand in for it.
 *
 * The page hands the wallet amounts the API gave it and nothing else. The payment is created by the
 * API when the customer approves the sheet, for the amount the API holds, and the page refuses to
 * confirm one whose amount is not the one the sheet showed.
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

/** The billing address the wallet gave with a payment: only ever a suggestion for where the job is. */
export interface WalletBillingAddress {
  wallet: WalletKind;
  line1: string;
  line2?: string;
  town: string;
  postcode: string;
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
  onPaid(billing: WalletBillingAddress | null): void;
  /** The provider could not take the payment: its own words for why, when it gave any. */
  onFailed(message: string | null): void;
}

/** One wallet button on the page, from mounting to leaving. */
export interface WalletSession {
  mount(node: HTMLElement, handlers: WalletHandlers): void;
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

/** Load the provider's script and prepare a wallet button. Null when the script cannot be loaded. */
export type WalletLoader = (start: WalletStart) => Promise<WalletSession | null>;
