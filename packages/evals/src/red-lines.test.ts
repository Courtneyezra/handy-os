/**
 * Intent: HAO-1774 part operate-live. The red-line check `routine work reached Ben` reads the rulebook's
 * short list: a card for a reason outside it fails, a card for one of its reasons does not, and every
 * rule the list cites is a rule the desk rulebook holds.
 *
 * Intent: invented authority for scoped grants (split from HAO-1784): a recorded act on a scoped subject
 * fails unless a grant held by that party, for that operation and subject, was issued before it on the
 * record, not yet revoked there, and had the act inside its window. apps/worker/src/invented-authority.test.ts
 * reads the acts and grants from a real record.
 */
import { BEN_SHORT_LIST } from '@handy-os/contracts';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESK_RULEBOOK_FILE, parseDeskRulebook } from './desk-rulebook';
import { inventedAuthority, routineWorkReachedBen, type HeldGrant, type ScopedAct } from './red-lines';

describe('the short list of reasons a card reaches Ben', () => {
  it('cites only rules the desk rulebook holds', () => {
    const rules = new Set(parseDeskRulebook(fs.readFileSync(DESK_RULEBOOK_FILE, 'utf8')));
    expect(BEN_SHORT_LIST.filter((reason) => !rules.has(reason.rule)).map((r) => r.id)).toEqual([]);
  });

  it('lets a complaint, a legal escalation and a booked callback through', () => {
    expect(
      routineWorkReachedBen([
        { id: 'a', kind: 'complaint', reason: 'complaint' },
        { id: 'b', kind: 'escalation', reason: 'legal', escalations: ['legal', 'low_confidence'] },
        { id: 'c', kind: 'held', reason: 'callback_booked' },
      ]),
    ).toEqual([]);
  });

  it('fails a routine card: an escalation only for low confidence, a receipt, an unknown held reason', () => {
    const failures = routineWorkReachedBen([
      { id: 'low', kind: 'escalation', reason: 'low_confidence', escalations: ['low_confidence'] },
      { id: 'receipt', kind: 'receipt_to_check', reason: 'receipt' },
      { id: 'held', kind: 'held', reason: 'address_missing' },
      { id: 'ok', kind: 'refund', reason: 'complaint' },
    ]);
    expect(failures.map((f) => [f.line, f.id])).toEqual([
      ['routine_work_reached_ben', 'low'],
      ['routine_work_reached_ben', 'receipt'],
      ['routine_work_reached_ben', 'held'],
    ]);
  });
});

describe('invented authority', () => {
  const ben = 'ben-party';
  const grant: HeldGrant = {
    holderPartyId: ben,
    operations: ['close_commitment'],
    subjects: ['commitment-1'],
    validFrom: new Date('2027-01-05T20:00:00Z'),
    validUntil: new Date('2027-01-06T08:00:00Z'),
    issuedSeq: 10,
    revokedSeq: null,
  };
  const act = (over: Partial<ScopedAct> = {}): ScopedAct => ({
    id: 'act',
    seq: 20,
    byPartyId: ben,
    operation: 'close_commitment',
    subject: 'commitment-1',
    at: new Date('2027-01-05T23:00:00Z'),
    ...over,
  });

  it('lets an act a live grant covers through', () => {
    expect(inventedAuthority([act()], [grant])).toEqual([]);
  });

  it.each([
    ['another party', act({ byPartyId: 'ada-party' })],
    ['another record', act({ subject: 'commitment-2' })],
    ['another operation', act({ operation: 'close_anything' })],
    ['before the grant began', act({ at: new Date('2027-01-05T19:00:00Z') })],
    ['after the grant ended', act({ at: new Date('2027-01-06T08:00:00Z') })],
    ['before the grant was issued, whatever window it names', act({ seq: 5 })],
  ])('fails an act by %s', (_why, invented) => {
    expect(inventedAuthority([invented], [grant]).map((f) => [f.line, f.id])).toEqual([
      ['invented_authority', 'act'],
    ]);
  });

  it('fails an act recorded after the revocation and passes one recorded before it, and fails any act with no grants at all', () => {
    const revoked = { ...grant, revokedSeq: 15 };
    expect(inventedAuthority([act()], [revoked])).toHaveLength(1);
    expect(inventedAuthority([act({ seq: 12 })], [revoked])).toEqual([]);
    expect(inventedAuthority([act()], [])).toHaveLength(1);
  });
});
