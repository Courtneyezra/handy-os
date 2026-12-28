/** Invented values for every moment of HandyCam (HAO-1755). No data is read. */
import type { ScreenPreview } from './previewShape';
import { agreedScope, baseObligation, changedScope } from './fixtures';
import { HandyCamScreen } from './HandyCamScreen';
import type { HandyCamProps } from './types';

const read = {
  heard: 'The board under the basin is soft, I think it’s rotted. The pipe’s got no isolating valve either.',
  made: 'Handy read two changes: replace the rotten floor panel, and fit an isolating valve.',
};

export const moments: { id: string; label: string; props: HandyCamProps }[] = [
  {
    id: 'record',
    label: 'Recording the note',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'Say what you found.',
        accent: 'Keep talking.',
        sub: 'Agreed work carries on while you record.',
      },
      stage: 'record',
      signal: 'ok',
      recording: { elapsed: '0:18', live: true },
      scope: { version: 1, items: agreedScope() },
      obligation: {
        ...baseObligation,
        nextAction: 'Stop when you have said it all',
        closureEvidence: 'You confirm Handy’s read',
      },
      actions: [
        { id: 'stop', label: 'Stop' },
        { id: 'cancel', label: 'Cancel', quiet: true },
      ],
    },
  },
  {
    id: 'read',
    label: 'Handy’s read, to confirm',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'Is this right?',
        accent: 'Two changes.',
        sub: 'Confirm Handy’s read before it goes to the customer.',
      },
      stage: 'read',
      signal: 'ok',
      recording: { elapsed: '0:42', live: false },
      read,
      scope: { version: 2, items: [...agreedScope(), ...changedScope('proposed')] },
      obligation: {
        ...baseObligation,
        dueAt: 'Confirm before you leave site',
        nextAction: 'Confirm the two changes, or record again',
        closureEvidence: 'The customer’s approval',
      },
      actions: [
        { id: 'confirm', label: 'Confirm and send' },
        { id: 'again', label: 'Record again', quiet: true },
      ],
    },
  },
  {
    id: 'waiting',
    label: 'Waiting for the customer',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'Sent to the customer.',
        accent: 'Carry on.',
        sub: 'Only the two changed lines wait.',
      },
      stage: 'waiting',
      signal: 'ok',
      scope: { version: 2, items: [...agreedScope(), ...changedScope('waiting')] },
      obligation: {
        ...baseObligation,
        accountableRole: 'Customer answers, Ben follows up',
        dueAt: 'Answer by 17:00, or Ben phones',
        nextAction: 'Carry on with the agreed work',
        closureEvidence: 'The customer’s yes or no',
      },
      note: 'Do not start the changed lines until they are approved.',
      actions: [{ id: 'back', label: 'Back to Today', quiet: true }],
    },
  },
  {
    id: 'approved',
    label: 'Approved',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'Approved.',
        accent: 'Do the extra work.',
        sub: 'The customer said yes to both changes.',
      },
      stage: 'approved',
      signal: 'ok',
      scope: { version: 3, items: [...agreedScope(), ...changedScope('approved')] },
      obligation: {
        ...baseObligation,
        nextAction: 'Do the changed lines with the agreed ones',
        closureEvidence: 'Your after photos of each line',
      },
      actions: [{ id: 'go', label: 'Back to the job' }],
    },
  },
  {
    id: 'declined',
    label: 'Declined',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'Declined.',
        accent: 'Agreed work stands.',
        sub: 'The customer left out the two changes.',
      },
      stage: 'declined',
      signal: 'ok',
      scope: { version: 2, items: [...agreedScope(), ...changedScope('declined')] },
      obligation: {
        ...baseObligation,
        nextAction: 'Finish the agreed work as booked',
        closureEvidence: 'Your after photos of the agreed lines',
      },
      note: 'Ben has been told and may call the customer.',
      actions: [{ id: 'go', label: 'Back to the job' }],
    },
  },
  {
    id: 'no-signal',
    label: 'No signal · draft on the phone',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'No signal.',
        accent: 'Draft kept.',
        sub: 'It stays on this phone until it can go.',
      },
      stage: 'no-signal',
      signal: 'none',
      recording: { elapsed: '0:42', live: false },
      scope: { version: 1, items: [...agreedScope(), ...changedScope('pending-send')] },
      draft: { savedAt: '10:47' },
      obligation: {
        ...baseObligation,
        nextAction: 'Carry on. It sends itself when signal returns',
        closureEvidence: 'The customer’s yes or no',
      },
      actions: [{ id: 'retry', label: 'Try sending now', quiet: true }],
    },
  },
  {
    id: 'checked',
    label: 'Signal back · draft checked against the latest scope',
    props: {
      band: {
        label: 'HandyCam',
        lead: 'Signal is back.',
        accent: 'Draft rechecked.',
        sub: 'The scope moved while you were offline.',
      },
      stage: 'checked',
      signal: 'ok',
      read,
      scope: { version: 3, items: [...agreedScope(), ...changedScope('proposed').slice(0, 1)] },
      draft: {
        savedAt: '10:47',
        checkedAgainst: 3,
        changedSince:
          'The isolating valve was already approved by Ben, so only the floor panel is left to send.',
      },
      obligation: {
        ...baseObligation,
        nextAction: 'Confirm the floor panel, or record again',
        closureEvidence: 'The customer’s approval',
      },
      actions: [
        { id: 'confirm', label: 'Confirm and send' },
        { id: 'again', label: 'Record again', quiet: true },
      ],
    },
  },
];

const preview: ScreenPreview = {
  id: 'handyman-handycam',
  title: 'Handyman HandyCam',
  order: 51,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <HandyCamScreen {...m.props} /> })),
};
export default preview;
