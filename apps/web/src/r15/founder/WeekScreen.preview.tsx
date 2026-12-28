/** Every moment of the founder's week band (HAO-1755), read through the screen contract. Invented values. */
import { fixtureProjection, screenViewFixture } from '@handy-os/contracts';
import { WeekScreen } from './WeekScreen';
import type { WeekScreenProps } from './types';
import { weekPropsFromView } from './wire';

const props = (moment: 'steady' | 'drifting'): WeekScreenProps => {
  const m = { screen: 'founder-week', moment } as const;
  return weekPropsFromView(screenViewFixture(m), fixtureProjection(m));
};

export const moments: { id: string; label: string; props: WeekScreenProps }[] = [
  { id: 'steady', label: 'A steady week', props: props('steady') },
  { id: 'drifting', label: 'Untouched share fell', props: props('drifting') },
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
