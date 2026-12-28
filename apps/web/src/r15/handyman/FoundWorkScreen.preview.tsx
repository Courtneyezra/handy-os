/** Invented values for every moment of Found Work in the band (HAO-1755). No data is read. */
import type { ScreenPreview } from './previewShape';
import { agreedScope, baseObligation, changedScope } from './fixtures';
import { FoundWorkScreen } from './FoundWorkScreen';
import type { FoundStep, FoundWorkProps } from './types';

const steps = (current: number): FoundStep[] =>
  ['Film it', 'Handy asks', 'Customer answers'].map((label, i) => ({
    id: String(i),
    label,
    status: i < current ? 'done' : i === current ? 'current' : 'next',
  }));

const given = {
  video: 'Filmed 0:24, under the basin',
  words: 'Soft board under the basin, no isolating valve.',
  photos: 2,
};

export const moments: { id: string; label: string; props: FoundWorkProps }[] = [
  {
    id: 'film',
    label: 'Film it',
    props: {
      band: {
        label: 'Found work',
        lead: 'Film what you found.',
        accent: 'Handy does the rest.',
        sub: 'Show it, say it, add photos if you like.',
      },
      stage: 'film',
      steps: steps(0),
      scope: { version: 1, items: agreedScope() },
      obligation: {
        ...baseObligation,
        nextAction: 'Film the find, then send it',
        closureEvidence: 'Handy’s read of it',
      },
      actions: [
        { id: 'film', label: 'Film it' },
        { id: 'photo', label: 'Add photos', quiet: true },
      ],
    },
  },
  {
    id: 'asked',
    label: 'Handy asks',
    props: {
      band: {
        label: 'Found work',
        lead: 'Handy has a question.',
        accent: 'Answer it.',
        sub: 'It needs one thing before it can send this on.',
      },
      stage: 'asked',
      steps: steps(1),
      given,
      question: { text: 'Is the soft board only under the basin, or does it run along the wall?' },
      scope: { version: 1, items: agreedScope() },
      obligation: {
        ...baseObligation,
        dueAt: 'Answer while you are on site',
        nextAction: 'Answer Handy’s question',
        closureEvidence: 'Handy’s read of it',
      },
      actions: [{ id: 'answer', label: 'Answer' }],
    },
  },
  {
    id: 'waiting',
    label: 'Waiting for the customer',
    props: {
      band: {
        label: 'Found work',
        lead: 'Sent to the customer.',
        accent: 'Carry on.',
        sub: 'Only the changed lines wait.',
      },
      stage: 'waiting',
      steps: steps(2),
      given,
      question: {
        text: 'Is the soft board only under the basin, or does it run along the wall?',
        answer: 'Only under the basin',
      },
      scope: { version: 2, items: [...agreedScope(), ...changedScope('waiting')] },
      obligation: {
        ...baseObligation,
        dueAt: 'Answer by 17:00, or Ben phones',
        nextAction: 'Carry on with the agreed work',
        closureEvidence: 'The customer’s yes or no',
      },
      actions: [],
    },
  },
  {
    id: 'approved',
    label: 'Approved',
    props: {
      band: {
        label: 'Found work',
        lead: 'Approved.',
        accent: 'Do the extra work.',
        sub: 'The customer said yes.',
      },
      stage: 'approved',
      steps: steps(3),
      scope: { version: 3, items: [...agreedScope(), ...changedScope('approved')] },
      obligation: {
        ...baseObligation,
        nextAction: 'Do the changed lines with the agreed ones',
        closureEvidence: 'Your after photos',
      },
      actions: [{ id: 'go', label: 'Back to the job' }],
    },
  },
  {
    id: 'declined',
    label: 'Declined',
    props: {
      band: {
        label: 'Found work',
        lead: 'Declined.',
        accent: 'Agreed work stands.',
        sub: 'The customer left it out.',
      },
      stage: 'declined',
      steps: steps(3),
      scope: { version: 2, items: [...agreedScope(), ...changedScope('declined')] },
      obligation: {
        ...baseObligation,
        nextAction: 'Finish the agreed work as booked',
        closureEvidence: 'Your after photos',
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
        label: 'Found work',
        lead: 'No signal.',
        accent: 'Find kept.',
        sub: 'It stays on this phone until it can go.',
      },
      stage: 'no-signal',
      steps: steps(0),
      given,
      draft: { savedAt: '10:47' },
      scope: { version: 1, items: [...agreedScope(), ...changedScope('pending-send')] },
      obligation: {
        ...baseObligation,
        nextAction: 'Carry on. It sends itself when signal returns',
        closureEvidence: 'Handy’s read of it',
      },
      actions: [{ id: 'retry', label: 'Try sending now', quiet: true }],
    },
  },
];

const preview: ScreenPreview = {
  id: 'handyman-found-work',
  title: 'Handyman Found Work',
  order: 52,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <FoundWorkScreen {...m.props} /> })),
};
export default preview;
