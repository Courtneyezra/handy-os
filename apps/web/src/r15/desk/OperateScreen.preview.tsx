/** Invented values for every moment of Desk Operate (HAO-1755). No data is read. */
import { OperateScreen } from './OperateScreen';
import type { DeskObligation, OperateScreenProps } from './types';

const ben = { name: 'Ben', kind: 'person', backup: 'Sam' } as const;

const nightReport: DeskObligation = {
  id: 'night-report',
  kindLabel: 'Urgent',
  title: 'Water through the kitchen ceiling',
  meta: 'Flat 3, 12 Example Rise · tenant reported 22:00 · landlord on the plan',
  subjects: ['Flat 3, 12 Example Rise', 'Test Tenant'],
  accountable: ben,
  holder: null,
  state: 'open',
  dueAt: 'Accept by 22:31, or Sam is alerted',
  nextAction: 'Accept the report, or pass it to Sam',
  closureEvidence: 'A qualified person’s outcome. A visit ending does not close it.',
  acknowledgement: { status: 'awaiting', deadline: '22:31' },
  facts: [
    { text: '2 on-call offers ran out', tone: 'bad' },
    { text: 'No visit booked', tone: 'none' },
    { text: 'Open 2 min', tone: 'warn' },
  ],
  actions: [
    { id: 'accept', label: 'Accept the report' },
    { id: 'pass', label: 'Pass to Sam', quiet: true },
  ],
};

const heldReport: DeskObligation = {
  ...nightReport,
  holder: { name: 'Ben', since: '22:14' },
  state: 'held',
  dueAt: 'Next update to the tenant by 22:45',
  nextAction: 'Book a make-safe visit, or record the advice given',
  acknowledgement: { status: 'recorded', at: '22:14' },
  facts: [
    { text: 'You accepted 22:14', tone: 'ok' },
    { text: 'Tenant told how to turn off the water', tone: 'ok' },
    { text: 'Open 14 min', tone: 'warn' },
  ],
  actions: [
    { id: 'book', label: 'Book make-safe visit' },
    { id: 'outcome', label: 'Record outcome', quiet: true },
  ],
};

const visitEnded: DeskObligation = {
  ...heldReport,
  dueAt: 'Record the outcome by 00:10',
  nextAction: 'Record what the visit found and who confirmed it is safe',
  facts: [
    { text: 'Make-safe visit ended 23:40', tone: 'ok' },
    { text: 'Still open: no outcome recorded', tone: 'warn' },
  ],
  actions: [{ id: 'outcome', label: 'Record outcome' }],
};

const complaint: DeskObligation = {
  id: 'complaint',
  kindLabel: 'Complaint',
  title: 'Marks by the TV bracket after a visit',
  meta: 'Test Customer · 27 Example Road · asked for a person at 12:50',
  quote: 'There are marks by the TV bracket. I’d like to speak to someone before you send anyone back.',
  subjects: ['Test Customer', '27 Example Road'],
  accountable: { name: 'Ben', kind: 'person' },
  holder: { name: 'Ben', since: '12:52' },
  state: 'held',
  dueAt: 'Reply by 13:20',
  nextAction: 'Ask when to call',
  closureEvidence: 'Your recorded decision, then the customer’s reply',
  acknowledgement: { status: 'recorded', at: '12:52' },
  handyPaused: true,
  suggestionHidden: true,
  note: 'Reminders in this chat are held.',
  facts: [
    { text: 'Job sheet', tone: 'ok' },
    { text: 'Customer’s photo', tone: 'ok' },
    { text: 'No photo from before', tone: 'none' },
  ],
  actions: [
    { id: 'decide', label: 'Record decision' },
    { id: 'back', label: 'Hand back to Handy', quiet: true },
  ],
};

const queuedComplaint: DeskObligation = {
  ...complaint,
  title: 'Asked for a person about marks after a visit',
  holder: null,
  state: 'open',
  acknowledgement: undefined,
  handyPaused: false,
  suggestionHidden: false,
  note: undefined,
  actions: undefined,
};

const closedReport: DeskObligation = {
  ...nightReport,
  title: 'Night report closed: Ben recorded the outcome at 23:52',
  holder: { name: 'Ben', since: '22:14' },
  state: 'closed',
};

/** Owned by Handy, so Operate never lists it. */
const handyMoney: DeskObligation = {
  id: 'refund-match',
  kindLabel: 'Money',
  title: 'Match the refund to the payment',
  subjects: ['Test Customer'],
  accountable: { name: 'Handy · money', kind: 'agent' },
  holder: null,
  state: 'waiting',
  dueAt: 'Today',
  nextAction: 'Wait for the provider',
  closureEvidence: 'Provider confirms the refund',
};

const handyDid = [
  '6 quotes sent, 4 paid',
  '2 visits moved with the customer’s yes',
  '1 guarantee return booked',
];

const base = {
  handyDid,
  handyDidLink: 'See all 14 in Oversee ›',
} as const;

export interface PreviewMoment {
  id: string;
  label: string;
  props: OperateScreenProps;
}

export const moments: readonly PreviewMoment[] = [
  {
    id: 'open',
    label: '22:02 · night report open',
    props: {
      ...base,
      band: {
        label: 'Wed 22:02 · Night duty · Ben, Sam as backup',
        lead: '2 things',
        accent: 'need you.',
        sub: 'Handy is running 14 jobs on its own. A night report and a complaint are yours.',
      },
      obligations: [nightReport, handyMoney, queuedComplaint],
      tiles: [
        { label: 'Urgent', count: 1, lit: true },
        { label: 'Complaint', count: 1, lit: true },
        { label: 'Today', count: 3 },
      ],
    },
  },
  {
    id: 'taken',
    label: '22:14 · Ben accepted it',
    props: {
      ...base,
      band: {
        label: 'Wed 22:14 · Night duty · Ben, Sam as backup',
        lead: 'You hold',
        accent: 'the night report.',
        sub: 'It stays yours until a qualified outcome is recorded. The complaint is next.',
      },
      obligations: [heldReport, handyMoney, queuedComplaint],
      tiles: [
        { label: 'Urgent', count: 1, lit: true },
        { label: 'Complaint', count: 1, lit: true },
        { label: 'Today', count: 3 },
      ],
    },
  },
  {
    id: 'visit-ended',
    label: '23:40 · the visit ended, the report stays open',
    props: {
      ...base,
      band: {
        label: 'Wed 23:40 · Night duty · Ben, Sam as backup',
        lead: 'The visit ended.',
        accent: 'The report is still yours.',
        sub: 'A visit ending never closes an urgent report. Record the outcome to close it.',
      },
      obligations: [visitEnded, handyMoney, queuedComplaint],
      tiles: [
        { label: 'Urgent', count: 1, lit: true },
        { label: 'Complaint', count: 1, lit: true },
        { label: 'Today', count: 3 },
      ],
    },
  },
  {
    id: 'held',
    label: '12:52 · Ben holds the complaint chat',
    props: {
      ...base,
      band: {
        label: 'Thu 12:52 · since 8am',
        lead: '1 thing',
        accent: 'needs you.',
        sub: 'You hold this chat. Handy’s replies there are paused; every other job carries on.',
      },
      obligations: [complaint, closedReport, handyMoney],
      tiles: [
        { label: 'Urgent', count: 0, lit: true },
        { label: 'Complaint', count: 1, lit: true },
        { label: 'Today', count: 3 },
      ],
    },
  },
];

export const screen = 'desk-operate';

export function Preview({ moment }: { moment: string }) {
  const found = moments.find((m) => m.id === moment) ?? moments[0]!;
  return <OperateScreen {...found.props} />;
}

export default Preview;
