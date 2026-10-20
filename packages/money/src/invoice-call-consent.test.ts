import { expect, it } from 'vitest';
import { invoiceDeliveryPlan, strongestOptOut } from './invoice-delivery';

it('keeps call-only withdrawals out of text invoice and reminder suppression', () => {
  expect(strongestOptOut(['call'])).toBeNull();
  for (const send of ['invoice', 'reminder'] as const) {
    expect(invoiceDeliveryPlan(send, { email: true, phone: true }, 'call')).toEqual({
      send,
      email: true,
      whatsapp: true,
      suppression: 'none',
    });
  }
});
