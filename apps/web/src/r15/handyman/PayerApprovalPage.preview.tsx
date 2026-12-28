/** Every moment of the payer's approval page, read through the screen contract (HAO-1755). Invented values only. */
import type { ScreenPreview } from './previewShape';
import { payerProps } from './fromView';
import { PayerApprovalPage } from './PayerApprovalPage';
import type { PayerApprovalProps } from './types';

const labels = [
  ['ask', 'waiting', 'Asking for approval'],
  ['approved', 'approved', 'Approved'],
  ['declined', 'declined', 'Declined'],
] as const;

export const moments: { id: string; label: string; props: PayerApprovalProps }[] = labels.map(
  ([id, moment, label]) => ({ id, label, props: payerProps(moment) }),
);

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
