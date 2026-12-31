/**
 * Props of the Revision 15 Desk screens (HAO-1755, part desk-operate-screens). They follow the band
 * kit's obligation fields (subjects, accountable role, due, next action, closing evidence) and add
 * the holder, the acknowledgement and the state. The screens read no data: a later wiring part fills
 * these from the screen contract.
 */

export type RoleKind = 'person' | 'agent';

export interface AccountableRole {
  /** Whose obligation it is, such as "Ben" or "Handy · money". */
  name: string;
  /** Operate lists only obligations whose role is a person. */
  kind: RoleKind;
  /** Who takes over if the holder does not acknowledge in time. */
  backup?: string;
}

/** Who has taken the obligation; `null` is a report nobody holds yet. */
export type Holder = { name: string; since?: string } | null;

export interface Acknowledgement {
  /** Waiting for the holder, or recorded. */
  status: 'awaiting' | 'recorded';
  /** The time by which the holder must acknowledge, or the backup is alerted. */
  deadline?: string;
  /** When it was recorded. */
  at?: string;
}

export type ObligationState = 'open' | 'held' | 'waiting' | 'closed';

export type Tone = 'ok' | 'bad' | 'warn' | 'none';

export interface Fact {
  text: string;
  tone: Tone;
}

export interface DeskAction {
  id: string;
  label: string;
  quiet?: boolean;
}

export interface DeskObligation {
  id: string;
  /** The eyebrow: what kind of thing it is. */
  kindLabel: string;
  title: string;
  /** One line under the title: where, who reported, when. */
  meta?: string;
  /** Words a person wrote, shown as a quotation. */
  quote?: string;
  subjects: readonly string[];
  accountable: AccountableRole;
  holder: Holder;
  state: ObligationState;
  dueAt: string;
  nextAction: string;
  closureEvidence: string;
  acknowledgement?: Acknowledgement;
  facts?: readonly Fact[];
  actions?: readonly DeskAction[];
  /** Handy's replies in this chat are paused while a person holds it. */
  handyPaused?: boolean;
  /** Handy's own suggestion stays hidden until the holder records a decision. */
  suggestionHidden?: boolean;
  note?: string;
}

export interface BandWords {
  label: string;
  lead: string;
  accent: string;
  sub: string;
}

export interface OperateTile {
  label: string;
  count: number;
  lit?: boolean;
}

export interface OperateScreenProps {
  band: BandWords;
  /** All obligations of the moment; the screen lists those whose role is a person. The first is the lead. */
  obligations: readonly DeskObligation[];
  tiles: readonly OperateTile[];
  /** What Handy did on its own, one line each. A live screen has no such record yet and leaves it out. */
  handyDid?: readonly string[];
  handyDidLink?: string;
  /** What stays on today's desk, where the live screen sends Ben for the kinds it does not cover. */
  elsewhere?: { text: string; href: string; link: string };
  /** What the lead card says when nothing needs a person. */
  emptyTitle?: string;
  /** Called with the obligation's id and the action's id when a button is pressed. */
  onAction?: (obligationId: string, actionId: string) => void;
  /** Shown instead of the buttons of the obligation it names, while Ben writes his decision. */
  decision?: { obligationId: string; busy: boolean; onSave: (note: string) => void; onCancel: () => void };
  /** A refusal from the last command, in words. */
  failure?: string;
}

export interface CaseSubject extends DeskObligation {
  /** The words on the state badge. */
  stateLabel: string;
}

export interface CaseMessage {
  id: string;
  at: string;
  who: string;
  text: string;
  /** The id of the subject the message is filed under. */
  subjectId: string;
}

export interface CaseScreenProps {
  band: BandWords;
  subjects: readonly CaseSubject[];
  messages: readonly CaseMessage[];
}
