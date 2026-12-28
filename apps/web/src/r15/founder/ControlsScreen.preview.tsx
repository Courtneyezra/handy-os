/** Every moment of founder Controls (HAO-1755), read through the screen contract. Invented values; nothing is saved. */
import { fixtureProjection, screenViewFixture } from '@handy-os/contracts';
import { ControlsScreen } from './ControlsScreen';
import type { ControlsScreenProps } from './types';
import { controlsPropsFromView } from './wire';

const shadow = { screen: 'founder', moment: 'shadow' } as const;
const goodwill = { screen: 'founder', moment: 'goodwill' } as const;
const props = (m: typeof shadow | typeof goodwill, options?: Parameters<typeof controlsPropsFromView>[2]) =>
  controlsPropsFromView(screenViewFixture(m), fixtureProjection(m), options);

export const moments: { id: string; label: string; props: ControlsScreenProps }[] = [
  { id: 'off', label: 'No live limits', props: props(shadow) },
  {
    id: 'previewing',
    label: 'Previewing a goodwill limit',
    // A preview is a typed, unsaved limit, so it is not a state of the contract's view.
    props: props(shadow, {
      preview: {
        powerId: 'goodwill',
        limitLabel: 'Limit per incident, per month',
        limit: '£25 per incident, £200 a month',
        reviewLabel: 'Review date',
        reviewOn: '31 March 2027',
        result: 'Previewed only. Goodwill is still off and no setting was written.',
      },
    }),
  },
  { id: 'goodwill-on', label: 'Goodwill on, up to £25', props: props(goodwill, { untouchedOpen: true }) },
];

export const screen = 'founder-controls';

export function Preview({ moment }: { moment: string }) {
  const found = moments.find((m) => m.id === moment) ?? moments[0]!;
  return <ControlsScreen {...found.props} />;
}

export default {
  id: 'founder-controls',
  title: 'Founder Controls',
  order: 50,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <ControlsScreen {...m.props} /> })),
};
