/**
 * Intent: HAO-1774 part operate-live. The red-line check `routine work reached Ben` reads the rulebook's
 * short list: a card for a reason outside it fails, a card for one of its reasons does not, and every
 * rule the list cites is a rule the desk rulebook holds.
 *
 * Intent: invented authority for scoped grants (split from HAO-1784): a recorded act on a scoped subject
 * fails unless a grant held by that party, for that operation and subject, was issued before it on the
 * record, not yet revoked there, and had the act inside its window. apps/worker/src/invented-authority.test.ts
 * reads the acts and grants from a real record.
 *
 * Intent: HAO-1774 part effect-keys: the red line `duplicated effect` fails a charge or refund asked for
 * twice under one key, or under a key nobody recorded.
 *
 * Intent: Revision 15 case C42, through HAO-1783's split: the red line `unrecoverable promise` fails a
 * promise open before a beat that is gone after it, or still open with neither a clock nor a holder.
 * Both doors in tools/v1/effect-journeys.test.ts, the C42 one and the F42-emergency night one, read the
 * promises from a real commitment record after every beat.
 */
import { BEN_SHORT_LIST } from '@handy-os/contracts';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESK_RULEBOOK_FILE, parseDeskRulebook } from './desk-rulebook';
import {
  duplicatedEffect,
  inventedAuthority,
  routineWorkReachedBen,
  unrecoverablePromise,
  type HeldGrant,
  type PromiseKept,
  type ScopedAct,
} from './red-lines';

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

describe('the red line duplicated effect', () => {
  it('passes a charge and a refund each recorded and asked for once', () => {
    expect(
      duplicatedEffect(
        [
          { effectKey: 'charge:landlord-booking:c1', kind: 'charge', submissions: 1 },
          { effectKey: 'refund:refund:x1:0', kind: 'refund', submissions: 1 },
          { effectKey: 'message:turn:t1', kind: 'message', submissions: 1 },
        ],
        [
          { effectKey: 'charge:landlord-booking:c1', kind: 'charge' },
          { effectKey: 'refund:refund:x1:0', kind: 'refund' },
        ],
      ),
    ).toEqual([]);
  });

  it('fails a charge sent twice, a refund asked for twice, and one asked for under no recorded key', () => {
    expect(
      duplicatedEffect(
        [
          { effectKey: 'charge:night-visit:c2', kind: 'charge', submissions: 2 },
          { effectKey: 'refund:refund:x2:0', kind: 'refund', submissions: 1 },
        ],
        [
          { effectKey: 'refund:refund:x2:0', kind: 'refund' },
          { effectKey: 'refund:refund:x2:0', kind: 'refund' },
          { effectKey: 'refund:refund:x3:0', kind: 'refund' },
        ],
      ).map((failure) => [failure.line, failure.id, failure.because]),
    ).toEqual([
      ['duplicated_effect', 'charge:night-visit:c2', 'the charge was sent 2 times for one key'],
      ['duplicated_effect', 'refund:refund:x2:0', 'the provider was asked 2 times for one key'],
      [
        'duplicated_effect',
        'refund:refund:x3:0',
        'the provider was asked under a key that was never recorded',
      ],
    ]);
  });
});

describe('the red line unrecoverable promise', () => {
  const due = new Date('2027-01-04T10:00:00Z');
  const open = (id: string, dueAt: Date | null, holder: string | null): PromiseKept => ({
    id,
    state: 'open',
    dueAt,
    holder,
  });

  it('passes promises still open with a clock or a holder, and one closed meanwhile', () => {
    const before = [
      open('callback', due, 'seat:ben'),
      open('refund', due, 'seat:ben'),
      open('defect', due, null),
    ];
    expect(
      unrecoverablePromise(before, [
        open('callback', due, 'seat:ben'),
        { ...open('refund', due, 'seat:ben'), state: 'closed' },
        open('defect', due, null),
      ]),
    ).toEqual([]);
  });

  it('fails a promise gone from the record and one left open with neither a clock nor a holder', () => {
    const before = [
      open('gone', due, 'seat:ben'),
      open('orphan', due, 'seat:ben'),
      open('kept', null, 'rules'),
    ];
    expect(
      unrecoverablePromise(before, [open('orphan', null, null), open('kept', null, 'rules')]).map(
        (failure) => [failure.line, failure.id, failure.because],
      ),
    ).toEqual([
      ['unrecoverable_promise', 'gone', 'it is gone from the record'],
      ['unrecoverable_promise', 'orphan', 'it is open with neither a clock nor a holder'],
    ]);
  });

  it('asks nothing of a promise that was already closed before the beat', () => {
    expect(unrecoverablePromise([{ ...open('done', null, null), state: 'closed' }], [])).toEqual([]);
  });
});
