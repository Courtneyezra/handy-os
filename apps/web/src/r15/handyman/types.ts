import type { ReactNode } from 'react';
/**
 * Props of the Revision 15 handyman screens (HAO-1755, part handyman-screens). They follow the band
 * kit's obligation fields (subjects, accountable role, due, next action, closing evidence). The
 * handyman's screens carry no price, total or customer pay: the type has no field for one, and the
 * payer's page is the only place a price is drawn. The screens read no data; a later wiring part
 * fills these from the screen contract.
 */
import type { HeadlineProps, Obligation } from '@handy-os/ui';
import type { ReactNode } from 'react';

export type { Obligation };

export const HANDYMAN_TABS = ['Feed', 'Work', 'Today', 'Messages', 'Me'] as const;

export type Tone = 'ok' | 'warn' | 'bad' | 'none';

export interface Chip {
  text: string;
  tone: Tone;
}

export interface Action {
  id: string;
  label: string;
  quiet?: boolean;
}

/** One visit of the day, with the obligation it carries. */
export interface Visit extends Obligation {
  id: string;
  /** Arrival slot, such as "10:30 to 12:30". */
  slot: string;
  title: string;
  area: string;
  status: 'next' | 'on-site' | 'later' | 'done';
  chips: readonly Chip[];
  actions: readonly Action[];
}

export interface WaitingOnYou {
  id: string;
  title: string;
  line: string;
}

export interface TodayScreenProps {
  band: HeadlineProps;
  visits: readonly Visit[];
  waiting: readonly WaitingOnYou[];
  /** Said when nothing is booked. */
  emptyNote?: string;
}

/** Where one line of the scope stands. */
export type ScopeStatus = 'agreed' | 'proposed' | 'waiting' | 'approved' | 'declined' | 'pending-send';

export interface ScopeItem {
  id: string;
  title: string;
  /** What it covers, in words. Never an amount. */
  detail?: string;
  /** Time on site, such as "About 1 hr". Not money. */
  time?: string;
  status: ScopeStatus;
  /** True for a line the revision changed or added; false for agreed work that carries on. */
  changed: boolean;
}

export type CamStage =
  | 'record'
  | 'read'
  | 'waiting'
  | 'approved'
  | 'declined'
  | 'no-signal'
  | 'checked'
  // Live finds only: Handy is reading it, or asks him first.
  | 'pricing'
  | 'asking';

export interface Recording {
  /** Elapsed, such as "0:18". */
  elapsed: string;
  live: boolean;
}

export interface HandyCamProps {
  band: HeadlineProps;
  stage: CamStage;
  signal: 'ok' | 'none';
  /** Present while recording, or once recorded. */
  recording?: Recording;
  /** Handy's read of the note, shown for the handyman to confirm. */
  read?: { heard: string; made: string };
  /** The scope as it stands, agreed lines first. */
  scope: { version: number; items: readonly ScopeItem[] };
  /** A draft held on the phone while there was no signal. */
  draft?: { savedAt: string; checkedAgainst?: number; changedSince?: string };
  obligation: Obligation;
  note?: string;
  actions: readonly Action[];
  /** Handy's questions while it waits for his answers; the live screen puts the answer form after them. */
  questions?: readonly string[];
}

/** What the live HandyCam adds to the drawn screen: its buttons act, and it sits inside the app's own bar. */
export interface HandyCamLive {
  onAction: (id: string) => void;
  /** An action is under way: the buttons wait. */
  busy?: boolean;
  /** Drawn after Handy's read: the answer form, or the recorder for "Record again". */
  children?: ReactNode;
}

export type FoundStepStatus = 'done' | 'current' | 'next';

export interface FoundStep {
  id: string;
  label: string;
  status: FoundStepStatus;
}

export interface FoundWorkProps {
  band: HeadlineProps;
  stage: 'film' | 'asked' | 'waiting' | 'approved' | 'declined' | 'no-signal';
  steps: readonly FoundStep[];
  /** What he filmed or wrote, as he gave it. */
  given?: { video?: string; words?: string; photos?: number };
  /** Handy's question to him, and his answer if he has one. */
  question?: { text: string; answer?: string };
  scope: { version: number; items: readonly ScopeItem[] };
  draft?: { savedAt: string };
  obligation: Obligation;
  note?: string;
  actions: readonly Action[];
}

/** One line of the payer's page. The page shows the lines and the new total. */
export interface PayerLine {
  id: string;
  title: string;
  detail?: string;
  /** A formatted amount, such as "£84.00". */
  price: string;
  kind: 'agreed' | 'new' | 'changed' | 'removed';
}

export interface PayerApprovalProps {
  /** The customer's greeting and the job it is about, in the customer's own words. */
  heading: string;
  intro: string;
  lines: readonly PayerLine[];
  /** The total after the change, and the one before it. */
  newTotal: string;
  previousTotal: string;
  outcome: 'ask' | 'approved' | 'declined';
  /** Who looks after the job, shown as a name; no mention of how the price was reached. */
  contact: string;
  /**
   * What the quote link adds to draw its extra-work section as this page. All optional: without them
   * the page is the static screen the preview host shows.
   */
  live?: {
    /** The section's accessible name; the page is drawn as a section, never a second main. */
    label: string;
    onApprove: () => void;
    onDecline: () => void;
    /** An answer is being sent: both buttons wait. */
    busy: boolean;
    /** Approving cannot be done as things stand; declining still can. */
    approveBlocked?: boolean;
    approveLabel: string;
    declineLabel: string;
    /** The handyman's video of the work, drawn under the greeting. */
    media?: ReactNode;
    /** Fixed price, VAT, deposit and balance, drawn between the total and the buttons. */
    notes?: ReactNode;
    /** Drawn under the buttons: a question link, or an error. */
    after?: ReactNode;
  };
}
