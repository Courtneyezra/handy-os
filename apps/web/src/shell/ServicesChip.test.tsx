// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ServicesChipView } from './ServicesChip';

const at = '2026-12-09T09:00:00.000Z';
const row = (
  name: string,
  state: 'fine' | 'low' | 'very_low' | 'out' | 'cannot_read',
  amount: number | null,
) => ({
  name,
  state,
  amount,
  currency: amount === null ? null : 'USD',
  topUpUrl: 'https://billing.example.invalid/top-up',
  readAt: at,
});

it('shows the lowest service and its amount beside the dots, and every balance in the panel', () => {
  render(
    <ServicesChipView
      services={[row('Twilio', 'very_low', 4.2), row('OpenRouter', 'fine', 40), row('Deepgram', 'low', 8)]}
      billedByPlan={['Stripe', 'Resend']}
    />,
  );
  expect(screen.getByLabelText('Services: Twilio very low')).toBeTruthy();
  expect(screen.getAllByText('Twilio $4.20').length).toBeGreaterThan(0);
  expect(screen.getByText('$40.00, fine')).toBeTruthy();
  expect(screen.getAllByRole('link', { name: 'Top up' })).toHaveLength(3);
  expect(screen.getByText(/Stripe, Resend/)).toBeTruthy();
});

it('says all fine, with no amount beside the dots, when nothing is low', () => {
  render(<ServicesChipView services={[row('Twilio', 'fine', 80)]} billedByPlan={[]} />);
  expect(screen.getByLabelText('Services: all fine')).toBeTruthy();
});

it('draws nothing when no service is watched', () => {
  const { container } = render(<ServicesChipView services={[]} billedByPlan={[]} />);
  expect(container.innerHTML).toBe('');
});
