/**
 * Where a chat's call stands (HAO-952 part 7). The situation is read from the offer's history and the
 * chat's turns, in the order a call goes: offered, ringing, connected, or missed from either side, with
 * a callback owed once a call they asked for went untaken. Everyone is invented.
 */
import { describe, expect, it } from 'vitest';
import {
  recordBenMissed,
  recordCallNowFailed,
  recordCustomerMissed,
  recordOffer,
  recordRungNow,
} from './call-offer';
import { callbackOwedAt, callSituation, recordCallbackOwed } from './call-situation';
import type { CaseFile, Turn } from './case-file';

const T0 = new Date('2026-12-14T10:00:00.000Z');
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

const fileOf = (): CaseFile => ({ turns: [], callOffer: null }) as unknown as CaseFile;
const callTurn = (at: Date, over: Partial<Turn> = {}): Turn =>
  ({
    id: 'c1',
    at: at.toISOString(),
    channel: 'call',
    kind: 'call_transcript',
    direction: 'inbound',
    ...over,
  }) as Turn;

describe('callSituation', () => {
  it('reads none for a chat with no call', () => {
    expect(callSituation(fileOf())).toEqual({ kind: 'none', since: null });
  });

  it('follows a call now from offered to ringing to connected', () => {
    const file = fileOf();
    recordOffer(file, { at: T0, turnId: 'o1', nowOffered: true });
    expect(callSituation(file).kind).toBe('offered');
    recordRungNow(file.callOffer!, later(1), 'b1', 't2');
    expect(callSituation(file)).toEqual({ kind: 'ringing', since: later(1).toISOString() });
    file.turns.push(callTurn(later(2)));
    expect(callSituation(file).kind).toBe('connected');
  });

  it('reads a voicemail as no one having spoken to them', () => {
    const file = fileOf();
    recordOffer(file, { at: T0, turnId: 'o1', nowOffered: true });
    recordRungNow(file.callOffer!, later(1), 'b1', 't2');
    file.turns.push(callTurn(later(2), { voicemail: true }));
    expect(callSituation(file).kind).toBe('ringing');
  });

  it('names a miss from the customer side: a call nobody took is ours, one they did not take is theirs', () => {
    const ours = fileOf();
    recordOffer(ours, { at: T0, turnId: 'o1', nowOffered: true });
    recordRungNow(ours.callOffer!, later(1), 'b1', 't2');
    recordCallNowFailed(ours.callOffer!, later(2), { bridgeId: 'b1', why: 'rang out', turnId: null });
    expect(callSituation(ours).kind).toBe('we_missed_them');

    const missed = fileOf();
    recordOffer(missed, { at: T0, turnId: 'o1', nowOffered: true });
    recordBenMissed(missed.callOffer!, later(2), 't3');
    expect(callSituation(missed).kind).toBe('we_missed_them');

    const theirs = fileOf();
    recordOffer(theirs, { at: T0, turnId: 'o1', nowOffered: true });
    recordRungNow(theirs.callOffer!, later(1), 'b1', 't2');
    expect(recordCustomerMissed(theirs.callOffer!, later(2), 'b1')).toBe(true);
    expect(callSituation(theirs).kind).toBe('they_missed_us');
  });

  it('owes a callback from the first moment until a call connects', () => {
    const file = fileOf();
    recordCallbackOwed(file, later(1));
    recordCallbackOwed(file, later(30));
    expect(callbackOwedAt(file)).toBe(later(1).toISOString());
    expect(callSituation(file)).toEqual({ kind: 'callback_owed', since: later(1).toISOString() });
    file.turns.push(callTurn(later(60)));
    expect(callbackOwedAt(file)).toBeNull();
    expect(callSituation(file).kind).toBe('none');
  });
});
