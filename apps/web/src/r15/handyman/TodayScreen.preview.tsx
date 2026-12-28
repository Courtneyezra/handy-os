/** Invented values for every moment of the handyman's Today (HAO-1755). No data is read. */
import type { ScreenPreview } from './previewShape';
import { TodayScreen } from './TodayScreen';
import type { TodayScreenProps, Visit } from './types';

const next: Visit = {
  id: 'v1',
  slot: '10:30 to 12:30',
  title: 'Basin tap and bath seal',
  area: '27 Example Road, Testville',
  status: 'next',
  subjects: ['Test Customer', '27 Example Road'],
  accountableRole: 'You, on site',
  dueAt: 'Arrive between 10:30 and 12:30',
  nextAction: 'Tap I’m here when you arrive',
  closureEvidence: 'Your after photos, and the customer’s yes',
  chips: [
    { text: 'Materials in the van', tone: 'ok' },
    { text: 'Customer told you are coming', tone: 'ok' },
  ],
  actions: [
    { id: 'omw', label: 'On my way' },
    { id: 'sheet', label: 'Job sheet', quiet: true },
  ],
};

const later: Visit = {
  id: 'v2',
  slot: '14:00 to 16:00',
  title: 'Hang two shelves',
  area: '4 Sample Close, Testville',
  status: 'later',
  subjects: ['Test Tenant'],
  accountableRole: 'You, on site',
  chips: [],
  actions: [],
};

const done: Visit = {
  ...later,
  id: 'v0',
  slot: '08:00 to 10:00',
  title: 'Replace a door handle',
  status: 'done',
};

export const moments: { id: string; label: string; props: TodayScreenProps }[] = [
  {
    id: 'busy',
    label: 'Morning · two visits ahead',
    props: {
      band: {
        label: 'Today',
        lead: 'Two visits today.',
        accent: 'Next at 10:30.',
        sub: 'Tap I’m here when you arrive.',
      },
      visits: [next, later],
      waiting: [],
    },
  },
  {
    id: 'on-site',
    label: 'On site · extra work waiting on the customer',
    props: {
      band: {
        label: 'Today',
        lead: 'You are on site.',
        accent: 'One change waits.',
        sub: 'Agreed work carries on while the customer answers.',
      },
      visits: [
        {
          ...next,
          status: 'on-site',
          nextAction: 'Carry on with the agreed work. Open HandyCam for anything new',
          chips: [
            { text: 'Arrived 10:34', tone: 'ok' },
            { text: 'One change waits for the customer', tone: 'warn' },
          ],
          actions: [
            { id: 'cam', label: 'Open HandyCam' },
            { id: 'done', label: 'Finish the visit', quiet: true },
          ],
        },
        later,
      ],
      waiting: [
        {
          id: 'w1',
          title: 'Rotten floor panel and isolating valve',
          line: 'Sent 10:52. Waiting for the customer.',
        },
      ],
    },
  },
  {
    id: 'done',
    label: 'Afternoon · day finished',
    props: {
      band: {
        label: 'Today',
        lead: 'Day finished.',
        accent: 'Two visits done.',
        sub: 'Handy checks the work before it is closed.',
      },
      visits: [done, { ...later, status: 'done' }],
      waiting: [],
    },
  },
  {
    id: 'quiet',
    label: 'Nothing booked',
    props: {
      band: {
        label: 'Today',
        lead: 'Nothing booked.',
        accent: 'Check the Feed.',
        sub: 'New jobs appear there first.',
      },
      visits: [],
      waiting: [],
      emptyNote: 'You have no visits today. A job you take in the Feed will show here.',
    },
  },
];

const preview: ScreenPreview = {
  id: 'handyman-today',
  title: 'Handyman Today',
  order: 50,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <TodayScreen {...m.props} /> })),
};
export default preview;
