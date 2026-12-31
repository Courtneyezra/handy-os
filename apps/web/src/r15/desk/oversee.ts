/**
 * Oversee's reading of the screen-view contract: which filter an obligation falls under, and the
 * props the desk screens draw it with. The view arrives already checked by the API against the
 * viewer's role; nothing here reads a price, because the view holds none of a restricted role.
 */
import type { ScreenObligation, ScreenView } from '@handy-os/contracts';
import type { Acknowledgement, DeskObligation, Holder, ObligationState } from './types';

export const OVERSEE_FILTERS = ['all', 'needs', 'waiting', 'closed'] as const;
export type OverseeFilter = (typeof OVERSEE_FILTERS)[number];

export const OVERSEE_FILTER_LABELS: Record<OverseeFilter, string> = {
  all: 'All',
  needs: 'Needs a person',
  waiting: 'Waiting on others',
  closed: 'Closed',
};

const PEOPLE = ['owner', 'admin', 'operator'];

/**
 * Every obligation is in exactly one of three places: closed; open and waiting for a person (a
 * person or a seat of the desk holds it or must take it, and it is not paused or waiting); or
 * waiting on others, which is Handy, the rules, a customer or a handyman.
 */
export function overseeGroup(o: ScreenObligation): Exclude<OverseeFilter, 'all'> {
  if (o.state === 'closed') return 'closed';
  const held = !o.holder || o.holder.kind === 'party' || o.holder.id.startsWith('seat:');
  const stalled = o.state === 'waiting' || o.state === 'paused' || o.state === 'offline';
  return PEOPLE.includes(o.accountableRole) && held && !stalled ? 'needs' : 'waiting';
}

export const overseeCounts = (view: ScreenView): Record<OverseeFilter, number> => {
  const counts = { all: view.obligations.length, needs: 0, waiting: 0, closed: 0 };
  for (const o of view.obligations) counts[overseeGroup(o)] += 1;
  return counts;
};

export const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const SUBJECT_WORD = { job: 'Job', chat: 'Conversation', visit: 'Home visit' } as const;

export const stateOf = (state: ScreenObligation['state']): ObligationState =>
  state === 'closed'
    ? 'closed'
    : state === 'taken' || state === 'held'
      ? 'held'
      : state === 'waiting' || state === 'paused' || state === 'offline'
        ? 'waiting'
        : 'open';

export function holderOf(o: ScreenObligation): Holder {
  if (!o.holder) return null;
  if (o.holder.kind === 'party') return { name: 'A person at the desk' };
  const id = o.holder.id;
  if (id.startsWith('seat:')) return { name: `The ${id.slice(5).replace('_', '-')} seat` };
  if (id === 'rules') return { name: 'The rules' };
  return { name: `Handy · ${id.replace(/_/g, ' ')}` };
}

export function acknowledgementOf(o: ScreenObligation): Acknowledgement | undefined {
  if (o.acknowledgement.state === 'none') return undefined;
  return o.acknowledgement.state === 'pending'
    ? { status: 'awaiting' }
    : {
        status: 'recorded',
        ...(o.acknowledgement.at ? { at: WHEN.format(new Date(o.acknowledgement.at)) } : {}),
      };
}

/** The evidence that closed a commitment, in words, or what will close it. */
function closureOf(o: ScreenObligation): string {
  const resolved = /^card:[0-9a-f-]+:resolved:(\w+)$/.exec(o.closingEvidence ?? '');
  if (resolved) return `The card was resolved: ${resolved[1]!.replace(/_/g, ' ')}`;
  return o.nextAction?.id === 'call_back' ? 'The call is recorded on the card' : 'The card is resolved';
}

/** The obligations of a view as the desk's cards, in the order the API sent them, under one filter. */
export function overseeCards(view: ScreenView, filter: OverseeFilter): DeskObligation[] {
  return view.obligations.flatMap((o, index) => {
    if (filter !== 'all' && overseeGroup(o) !== filter) return [];
    const subject = view.subjects.find((s) => s.id === o.subjects[0]!.id)!;
    return [
      {
        id: `${subject.id}:${o.nextAction?.id ?? 'none'}:${index}`,
        kindLabel:
          SUBJECT_WORD[subject.kind === 'chat' ? 'chat' : subject.kind === 'visit' ? 'visit' : 'job'],
        title: subject.label,
        subjects: [subject.label],
        accountable: {
          name: o.accountableLabel ?? o.accountableRole,
          kind: PEOPLE.includes(o.accountableRole) ? 'person' : 'agent',
        },
        holder: holderOf(o),
        state: stateOf(o.state),
        dueAt: o.dueLabel ?? (o.dueAt ? WHEN.format(new Date(o.dueAt)) : 'No time set'),
        nextAction: o.nextAction?.label ?? 'Nothing next',
        closureEvidence: closureOf(o),
        acknowledgement: acknowledgementOf(o),
      },
    ];
  });
}
