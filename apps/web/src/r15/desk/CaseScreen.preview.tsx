/** Invented values for every moment of the one-chat-two-jobs case screen (HAO-1755). No data is read. */
import { CaseScreen } from './CaseScreen';
import type { CaseMessage, CaseScreenProps, CaseSubject } from './types';

const tap = (arrived: boolean): CaseSubject => ({
  id: 'tap',
  kindLabel: 'Quote · tap repair',
  title: 'Leaking kitchen tap',
  subjects: ['Test Customer', 'Leaking kitchen tap'],
  accountable: { name: 'Handy', kind: 'agent' },
  holder: { name: 'Handy' },
  state: arrived ? 'closed' : 'waiting',
  stateLabel: arrived ? 'Quote sent' : 'Waiting for photo',
  dueAt: arrived ? 'Promise kept at 15:10' : 'Update promised by 16:00',
  nextAction: arrived
    ? 'Wait for the customer’s reply. They asked not to be chased.'
    : 'Remind the customer about the photo at 14:30',
  closureEvidence: 'Quote delivered to the customer',
  facts: arrived
    ? [
        { text: 'Photo 15:02', tone: 'ok' },
        { text: 'Reminder cancelled', tone: 'ok' },
        { text: 'No more chasing', tone: 'ok' },
      ]
    : undefined,
});

const door: CaseSubject = {
  id: 'door',
  kindLabel: 'Booking · door repair',
  title: 'Sticking back door',
  subjects: ['Test Customer', 'Sticking back door'],
  accountable: { name: 'Handy', kind: 'agent' },
  holder: { name: 'Handy · Priya is the handyman' },
  state: 'waiting',
  stateLabel: 'Booked Fri 10:00',
  dueAt: 'Customer picks a new day by Thu 18:00',
  nextAction: 'Monday 10:00 is offered on the day picker. Friday stays booked until the customer confirms.',
  closureEvidence: 'The customer confirms a day on the picker',
};

const early: CaseMessage[] = [
  { id: 'm1', at: '09:02', who: 'Customer', text: 'Can you quote for a leaking tap?', subjectId: 'tap' },
  {
    id: 'm2',
    at: '09:03',
    who: 'Handy',
    text: 'Happy to. Could you send a photo of the tap from the front?',
    subjectId: 'tap',
  },
  {
    id: 'm3',
    at: '14:00',
    who: 'Customer',
    text: 'Can you move Friday’s door repair to Monday?',
    subjectId: 'door',
  },
  {
    id: 'm4',
    at: '14:01',
    who: 'Handy',
    text: 'We can do Monday at 10. Friday stays booked until you pick on this link.',
    subjectId: 'door',
  },
];

const late: CaseMessage[] = [
  { id: 'm5', at: '15:02', who: 'Customer', text: '[photo] Here’s the tap.', subjectId: 'tap' },
  { id: 'm6', at: '15:10', who: 'Handy', text: 'Thanks, your tap repair quote is ready.', subjectId: 'tap' },
  {
    id: 'm7',
    at: '15:15',
    who: 'Customer',
    text: 'Thanks. Please don’t chase me about the quote.',
    subjectId: 'tap',
  },
];

export interface PreviewMoment {
  id: string;
  label: string;
  props: CaseScreenProps;
}

export const moments: readonly PreviewMoment[] = [
  {
    id: 'waiting',
    label: 'Fri 14:01 · waiting for the photo',
    props: {
      band: {
        label: 'One chat · two jobs',
        lead: 'Test Customer has 2 jobs open.',
        accent: 'Nothing is late.',
        sub: 'Handy files each message under its job. Each job keeps its own owner, due time and proof.',
      },
      subjects: [tap(false), door],
      messages: early,
    },
  },
  {
    id: 'arrived',
    label: 'Fri 15:15 · photo arrived, quote sent',
    props: {
      band: {
        label: 'One chat · two jobs',
        lead: 'The tap job is done.',
        accent: 'Friday stays booked.',
        sub: 'The door job waits for the customer to confirm Monday on the day picker.',
      },
      subjects: [tap(true), door],
      messages: [...early, ...late],
    },
  },
];

export const screen = 'desk-case';

export function Preview({ moment }: { moment: string }) {
  const found = moments.find((m) => m.id === moment) ?? moments[0]!;
  return <CaseScreen {...found.props} />;
}

export default Preview;
