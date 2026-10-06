/**
 * Escalation holds the item, not the conversation (Contract 2; rulings 155, 165, 185, 247), read on
 * the conversation record itself:
 *   - one turn asks three things and no row answers one of them: the file carries exactly one held
 *     item naming the missing row, the item is in the flag record with what was asked, and a reply
 *     that answers the other two and says nothing of the held part passes the held-part guard;
 *   - a later unanswerable question adds a second item, and releasing one leaves the other open;
 *   - one turn with two parts no row answers holds and flags each of them on its own.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/held-items.test.ts`, which drove these through
 * the old desk with a scripted Service specialist and Ben's reply from the board. Neither is in this
 * package, so the same three contracts are stated here against the record and the guard; the cases
 * about the composer's empty reply belong with the turn loop (@handy-os/agents).
 */
import { describe, expect, it } from 'vitest';
import {
  appendTurn,
  holdItem,
  invariantViolations,
  open,
  releaseItems,
  type CaseFile,
  type HeldItem,
  type Turn,
} from './case-file';
import { BEN, runGuards } from './guards';
import { conversationItems, heldKindOf, missingFor } from './hold-reasons';

const INSURED = "Yes, we're fully insured, with public liability cover in place for every job.";
const AREAS = 'We cover Nottingham and the surrounding areas, Beeston and West Bridgford included.';
const KB_ROWS = [
  { id: 'kb-insured', approvedWords: INSURED, reviewed: true },
  { id: 'kb-areas', approvedWords: AREAS, reviewed: true },
];

function opened(body: string): { file: CaseFile; turn: Turn } {
  const r = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return { file: r.value, turn: r.value.turns[0]! };
}

/** A question no reviewed row answers, held the way the desk holds one: under its own words, naming the row that is missing. */
function holdNoSource(file: CaseFile, turn: Turn, asked: string): HeldItem {
  const r = holdItem(file, {
    approver: BEN,
    asked,
    reason: `no_source: ${asked}`,
    missing: missingFor('no_source', asked),
    exception: 'no_source',
    turnId: turn.id,
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

function guard(file: CaseFile, turn: Turn, reply: string, kbIds: string[] = []) {
  return runGuards({
    file,
    party: file.parties[0]!,
    turn,
    reply,
    factIds: [],
    kbIds,
    kbRows: KB_ROWS.filter((r) => kbIds.includes(r.id)),
    fixedLines: [],
    proposedSubject: null,
    liveQuoteRefs: new Set(),
  });
}

describe('held items on the conversation', () => {
  it('holds exactly the one part no row answers, names the missing row, flags it, and a reply that says nothing about it passes', () => {
    const { file, turn } = opened('Are you insured? Do you cover Beeston? And do you lay patio slabs?');
    const item = holdNoSource(file, turn, 'do you lay patio slabs?');

    // Exactly one held item, naming the missing row, with what was asked.
    expect(file.held).toHaveLength(1);
    expect(file.held[0]).toMatchObject({
      exception: 'no_source',
      asked: 'do you lay patio slabs?',
      approver: BEN,
      missing: { kind: 'row' },
    });
    expect(item.missing.name).toContain('patio slabs');
    expect(heldKindOf(item)).toBe('no_source');
    expect(conversationItems(file).map((i) => i.id)).toEqual([item.id]);

    // The flag record carries it with what was asked (ruling 165).
    expect(file.flags).toEqual([
      expect.objectContaining({
        kind: 'held',
        itemId: item.id,
        asked: 'do you lay patio slabs?',
        missing: item.missing,
      }),
    ]);
    expect(invariantViolations(file)).toEqual([]);

    // The reply answers the other two and says nothing of the held part.
    const said = guard(file, turn, `${INSURED}\n\n${AREAS}`, ['kb-insured', 'kb-areas']);
    expect(said.guards.held_part).toEqual({ result: 'pass', note: null });
    expect(said.failures).toEqual([]);

    // Speaking of the held part is refused, whatever it says.
    const spoke = guard(file, turn, `${INSURED}\n\nPatio slabs are something we lay too.`, ['kb-insured']);
    expect(spoke.guards.held_part.result).toBe('fail');
  });

  it('a later unanswerable question adds a second item, and releasing one leaves the other open', () => {
    const { file, turn } = opened('Are you insured? Do you cover Beeston? And do you lay patio slabs?');
    const patio = holdNoSource(file, turn, 'do you lay patio slabs?');
    const second = appendTurn(file, {
      at: '2026-09-11T10:05:00.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'text',
      body: 'Can you take an old sofa away too?',
      media: [],
      runId: null,
      approver: null,
    });
    if (!second.ok) throw new Error(second.reason);
    holdNoSource(file, second.value, 'can you take an old sofa away?');
    expect(file.held.map((i) => i.asked)).toEqual([
      'do you lay patio slabs?',
      'can you take an old sofa away?',
    ]);
    expect(file.flags.map((f) => f.asked)).toEqual([
      'do you lay patio slabs?',
      'can you take an old sofa away?',
    ]);

    // With two open, words that name no item release neither (ruling 247).
    expect(releaseItems(file, BEN, 'Yes, we lay patio slabs.').ok).toBe(false);
    expect(file.held).toHaveLength(2);

    // The patio item is answered on its own; the sofa item stays open, and the flag record keeps both.
    const released = releaseItems(file, BEN, 'Yes, we lay patio slabs.', [patio.id], {
      now: () => new Date('2026-09-11T10:10:00.000Z'),
    });
    if (!released.ok) throw new Error(released.reason);
    expect(released.value.map((r) => r.itemId)).toEqual([patio.id]);
    expect(file.held.map((i) => i.asked)).toEqual(['can you take an old sofa away?']);
    expect(file.flags).toHaveLength(2);
    expect(invariantViolations(file)).toEqual([]);
  });

  it('one turn with two parts no row answers holds each as its own item, each in the flag record', () => {
    const { file, turn } = opened('Do you lay patio slabs? Can you take an old sofa away?');
    holdNoSource(file, turn, 'do you lay patio slabs?');
    holdNoSource(file, turn, 'can you take an old sofa away?');
    expect(file.held.map((i) => i.asked)).toEqual([
      'do you lay patio slabs?',
      'can you take an old sofa away?',
    ]);
    expect(file.flags.map((f) => [f.kind, f.asked])).toEqual([
      ['held', 'do you lay patio slabs?'],
      ['held', 'can you take an old sofa away?'],
    ]);
    expect(invariantViolations(file)).toEqual([]);
  });

  it('the same part raised again while it is open is that item, flagged once', () => {
    const { file, turn } = opened('Do you lay patio slabs?');
    const first = holdNoSource(file, turn, 'do you lay patio slabs?');
    const again = holdNoSource(file, turn, 'do you lay patio slabs?');
    expect(again.id).toBe(first.id);
    expect(file.held).toHaveLength(1);
    expect(file.flags).toHaveLength(1);
  });
});
