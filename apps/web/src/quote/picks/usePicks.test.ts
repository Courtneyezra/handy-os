/**
 * Handy's price books through the picks route, and the extras she added go with it: dropped here,
 * the page would show them in the total and the charge would leave them out.
 */
import { describe, expect, it } from 'vitest';
import type { QuoteBookInstantRequest } from '@handy-os/contracts';
import type { QuoteClient } from '../api';
import { payingThrough } from './usePicks';

describe('booking Handy’s price', () => {
  it('sends the extras she added, and none when she added none', async () => {
    const booked: Omit<QuoteBookInstantRequest, 'wallet'>[] = [];
    const client = {
      bookInstant: async (request: Omit<QuoteBookInstantRequest, 'wallet'>) => {
        booked.push(request);
        return { payUrl: 'https://pay.example.invalid/instant', amountPence: 6_000, holdExpiresAt: '' };
      },
    } as unknown as QuoteClient;
    const paying = payingThrough(client, true);
    const request = { paymentOption: 'deposit_then_balance', tier: 'flex', days: ['2026-10-14'] } as const;
    await paying.checkout!({ ...request, options: ['photo_report', 'key_collection'] });
    await paying.checkout!(request);
    expect(booked).toEqual([
      { ...request, days: ['2026-10-14'], options: ['photo_report', 'key_collection'] },
      { ...request, days: ['2026-10-14'] },
    ]);
  });
});
