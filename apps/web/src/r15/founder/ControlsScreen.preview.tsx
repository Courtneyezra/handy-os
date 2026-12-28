/** Invented values for every moment of founder Controls (HAO-1755). No data is read and no setting written. */
import { ControlsScreen } from './ControlsScreen';
import { powersGoodwillOn, powersOff, suggestionsBeforeDecision, untouched } from './data';
import type { ControlsScreenProps } from './types';

const suggestionsNote =
  'Handy’s suggestion shows here only after Ben has decided, so his call is never steered. Case 3 is still waiting on him.';

export const moments: { id: string; label: string; props: ControlsScreenProps }[] = [
  {
    id: 'off',
    label: 'No live limits',
    props: {
      band: {
        label: 'What Handy may do with money',
        lead: 'No live limits.',
        accent: 'Handy only suggests.',
        sub: 'Each power stays off until you give it a limit and a review date. Ben decides meanwhile.',
      },
      powers: powersOff,
      untouched,
      suggestions: suggestionsBeforeDecision,
      suggestionsNote,
    },
  },
  {
    id: 'previewing',
    label: 'Previewing a goodwill limit',
    props: {
      band: {
        label: 'What Handy may do with money',
        lead: 'Goodwill is previewed.',
        accent: 'Nothing is saved.',
        sub: 'This shows how the limit would read. Goodwill stays off until you save it.',
      },
      powers: powersOff,
      preview: {
        powerId: 'goodwill',
        limitLabel: 'Limit per incident, per month',
        limit: '£25 per incident, £200 a month',
        reviewLabel: 'Review date',
        reviewOn: '31 March 2027',
        result: 'Previewed only. Goodwill is still off and no setting was written.',
      },
      untouched,
      suggestions: suggestionsBeforeDecision,
      suggestionsNote,
    },
  },
  {
    id: 'goodwill-on',
    label: 'Goodwill on, up to £25',
    props: {
      band: {
        label: 'What Handy may do with money',
        lead: 'Goodwill is on,',
        accent: 'up to £25.',
        sub: 'Handy may offer up to £25 per incident, £200 a month. Review on 31 March 2027.',
      },
      powers: powersGoodwillOn,
      untouched: { ...untouched, open: true },
      suggestions: suggestionsBeforeDecision.map((row) => ({
        ...row,
        benDecision: row.benDecision ?? 'Goodwill £15',
      })),
      suggestionsNote: '3 offers this month, £75 of £200. Each one has its reason and evidence.',
    },
  },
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
