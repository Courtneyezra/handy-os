/** Invented values for the payer's approval page (HAO-1755). No data is read. */
import type { ScreenPreview } from './previewShape';
import { PayerApprovalPage } from './PayerApprovalPage';
import type { PayerApprovalProps } from './types';

const base: PayerApprovalProps = {
  heading: 'Two extra jobs found at your property',
  intro:
    'Hello Test Customer. While fitting your tap, your handyman found two things that need doing. Nothing changes unless you say yes.',
  lines: [
    {
      id: 'a1',
      title: 'Fit the new basin tap',
      detail: 'Booked for Tuesday',
      price: '£84.00',
      kind: 'agreed',
    },
    {
      id: 'a2',
      title: 'Re-seal around the bath',
      detail: 'Booked for Tuesday',
      price: '£56.00',
      kind: 'agreed',
    },
    {
      id: 'c1',
      title: 'Replace the rotten floor panel',
      detail: 'Soft board found under the basin',
      price: '£96.00',
      kind: 'new',
    },
    {
      id: 'c2',
      title: 'Fit an isolating valve',
      detail: 'The old pipe has none',
      price: '£38.00',
      kind: 'new',
    },
  ],
  newTotal: '£274.00',
  previousTotal: '£140.00',
  outcome: 'ask',
  contact: 'Ben',
};

export const moments: { id: string; label: string; props: PayerApprovalProps }[] = [
  { id: 'ask', label: 'Asking for approval', props: base },
  { id: 'approved', label: 'Approved', props: { ...base, outcome: 'approved' } },
  {
    id: 'declined',
    label: 'Declined',
    props: {
      ...base,
      outcome: 'declined',
      lines: base.lines.filter((l) => l.kind === 'agreed'),
      newTotal: '£140.00',
      previousTotal: '£140.00',
    },
  },
];

const preview: ScreenPreview = {
  id: 'payer-approval',
  title: 'Payer’s approval page',
  order: 53,
  moments: moments.map((m) => ({
    id: m.id,
    label: m.label,
    render: () => <PayerApprovalPage {...m.props} />,
  })),
};
export default preview;
