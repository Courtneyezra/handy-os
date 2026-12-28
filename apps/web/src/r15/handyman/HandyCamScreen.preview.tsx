/** Every moment of HandyCam, read through the screen contract (HAO-1755). Invented values only. */
import type { ScreenPreview } from './previewShape';
import { handyCamProps } from './fromView';
import { HandyCamScreen } from './HandyCamScreen';
import type { HandyCamProps } from './types';

/** Each preview moment, the contract moment it reads, and the words that label it. */
const labels = [
  ['record', 'record', 'Recording the note'],
  ['read', 'read', 'Handy’s read, to confirm'],
  ['waiting', 'waiting', 'Waiting for the customer'],
  ['approved', 'approved', 'Approved'],
  ['declined', 'declined', 'Declined'],
  ['no-signal', 'offline', 'No signal · draft on the phone'],
  ['checked', 'checked', 'Signal back · draft checked against the latest scope'],
] as const;

export const moments: { id: string; label: string; props: HandyCamProps }[] = labels.map(
  ([id, moment, label]) => ({ id, label, props: handyCamProps(moment) }),
);

const preview: ScreenPreview = {
  id: 'handyman-handycam',
  title: 'Handyman HandyCam',
  order: 51,
  moments: moments.map((m) => ({ id: m.id, label: m.label, render: () => <HandyCamScreen {...m.props} /> })),
};
export default preview;
