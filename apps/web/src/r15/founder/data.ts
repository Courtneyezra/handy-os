/** Invented values shared by the founder previews (HAO-1755). No data is read. */
import type { MoneyPower, SuggestionRow, UntouchedShare } from './types';

const founder = 'You (founder)';
const needsLimit = 'A limit and a review date';

export const powersOff: readonly MoneyPower[] = [
  {
    id: 'quote-discount',
    name: 'Quote discount',
    subjects: 'Cap per quote, never under the contribution floor',
    state: 'off',
    offWord: 'Handy only suggests',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a cap per quote',
    closureEvidence: 'A saved limit and a review date',
  },
  {
    id: 'goodwill',
    name: 'Goodwill',
    subjects: 'Cap per incident and per month, counted once across calls, chat and the desk',
    state: 'off',
    offWord: 'Handy only suggests',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a cap per incident and per month',
    closureEvidence: 'A saved limit and a review date',
  },
  {
    id: 'refund',
    name: 'Refund',
    subjects: 'Limit per refund; disputes and bigger amounts go to Ben',
    state: 'off',
    offWord: 'Ben decides',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a limit per refund',
    closureEvidence: 'A saved limit and a review date',
  },
  {
    id: 'return-visit',
    name: 'Return visit',
    subjects: 'Labour, travel and parts beyond the guarantee',
    state: 'off',
    offWord: 'Guarantee only',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a limit beyond the guarantee',
    closureEvidence: 'A saved limit and a review date',
  },
];

export const powersGoodwillOn: readonly MoneyPower[] = powersOff.map((power) =>
  power.id === 'goodwill'
    ? {
        ...power,
        state: 'on' as const,
        limit: '£25 per incident, £200 a month',
        dueAt: '31 March 2027',
        nextAction: 'Read the month’s offers, each with its reason and evidence',
        closureEvidence: 'You renew the limit or turn it off at the review',
      }
    : power,
);

export const untouched: UntouchedShare = {
  percent: 71,
  period: 'last week · sample',
  open: false,
  touchedCount: 6,
  jobs: [
    { ref: 'JOB-101', title: 'Dripping tap, 4 Example Row', paidAt: 'Paid Mon' },
    { ref: 'JOB-104', title: 'Door handle, Flat 2 Test House', paidAt: 'Paid Tue' },
    { ref: 'JOB-109', title: 'Shelf fitting, 9 Sample Close', paidAt: 'Paid Wed' },
  ],
};

export const suggestionsBeforeDecision: readonly SuggestionRow[] = [
  {
    id: 's1',
    subject: 'Late arrival, 3 Test Lane',
    handySuggested: 'Goodwill £20',
    benDecision: 'Goodwill £25',
  },
  { id: 's2', subject: 'Marked wall, Flat 6', handySuggested: 'Refund £40', benDecision: 'No refund' },
  { id: 's3', subject: 'Second visit, 7 Sample Way', handySuggested: 'Goodwill £15', benDecision: null },
];
