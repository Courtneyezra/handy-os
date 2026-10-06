/**
 * The quiet window (turn-window.ts): a quick run of messages from one party is read by the desk as
 * one turn, the newest message carrying every message's words and photos, and only a customer's
 * texts and photos on WhatsApp and SMS wait for it.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/turn-window.test.ts`: the cases that test
 * turn-window.ts itself. The rest of that file drove the old desk's gateway (the timer, the
 * restart recovery, the one-pass-at-a-time queue), which was not lifted.
 */
import { describe, expect, it } from 'vitest';
import { isTurnOf, messagesOf, type Turn } from './case-file';
import { CUSTOMER_TURN_QUIET_MS, customerTurnOf, waitsForQuiet } from './turn-window';

describe('customerTurnOf', () => {
  it("reads a burst as the newest message carrying every message's words and photos; a burst of one is that turn", () => {
    const base = {
      channel: 'whatsapp' as const,
      direction: 'inbound' as const,
      partyId: 'p1',
      runId: null,
      approver: null,
    };
    const photo = {
      id: 'm1',
      kind: 'image' as const,
      mime: 'image/jpeg',
      path: '/tmp/x',
      url: null,
      description: null,
    };
    const a: Turn = {
      ...base,
      id: 't1',
      at: '2026-09-15T10:00:00.000Z',
      kind: 'text',
      body: 'hi',
      media: [],
    };
    const b: Turn = {
      ...base,
      id: 't2',
      at: '2026-09-15T10:00:02.000Z',
      kind: 'media',
      body: '',
      media: [photo],
    };
    const c: Turn = {
      ...base,
      id: 't3',
      at: '2026-09-15T10:00:04.000Z',
      kind: 'text',
      body: ' it is the tap ',
      media: [],
    };
    expect(customerTurnOf([a])).toBe(a);
    const one = customerTurnOf([a, b, c]);
    expect(one).toMatchObject({
      id: 't3',
      at: c.at,
      kind: 'media',
      body: 'hi\nit is the tap',
      burst: ['t1', 't2', 't3'],
    });
    expect(one.media[0]).toBe(photo);
    expect([a, b, c].every((t) => isTurnOf(t, one))).toBe(true);
    expect(isTurnOf(a, c)).toBe(false);
    expect(messagesOf(one)).toEqual(['t1', 't2', 't3']);
    expect(messagesOf(a)).toEqual(['t1']);
  });
  it('a burst carries a customer record only when every message in it proved the same one', () => {
    const base = {
      channel: 'whatsapp' as const,
      direction: 'inbound' as const,
      partyId: 'p1',
      runId: null,
      approver: null,
      kind: 'text' as const,
      media: [],
    };
    const a: Turn = { ...base, id: 't1', at: '2026-09-15T10:00:00.000Z', body: 'hi', customerId: 'c1' };
    const b: Turn = { ...base, id: 't2', at: '2026-09-15T10:00:02.000Z', body: 'the tap', customerId: 'c1' };
    const c: Turn = {
      ...base,
      id: 't3',
      at: '2026-09-15T10:00:04.000Z',
      body: 'in the kitchen',
      customerId: null,
    };
    expect(customerTurnOf([a, b]).customerId).toBe('c1');
    expect(customerTurnOf([a, b, c]).customerId).toBeNull();
  });
  it('waits only for customer texts and photos on WhatsApp and SMS', () => {
    const t = (over: Partial<Turn>): Turn => ({
      id: 't',
      at: '',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p',
      kind: 'text',
      body: '',
      media: [],
      runId: null,
      approver: null,
      ...over,
    });
    expect(waitsForQuiet(t({}))).toBe(true);
    expect(waitsForQuiet(t({ channel: 'sms', kind: 'media' }))).toBe(true);
    expect(waitsForQuiet(t({ channel: 'email' }))).toBe(false);
    expect(waitsForQuiet(t({ kind: 'call_transcript' }))).toBe(false);
    expect(waitsForQuiet(t({ kind: 'portal_action' }))).toBe(false);
    expect(waitsForQuiet(t({ direction: 'outbound' }))).toBe(false);
  });
});

describe('the quiet window', () => {
  it('is eight seconds', () => {
    expect(CUSTOMER_TURN_QUIET_MS).toBe(8_000);
  });
});
