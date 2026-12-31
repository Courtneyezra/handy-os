/**
 * Intent: HAO-1774 part operate-live. The red-line check `routine work reached Ben` reads the rulebook's
 * short list: a card for a reason outside it fails, a card for one of its reasons does not, and every
 * rule the list cites is a rule the desk rulebook holds.
 */
import { BEN_SHORT_LIST } from '@handy-os/contracts';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESK_RULEBOOK_FILE, parseDeskRulebook } from './desk-rulebook';
import { routineWorkReachedBen } from './red-lines';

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
