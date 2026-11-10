import { describe, expect, it } from 'vitest';
import type { SendResult } from './gate';
import { sendDisposition, sendInSlots, slotKey } from './send-slots';

const TURN = '00000000-0000-4000-8000-000000000001';
const sent = (duplicate?: true): SendResult =>
  ({
    outcome: 'sent',
    turnId: TURN,
    channel: 'sms',
    deliveryId: 'd',
    fellBack: false,
    attempts: [],
    ...(duplicate ? { duplicate, body: '', lines: [] } : {}),
  }) as SendResult;
const failed = (duplicate?: true): SendResult => ({
  outcome: 'failed',
  turnId: TURN,
  attempts: [],
  ...(duplicate ? { duplicate } : {}),
});
const refused = (reason: 'opted_out' | 'superseded', duplicate?: true): SendResult => ({
  outcome: 'refused',
  reason,
  detail: '',
  ...(duplicate ? { duplicate } : {}),
});

describe('retrying a send through numbered keys', () => {
  it('keeps the first key as it always was, and numbers the retries', () => {
    expect(slotKey('quote.link:v', 0)).toBe('quote.link:v');
    expect(slotKey('quote.link:v', 2)).toBe('quote.link:v:retry2');
  });

  it('retries a failure or a superseded send, and never a refusal or one a provider still has', () => {
    expect(sendDisposition(failed())).toBe('failed');
    expect(sendDisposition(refused('superseded'))).toBe('failed');
    expect(sendDisposition(refused('opted_out'))).toBe('refused');
    expect(sendDisposition({ outcome: 'pending', turnId: TURN, duplicate: true })).toBe('in_flight');
    expect(sendDisposition({ outcome: 'unknown', turnId: TURN, attempts: [] })).toBe('in_flight');
  });

  it('passes the slots already tried and makes one fresh try at a time', async () => {
    const tried: number[] = [];
    const record = [failed(true), failed(true)];
    const run = async (slot: number) => {
      tried.push(slot);
      return record[slot] ?? failed();
    };
    expect(await sendInSlots(6, run)).toBe('retry');
    expect(tried).toEqual([0, 1, 2]);
  });

  it('stops at a send that went, or that was refused, or that is still with a provider', async () => {
    expect(await sendInSlots(4, async (slot) => (slot === 0 ? failed(true) : sent()))).toBe('sent');
    expect(await sendInSlots(4, async () => sent(true))).toBe('sent');
    expect(await sendInSlots(4, async () => refused('opted_out', true))).toBe('refused');
    expect(await sendInSlots(4, async () => ({ outcome: 'pending', turnId: TURN, duplicate: true }))).toBe(
      'retry',
    );
  });

  it('says so when every slot has been tried and failed', async () => {
    expect(await sendInSlots(3, async () => failed(true))).toBe('exhausted');
  });
});
