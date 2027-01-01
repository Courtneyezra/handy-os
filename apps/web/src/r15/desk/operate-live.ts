/**
 * Operate's reading of the live view: the props the reused Operate screen is drawn with. The view
 * arrives checked by the API; nothing here reads a price or a customer's words.
 */
import type { OperateItem, OperateView } from '@handy-os/contracts';
import { acknowledgementOf, holderOf, stateOf, WHEN } from './oversee';
import type { BandWords, DeskObligation, OperateScreenProps } from './types';

export const OPERATE_BAND: BandWords = {
  label: 'Desk · Operate',
  lead: 'What needs a person,',
  accent: 'and nothing else.',
  sub: 'Take it, hand it on, or record your decision. Everything else Handy carries on with.',
};

const KIND_WORD = { complaint: 'Complaint', escalation: 'Needs a person', held: 'Call a prospect' } as const;
const REASON_WORD: Record<string, string> = {
  complaint: 'a complaint about us',
  legal: 'a legal question or threat',
  safety: 'a safety matter',
  urgent: 'an urgent job',
  outreach_call_ready: 'a prospect asked to be called',
};

function obligationOf(item: OperateItem, view: OperateView): DeskObligation {
  const o = item.obligation;
  const subject = view.subjects.find((s) => s.id === o.subjects[0]!.id)!;
  const why = REASON_WORD[item.reason] ?? item.reason.replace(/_/g, ' ');
  return {
    id: item.commitmentId,
    kindLabel: KIND_WORD[item.kind],
    title: subject.label,
    subjects: [subject.label],
    accountable: { name: o.accountableLabel ?? o.accountableRole, kind: 'person' },
    holder: holderOf(o),
    state: stateOf(o.state),
    dueAt: o.dueLabel ?? (o.dueAt ? WHEN.format(new Date(o.dueAt)) : 'No time set'),
    nextAction: item.callGuidance ?? o.nextAction?.label ?? 'Nothing next',
    closureEvidence: 'The card is resolved with your decision',
    acknowledgement: acknowledgementOf(o),
    handyPaused: item.handyPaused,
    suggestionHidden: item.suggestionHidden,
    note: `Why it is yours: ${why}, rule ${item.rule} of the desk rulebook.`,
    actions: item.actions.map((a) => ({ id: a.id, label: a.label, quiet: a.id === 'hand_on' })),
  };
}

/** `open` names the item the reader was sent to: it comes first, so it opens even behind a complaint. */
export function operateProps(
  view: OperateView,
  open?: string | null,
): Pick<OperateScreenProps, 'band' | 'obligations' | 'tiles' | 'elsewhere' | 'emptyTitle'> {
  return {
    band: OPERATE_BAND,
    obligations: [...view.items]
      .sort((a, b) => Number(b.commitmentId === open) - Number(a.commitmentId === open))
      .map((item) => obligationOf(item, view)),
    tiles: [
      { label: 'Needs you', count: view.items.length, lit: true },
      { label: 'On today’s desk', count: view.onTodaysDesk },
      { label: 'Routine, not on your list', count: view.routineReachedBen, lit: true },
      { label: 'Closed in the last day', count: view.closedToday },
    ],
    elsewhere: {
      text: 'Cards of kinds Operate does not decide yet stay there until it does.',
      href: '/desk',
      link: 'Open today’s desk ›',
    },
    emptyTitle: 'Nothing needs a person right now',
  };
}
