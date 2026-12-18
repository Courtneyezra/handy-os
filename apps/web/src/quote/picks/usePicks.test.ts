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
    const request = {
      paymentOption: 'deposit_then_balance' as const,
      tier: 'flex' as const,
      days: ['2026-10-14'],
    };
    await paying.checkout!({ ...request, options: ['photo_report', 'key_collection'] });
    await paying.checkout!(request);
    expect(booked).toEqual([{ ...request, options: ['photo_report', 'key_collection'] }, request]);
  });
  it('sends the gift she picked, and none when she picked none (HAO-723)', async () => {
    const booked: Omit<QuoteBookInstantRequest, 'wallet'>[] = [];
    const client = {
      bookInstant: async (request: Omit<QuoteBookInstantRequest, 'wallet'>) => {
        booked.push(request);
        return { payUrl: 'https://pay.example.invalid/instant', amountPence: 6_000, holdExpiresAt: '' };
      },
    } as unknown as QuoteClient;
    const paying = payingThrough(client, true);
    const request = {
      paymentOption: 'deposit_then_balance' as const,
      tier: 'flex' as const,
      days: ['2026-10-14'],
    };
    const gift = '6f1f2a0c-6a53-4a6e-9a3c-3f2d8d5f7a10';
    await paying.checkout!({ ...request, gift });
    await paying.checkout!(request);
    expect(booked).toEqual([{ ...request, gift }, request]);
  });
  it('sends the ticked box on both the card and the wallet booking, and nothing when it is not ticked', async () => {
    const booked: Omit<QuoteBookInstantRequest, 'wallet'>[] = [];
    const answer = { payUrl: 'https://pay.example.invalid/instant', amountPence: 6_000, holdExpiresAt: '' };
    const client = {
      bookInstant: async (request: Omit<QuoteBookInstantRequest, 'wallet'>) => {
        booked.push(request);
        return answer;
      },
      bookInstantWallet: async (request: Omit<QuoteBookInstantRequest, 'wallet'>) => {
        booked.push(request);
        return { clientSecret: 'secret', amountPence: 6_000, holdExpiresAt: '' };
      },
    } as unknown as QuoteClient;
    const paying = payingThrough(client, true);
    const request = {
      paymentOption: 'deposit_then_balance' as const,
      tier: 'flex' as const,
      days: ['2026-10-14'],
    };
    await paying.checkout!({ ...request, marketingConsent: true });
    await paying.checkoutWallet!({ ...request, marketingConsent: true });
    await paying.checkout!(request);
    expect(booked).toEqual([
      { ...request, marketingConsent: true },
      { ...request, marketingConsent: true },
      request,
    ]);
  });
});
