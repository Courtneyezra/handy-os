/** Every moment of the handyman's Today, read through the screen contract (HAO-1755). Invented values only. */
import type { ScreenPreview } from './previewShape';
import { todayProps } from './fromView';
import { TodayScreen } from './TodayScreen';
import type { TodayScreenProps } from './types';

const labels = [
  ['busy', 'Morning · two visits ahead'],
  ['on-site', 'On site · extra work waiting on the customer'],
  ['done', 'Afternoon · day finished'],
  ['quiet', 'Nothing booked'],
] as const;

export const moments: { id: string; label: string; props: TodayScreenProps }[] = labels.map(
  ([id, label]) => ({ id, label, props: todayProps(id) }),
);

const preview: ScreenPreview = {
  id: 'handyman-today',
  title: 'Handyman Today',
  order: 50,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <TodayScreen {...m.props} /> })),
};
export default preview;
