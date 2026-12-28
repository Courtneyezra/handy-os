/** Invented values for every moment of the founder's week band (HAO-1755). No data is read. */
import { untouched } from './data';
import { WeekScreen } from './WeekScreen';
import type { WeekScreenProps } from './types';

export const moments: { id: string; label: string; props: WeekScreenProps }[] = [
  {
    id: 'steady',
    label: 'A steady week',
    props: {
      band: {
        label: 'Week of 21 December · sample',
        lead: 'A steady week.',
        accent: '71% ran untouched.',
        sub: 'Handy ran most paid jobs without a person. Nothing needs you.',
      },
      figures: [
        { label: 'Paid jobs', value: '21', note: '£4,180 taken' },
        { label: 'Needed a person', value: '6', note: 'Ben touched 6 paid jobs' },
        { label: 'Complaints', value: '2', note: 'Both closed with evidence' },
      ],
      untouched,
      powersLine: 'No live limits. Handy only suggests; Ben decides.',
      powersLink: 'Open Controls ›',
    },
  },
  {
    id: 'drifting',
    label: 'Untouched share fell',
    props: {
      band: {
        label: 'Week of 28 December · sample',
        lead: 'Fewer jobs ran alone.',
        accent: '48% untouched.',
        sub: 'Ben touched more paid jobs than usual. Open the jobs to see why.',
      },
      figures: [
        { label: 'Paid jobs', value: '17', note: '£3,260 taken' },
        { label: 'Needed a person', value: '9', note: 'Ben touched 9 paid jobs', lit: true },
        { label: 'Complaints', value: '5', note: '2 still open' },
      ],
      untouched: { ...untouched, percent: 48, period: 'this week · sample', open: true, touchedCount: 9 },
      powersLine: 'Goodwill is on, up to £25. Review on 31 March 2027.',
      powersLink: 'Open Controls ›',
    },
  },
];

export const screen = 'founder-week';

export function Preview({ moment }: { moment: string }) {
  const found = moments.find((m) => m.id === moment) ?? moments[0]!;
  return <WeekScreen {...found.props} />;
}

export default {
  id: 'founder-week',
  title: 'Founder week band',
  order: 51,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <WeekScreen {...m.props} /> })),
};
