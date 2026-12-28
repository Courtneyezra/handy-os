/**
 * Props of the Revision 15 founder screens (HAO-1755, part founder-screens). They follow the band
 * kit's obligation fields: subjects, accountable role, due, next action and closing evidence. The
 * screens read no data and write no setting: a later wiring part fills these from the screen contract.
 */

export interface BandWords {
  label: string;
  lead: string;
  accent: string;
  sub: string;
}

export type PowerId = 'quote-discount' | 'goodwill' | 'refund' | 'return-visit';

/** A power is off until the founder has given it a limit and a review date. */
export type PowerState = 'off' | 'on';

export interface MoneyPower {
  id: PowerId;
  name: string;
  /** What the limit covers, one line. */
  subjects: string;
  state: PowerState;
  /** What Handy does while the power is off, such as "Handy only suggests". */
  offWord: string;
  /** The limit once on, such as "£25 per incident, £200 a month". */
  limit?: string;
  accountable: string;
  /** The review date once on, otherwise the words that ask for one. */
  dueAt: string;
  nextAction: string;
  closureEvidence: string;
}

/** Turning one power on, drawn as today's previewed settings flow: the form fills, nothing is saved. */
export interface LimitPreview {
  powerId: PowerId;
  limitLabel: string;
  limit: string;
  reviewLabel: string;
  reviewOn: string;
  /** What the preview says it did and did not do. */
  result: string;
}

export interface UntouchedJob {
  ref: string;
  title: string;
  paidAt: string;
}

/** The share of paid jobs that reached paid with nobody touching them, and the jobs behind it. */
export interface UntouchedShare {
  /** Whole percent. */
  percent: number;
  period: string;
  jobs: readonly UntouchedJob[];
  /** Whether the jobs behind the number are open. */
  open: boolean;
  /** How many paid jobs a person did touch, kept out of the list. */
  touchedCount: number;
}

/**
 * One of Handy's private suggestions beside Ben's decision. While `benDecision` is null the
 * suggestion is not drawn: it shows only after Ben decides.
 */
export interface SuggestionRow {
  id: string;
  subject: string;
  handySuggested: string;
  benDecision: string | null;
}

export interface ControlsScreenProps {
  band: BandWords;
  powers: readonly MoneyPower[];
  /** Present while the founder is previewing a limit. */
  preview?: LimitPreview;
  untouched: UntouchedShare;
  suggestions: readonly SuggestionRow[];
  suggestionsNote: string;
}

export interface WeekFigure {
  label: string;
  value: string;
  note: string;
  /** Marks the figure that needs a look. */
  lit?: boolean;
}

export interface WeekScreenProps {
  band: BandWords;
  figures: readonly WeekFigure[];
  untouched: UntouchedShare;
  /** The summary of the money powers, with the link to Controls. */
  powersLine: string;
  powersLink: string;
}
