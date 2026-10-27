/**
 * Contract 2 invariants: every send cites facts on the file; every fact has a source; no subject
 * is asked twice unanswered; the stage history is a walk through the stages; a held file has a
 * named approver; two parties never share a channel address; turns are append only.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/case-file.test.ts`, with the shorthands of
 * its `case-file-test-helpers.ts` beside the tests that use them. The system-turn case went with
 * the system turns, which were not lifted.
 */
import { describe, expect, it } from 'vitest';
import {
  INTERNAL_FACT_KEYS,
  addParty,
  amendTurn,
  answered,
  appendTurn,
  ask,
  conversationCost,
  flagRefusedReply,
  holdItem,
  invariantViolations,
  isReady,
  itemsAnsweredBy,
  jobConfirmedOnConversation,
  keepItem,
  measureSend,
  open,
  recordFact,
  recordRoute,
  recordRun,
  recordSend,
  releaseItem,
  releaseItems,
  runsOf,
  setIntent,
  setStage,
  stageMoveAllowed,
  thanked,
  thanked as thank,
  turnAsRead,
  turnIndex,
  turnsAsRead,
  upgradeCaseFile,
  type ApproverSlot,
  type CaseFile,
  type CaseFileDeps,
  type HeldItem,
  type HoldRelease,
  type Intent,
  type Outcome,
} from './case-file';
import { leadItemOf } from './hold-reasons';
import type { ResolveResult } from './identity';
import { CALL_RECORD_KEY } from './record-types';

type ResolveOk = Extract<ResolveResult, { ok: true }>;

/** The keys a call's reader writes under the call's record. */
const CALL_RECORD_FACT = {
  summary: `${CALL_RECORD_KEY}:summary`,
  actionPoint: `${CALL_RECORD_KEY}:action_point`,
} as const;

/** Releases every open item with the approver's words, naming each, as closing the file by hand does. */
function release(
  file: CaseFile,
  approver: ApproverSlot,
  words: string,
  deps: CaseFileDeps = {},
): Outcome<HoldRelease[]> {
  return releaseItems(
    file,
    approver,
    words,
    file.held.map((i) => i.id),
    deps,
  );
}

/** The open items read as one card, the way a test that predates held items reads them; null when nothing is held. */
function holdView(of: { held: HeldItem[] } | null | undefined) {
  const held = of?.held ?? [];
  const first = held[0];
  if (!first) return null;
  const lead = leadItemOf(held) ?? first;
  return {
    approver: first.approver,
    reason: held.map((i) => i.reason).join('; '),
    exception: lead.exception,
    since: first.since,
    draft: null,
    failures: Array.from(new Set(held.flatMap((i) => i.failures))),
    items: held,
  };
}

function opened(): CaseFile {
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
    } as ResolveOk,
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: {
      at: '2026-09-11T10:00:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Hi, leaking tap',
      media: [],
    },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

describe('open', () => {
  it('opens at first contact with the party, the first turn and the window opened by it', () => {
    const f = opened();
    expect(f.stage).toBe('first_contact');
    expect(f.turns).toHaveLength(1);
    expect(f.parties[0]!.channels[0]).toEqual({
      kind: 'whatsapp',
      address: '+447700900942',
      lastInboundAt: '2026-09-11T10:00:00.000Z',
    });
    expect(invariantViolations(f)).toEqual([]);
  });
  it('refuses identity candidates', () => {
    const r = open({
      identity: { ok: false, reason: 'candidates', candidates: [] },
      channel: 'whatsapp',
      address: 'x',
      firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: 'hi', media: [] },
    });
    expect(r.ok).toBe(false);
  });
});

describe('turns', () => {
  it('are append only, in order, from a party on the file, and an outbound one carries a run id and approver', () => {
    const f = opened();
    expect(
      appendTurn(f, {
        at: '2026-09-11T10:01:00.000Z',
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'nobody',
        kind: 'text',
        body: 'x',
        media: [],
        runId: null,
        approver: null,
      }).ok,
    ).toBe(false);
    expect(
      appendTurn(f, {
        at: '2026-09-11T09:59:00.000Z',
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'text',
        body: 'x',
        media: [],
        runId: null,
        approver: null,
      }).ok,
    ).toBe(false);
    expect(
      appendTurn(f, {
        at: '2026-09-11T10:01:00.000Z',
        channel: 'whatsapp',
        direction: 'outbound',
        partyId: 'p1',
        kind: 'text',
        body: 'x',
        media: [],
        runId: null,
        approver: null,
      }).ok,
    ).toBe(false);
    expect(
      appendTurn(f, {
        at: '2026-09-11T10:01:00.000Z',
        channel: 'whatsapp',
        direction: 'outbound',
        partyId: 'p1',
        kind: 'text',
        body: 'x',
        media: [],
        runId: 'run_1',
        approver: 'agent.comms_v2',
      }).ok,
    ).toBe(true);
    expect(f.turns).toHaveLength(2);
  });
});

describe('stage', () => {
  it('walks the stages only through the allowed moves, and ready needs type and location', () => {
    const f = opened();
    expect(setStage(f, 'ready', 'x').ok).toBe(false);
    expect(setStage(f, 'scoping', 'first reply').ok).toBe(true);
    expect(setStage(f, 'ready', 'job and location').ok).toBe(false);
    recordFact(f, {
      key: 'job_type',
      value: 'leaking tap',
      source: { kind: 'thread', turnId: f.turns[0]!.id },
      by: 'scoping',
    });
    recordFact(f, {
      key: 'location',
      value: 'NG9 2AB',
      source: { kind: 'thread', turnId: f.turns[0]!.id },
      by: 'scoping',
    });
    expect(isReady(f)).toBe(true);
    expect(setStage(f, 'ready', 'job and location').ok).toBe(true);
    expect(setStage(f, 'booked', 'skip').ok).toBe(false);
    expect(stageMoveAllowed('ready', 'scoping')).toBe(true);
    expect(stageMoveAllowed('quoted', 'first_contact')).toBe(false);
    expect(stageMoveAllowed('scoping', 'done')).toBe(true);
    expect(invariantViolations(f)).toEqual([]);
  });

  it('takes a move to the stage the file is already at as a no-op, recording nothing', () => {
    const f = opened();
    expect(setStage(f, 'scoping', 'first reply').ok).toBe(true);
    for (const key of ['job_type', 'location'])
      recordFact(f, {
        key,
        value: key === 'location' ? 'NG9 2AB' : 'leaking tap',
        source: { kind: 'thread', turnId: f.turns[0]!.id },
        by: 'scoping',
      });
    expect(setStage(f, 'ready', 'the gate passed').ok).toBe(true);
    const history = f.stageHistory.length;
    // The sweep, 27 Oct 2026 (s004): a second move to ready on the turn was held as a refusal.
    expect(setStage(f, 'ready', 'the gate passed again').ok).toBe(true);
    expect(f.stage).toBe('ready');
    expect(f.stageHistory).toHaveLength(history);
    expect(invariantViolations(f)).toEqual([]);
  });
});

describe('facts', () => {
  it('refuses a fact without a source, and a figure not from a quote line or the customer record', () => {
    const f = opened();
    expect(recordFact(f, { key: 'job_type', value: 'tap', source: null, by: 'scoping' }).ok).toBe(false);
    expect(
      recordFact(f, { key: 'price', value: '£120', source: { kind: 'thread', turnId: 't' }, by: 'scoping' })
        .ok,
    ).toBe(false);
    // Liveness is checked at record as well as at the guard (drift row 6.2): a quote line's figure needs its quote read live.
    expect(
      recordFact(f, {
        key: 'labour',
        value: '£120.00',
        source: { kind: 'quote_line', quoteRef: 'q1', line: 'labour' },
        by: 'quoting',
      }).ok,
    ).toBe(false);
    expect(
      recordFact(f, {
        key: 'labour',
        value: '£120.00',
        source: { kind: 'quote_line', quoteRef: 'q1', line: 'labour' },
        by: 'quoting',
        liveQuoteRefs: new Set(['q2']),
      }).ok,
    ).toBe(false);
    expect(
      recordFact(f, {
        key: 'labour',
        value: '£120.00',
        source: { kind: 'quote_line', quoteRef: 'q1', line: 'labour' },
        by: 'quoting',
        liveQuoteRefs: new Set(['q1']),
      }).ok,
    ).toBe(true);
    expect(
      recordFact(f, {
        key: 'prefers_text',
        value: 'true',
        source: { kind: 'thread', turnId: f.turns[0]!.id },
        by: 'scoping',
      }).ok,
    ).toBe(true);
    expect(f.parties[0]!.prefersText).toBe(true);
  });

  it("keeps a figure in Ben's record of his call from its turn, and nowhere else (`§nets` R9)", () => {
    const f = opened();
    const source = { kind: 'thread' as const, turnId: f.turns[0]!.id };
    const value = 'Rang to confirm the £85 quote; customer to pay the £50 deposit';
    expect(recordFact(f, { key: CALL_RECORD_FACT.summary, value, source, by: 'call_reader' }).ok).toBe(true);
    expect(
      recordFact(f, {
        key: CALL_RECORD_FACT.actionPoint,
        value: 'Customer to pay 50 quid',
        source,
        by: 'call_reader',
      }).ok,
    ).toBe(true);
    // A customer-facing key, and every other internal kind, keep the figure rule.
    for (const key of [
      'job_detail',
      'ben_to_request',
      'quote_accepted',
      'call_recorded_outcome',
      'call_recordings',
    ]) {
      expect(recordFact(f, { key, value, source, by: 'call_reader' }).ok).toBe(false);
    }
  });

  it('keeps no figure in the call record once the record is not internal', () => {
    const keys = INTERNAL_FACT_KEYS as string[];
    const at = keys.indexOf(CALL_RECORD_KEY);
    expect(at).toBeGreaterThanOrEqual(0);
    keys.splice(at, 1);
    try {
      const f = opened();
      expect(
        recordFact(f, {
          key: CALL_RECORD_FACT.summary,
          value: 'Rang to confirm the £85 quote',
          source: { kind: 'thread', turnId: f.turns[0]!.id },
          by: 'call_reader',
        }).ok,
      ).toBe(false);
    } finally {
      keys.splice(at, 0, CALL_RECORD_KEY);
    }
  });
});

describe('the ask ledger', () => {
  it('refuses a second ask of an unanswered subject and a second thank', () => {
    const f = opened();
    expect(ask(f, 'media').ok).toBe(true);
    expect(ask(f, 'media').ok).toBe(false);
    expect(answered(f, 'media').ok).toBe(true);
    expect(ask(f, 'media').ok).toBe(true);
    expect(thank(f, 'media').ok).toBe(true);
    expect(thanked(f, 'media').ok).toBe(false);
    expect(f.ledger).toHaveLength(1);
    expect(invariantViolations(f)).toEqual([]);
  });
});

describe('held items and the flag record (Contract 2; answers 155, 165)', () => {
  const ben = { kind: 'human' as const, id: 'ben' };
  const row = { kind: 'row' as const, name: 'a reviewed knowledge row for the question' };
  it('holds each part as its own item, each with what was asked, why, who may release it, since when and what was missing, and flags every one', () => {
    const f = opened();
    const a = holdItem(f, {
      approver: ben,
      asked: 'Are you insured?',
      reason: 'no_source: insurance',
      missing: row,
      exception: 'no_source',
      turnId: f.turns[0]!.id,
    });
    expect(a.ok).toBe(true);
    expect(f.stage).toBe('first_contact');
    const b = holdItem(f, {
      approver: ben,
      asked: 'Can Ben ring me?',
      reason: 'callback: ring me',
      missing: { kind: 'rule', name: 'answer 143' },
      exception: 'callback',
    });
    expect(b.ok).toBe(true);
    expect(f.held.map((i) => i.asked)).toEqual(['Are you insured?', 'Can Ben ring me?']);
    expect(f.held[0]).toMatchObject({
      reason: 'no_source: insurance',
      approver: ben,
      missing: row,
      exception: 'no_source',
      turnId: f.turns[0]!.id,
    });
    expect(typeof f.held[0]!.since).toBe('string');
    expect(f.flags.map((x) => [x.kind, x.itemId, x.asked, x.missing.kind])).toEqual([
      ['held', f.held[0]!.id, 'Are you insured?', 'row'],
      ['held', f.held[1]!.id, 'Can Ben ring me?', 'rule'],
    ]);
    expect(invariantViolations(f)).toEqual([]);
  });
  it('the same part raised again while open is that item, flagged once', () => {
    const f = opened();
    const a = holdItem(f, {
      approver: ben,
      asked: 'how much?',
      reason: 'money: how much',
      missing: row,
      exception: 'money',
    });
    const again = holdItem(f, {
      approver: ben,
      asked: 'how much?',
      reason: 'money: how much',
      missing: row,
      exception: 'money',
    });
    expect(again.ok && a.ok && again.value.id === a.value.id).toBe(true);
    expect(f.held).toHaveLength(1);
    expect(f.flags).toHaveLength(1);
  });
  it('refuses an item with no reason, nothing asked or nothing named as missing', () => {
    const f = opened();
    expect(holdItem(f, { approver: ben, asked: 'x', reason: ' ', missing: row }).ok).toBe(false);
    expect(holdItem(f, { approver: ben, asked: ' ', reason: 'x', missing: row }).ok).toBe(false);
    expect(
      holdItem(f, { approver: ben, asked: 'x', reason: 'x', missing: { kind: 'row', name: '' } }).ok,
    ).toBe(false);
    expect(f.held).toEqual([]);
  });
  it("releases one item with the approver's words and leaves the other open; the flag record stays", () => {
    const f = opened();
    const a = holdItem(f, {
      approver: ben,
      asked: 'Are you insured?',
      reason: 'no_source: insurance',
      missing: row,
    });
    const b = holdItem(f, {
      approver: ben,
      asked: 'Do you do fencing?',
      reason: 'no_source: fencing',
      missing: row,
    });
    if (!a.ok || !b.ok) throw new Error('not held');
    expect(releaseItem(f, a.value.id, ben, '').ok).toBe(false);
    expect(releaseItem(f, a.value.id, { kind: 'human', id: 'someone' }, 'ok').ok).toBe(false);
    expect(releaseItem(f, a.value.id, { kind: 'rules', id: 'landlord-1', then: ben }, 'ok').ok).toBe(false);
    expect(releaseItem(f, a.value.id, ben, 'Yes, we are insured with AXA.').ok).toBe(true);
    expect(f.held.map((i) => i.id)).toEqual([b.value.id]);
    expect(f.releases[0]).toMatchObject({
      itemId: a.value.id,
      words: 'Yes, we are insured with AXA.',
      asked: 'Are you insured?',
    });
    expect(releaseItem(f, a.value.id, ben, 'again').ok).toBe(false);
    expect(f.flags).toHaveLength(2);
    expect(release(f, ben, 'we do fencing').ok).toBe(true);
    expect(holdView(f)).toBeNull();
    expect(
      holdItem(f, {
        approver: { kind: 'rules', id: 'landlord-1', then: ben },
        asked: 'x',
        reason: 'a rule-based approver is legal',
        missing: row,
      }).ok,
    ).toBe(true);
  });
  it('answer 216: only the approver keeps a money card; the mark is set once, lifted on request, and no other card takes it', () => {
    const f = opened();
    const money = holdItem(f, {
      approver: ben,
      asked: 'how much?',
      reason: 'money: how much?',
      missing: row,
      exception: 'money',
    });
    const other = holdItem(f, {
      approver: ben,
      asked: 'Are you insured?',
      reason: 'no_source: insurance',
      missing: row,
      exception: 'no_source',
    });
    if (!money.ok || !other.ok) throw new Error('not held');
    const at = (iso: string) => ({ now: () => new Date(iso) });
    expect(keepItem(f, other.value.id, ben, true).ok).toBe(false);
    expect(keepItem(f, money.value.id, { kind: 'human', id: 'someone' }, true).ok).toBe(false);
    expect(keepItem(f, 'held_nope', ben, true).ok).toBe(false);
    expect(money.value.kept).toBeUndefined();
    expect(keepItem(f, money.value.id, ben, true, at('2026-09-29T10:00:00.000Z')).ok).toBe(true);
    expect(keepItem(f, money.value.id, ben, true, at('2026-09-29T11:00:00.000Z')).ok).toBe(true);
    expect(money.value.kept).toEqual({ approver: ben, at: '2026-09-29T10:00:00.000Z' });
    expect(keepItem(f, money.value.id, ben, false).ok).toBe(true);
    expect(money.value.kept).toBeUndefined();
    expect(f.held.map((i) => i.id)).toEqual([money.value.id, other.value.id]);
  });
  it('answer 247: naming one releases only it; words naming no item release the one item open, and none while more are open', () => {
    const f = opened();
    const a = holdItem(f, { approver: ben, asked: 'a', reason: 'a', missing: row });
    holdItem(f, { approver: ben, asked: 'b', reason: 'b', missing: row });
    if (!a.ok) throw new Error('not held');
    expect(itemsAnsweredBy(f, [a.value.id]).map((i) => i.reason)).toEqual(['a']);
    expect(releaseItems(f, ben, 'answered', ['nope']).ok).toBe(false);
    expect(itemsAnsweredBy(f)).toEqual([]);
    const unnamed = releaseItems(f, ben, 'answered');
    expect(unnamed.ok).toBe(false);
    if (!unnamed.ok) expect(unnamed.reason).toMatch(/2 items are open; name the one/);
    expect(f.held).toHaveLength(2);
    expect(releaseItems(f, ben, 'answered', [a.value.id]).ok).toBe(true);
    expect(f.held.map((i) => i.reason)).toEqual(['b']);
    const all = releaseItems(f, ben, 'all done');
    expect(all.ok && all.value.length).toBe(1);
    expect(f.held).toEqual([]);
  });
  it('a refused reply is flagged with what was asked and why it was refused, and no draft is kept', () => {
    const f = opened();
    expect(
      flagRefusedReply(f, {
        asked: 'how long will it take?',
        reason: 'guards failed twice: a duration',
        missing: { kind: 'rule', name: 'answer 185' },
      }).ok,
    ).toBe(true);
    expect(f.flags[0]).toMatchObject({
      kind: 'refused_reply',
      asked: 'how long will it take?',
      itemId: null,
    });
    expect(JSON.stringify(f.flags)).not.toContain('draft');
  });
  it('a reply the guards refuse again for the same reason is flagged again, on the one item it already holds', () => {
    const f = opened();
    const refused = {
      approver: ben,
      asked: 'how long will it take?',
      reason: 'guards_refused: a duration',
      missing: { kind: 'rule' as const, name: 'answer 185' },
      flag: 'refused_reply' as const,
    };
    const a = holdItem(f, refused);
    const b = holdItem(f, refused);
    if (!a.ok || !b.ok) throw new Error('not held');
    expect(b.value.id).toBe(a.value.id);
    expect(f.held).toHaveLength(1);
    expect(f.flags.map((x) => [x.kind, x.itemId])).toEqual([
      ['refused_reply', a.value.id],
      ['refused_reply', a.value.id],
    ]);
    holdItem(f, { approver: ben, asked: 'a', reason: 'no_source: a', missing: row });
    holdItem(f, { approver: ben, asked: 'a', reason: 'no_source: a', missing: row });
    expect(f.flags).toHaveLength(3);
  });
  it('a stored file with the old single hold loads as one held item in the flag record', () => {
    const f = opened() as CaseFile & { hold?: unknown };
    const legacy = JSON.parse(JSON.stringify(f));
    delete legacy.held;
    delete legacy.flags;
    delete legacy.intent;
    delete legacy.intentHistory;
    delete legacy.routes;
    delete legacy.amendments;
    legacy.hold = {
      approver: ben,
      reason: 'money: how much',
      exception: 'money',
      since: '2026-09-11T10:01:00.000Z',
      notedOn: false,
      draft: 'held words',
      failures: [],
      superseded: [],
    };
    const up = upgradeCaseFile(legacy);
    expect((up as CaseFile & { hold?: unknown }).hold).toBeUndefined();
    expect(up.held).toHaveLength(1);
    expect(up.held[0]).toMatchObject({
      reason: 'money: how much',
      exception: 'money',
      since: '2026-09-11T10:01:00.000Z',
      approver: ben,
    });
    expect(JSON.stringify(up.held)).not.toContain('held words');
    expect(up.flags.map((x) => x.itemId)).toEqual([up.held[0]!.id]);
    expect(up).toMatchObject({ intent: null, intentHistory: [], routes: [], amendments: [] });
    expect(invariantViolations(up)).toEqual([]);
    expect(upgradeCaseFile(up).held).toHaveLength(1);
  });
});

describe('append only (drift row 6.2)', () => {
  it('a late transcript is an amendment linked to its turn; the turn itself is never edited', () => {
    const f = opened();
    const turn = appendTurn(f, {
      at: '2026-09-11T10:05:00.000Z',
      channel: 'call',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'call_transcript',
      body: '[answered call]\n(no transcript)',
      media: [],
      runId: null,
      approver: null,
    });
    if (!turn.ok) throw new Error(turn.reason);
    const before = JSON.stringify(f.turns);
    const a = amendTurn(f, {
      turnId: turn.value.id,
      kind: 'transcript',
      body: '[answered call]\nCustomer: the tap in NG7 1AB',
      by: 'call_adapter',
    });
    expect(a.ok).toBe(true);
    expect(JSON.stringify(f.turns)).toBe(before);
    expect(f.amendments[0]).toMatchObject({ turnId: turn.value.id, kind: 'transcript' });
    expect(turnAsRead(f, turn.value).body).toContain('NG7 1AB');
    expect(turnsAsRead(f)[1]!.body).toContain('NG7 1AB');
    expect(amendTurn(f, { turnId: 'turn_nope', kind: 'transcript', body: 'x', by: 't' }).ok).toBe(false);
    expect(amendTurn(f, { turnId: turn.value.id, kind: 'transcript', body: ' ', by: 't' }).ok).toBe(false);
    expect(invariantViolations(f)).toEqual([]);
  });
  it('the ask ledger is keyed by the turn each write happened on', () => {
    const f = opened();
    ask(f, 'media');
    expect(f.ledger[0]!.askedTurnId).toBe(f.turns[0]!.id);
    const t2 = appendTurn(f, {
      at: '2026-09-11T10:03:00.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'media',
      body: '',
      media: [],
      runId: null,
      approver: null,
    });
    answered(f, 'media');
    thank(f, 'media');
    expect(f.ledger[0]!.answeredTurnId).toBe(t2.ok ? t2.value.id : null);
    expect(f.ledger[0]!.thankedTurnId).toBe(t2.ok ? t2.value.id : null);
    expect(turnIndex(f, f.ledger[0]!.askedTurnId)).toBeLessThan(turnIndex(f, f.ledger[0]!.answeredTurnId));
  });
});

describe('intent (Contract 2; X2)', () => {
  it('changes only with the turn that caused it, and every change is kept', () => {
    const f = opened();
    expect(f.intent).toBeNull();
    expect(setIntent(f, 'quote_request', f.turns[0]!.id).ok).toBe(true);
    expect(setIntent(f, 'quote_request', f.turns[0]!.id).ok).toBe(false);
    expect(setIntent(f, 'after_quote', 'turn_nope').ok).toBe(false);
    expect(setIntent(f, 'nonsense' as Intent, f.turns[0]!.id).ok).toBe(false);
    expect(setIntent(f, 'after_quote', f.turns[0]!.id).ok).toBe(true);
    expect(f.intent).toBe('after_quote');
    expect(f.intentHistory.map((c) => [c.from, c.to, c.turnId])).toEqual([
      [null, 'quote_request', f.turns[0]!.id],
      ['quote_request', 'after_quote', f.turns[0]!.id],
    ]);
  });
  it("keeps the router's reading of each turn once", () => {
    const f = opened();
    expect(
      recordRoute(f, {
        turnId: f.turns[0]!.id,
        intent: null,
        lanes: ['scoping'],
        exceptions: [],
        nets: [],
        reason: 'turn enquiry',
      }).ok,
    ).toBe(true);
    expect(
      recordRoute(f, {
        turnId: f.turns[0]!.id,
        intent: null,
        lanes: ['service'],
        exceptions: [],
        nets: [],
        reason: 'again',
      }).ok,
    ).toBe(false);
    expect(f.routes).toHaveLength(1);
  });
});

describe('sends', () => {
  it('need a run id and approver, cite only facts on the file, and one run id sends once', () => {
    const f = opened();
    const fact = recordFact(f, {
      key: 'job_type',
      value: 'tap',
      source: { kind: 'thread', turnId: f.turns[0]!.id },
      by: 'scoping',
    });
    const base = {
      partyId: 'p1',
      channel: 'whatsapp' as const,
      windowState: 'open' as const,
      templateId: null,
      bubbles: [{ text: 'hi', gapMs: 1000 }],
      kbIds: [],
      calls: [],
      at: '2026-09-11T10:02:00.000Z',
      mode: 'dry_run' as const,
      partial: false,
      turnId: null,
    };
    expect(recordSend(f, { ...base, runId: '', approver: 'a', factIds: [] }).ok).toBe(false);
    expect(recordSend(f, { ...base, runId: 'r1', approver: '', factIds: [] }).ok).toBe(false);
    expect(recordSend(f, { ...base, runId: 'r1', approver: 'a', factIds: ['fact_nope'] }).ok).toBe(false);
    expect(
      recordSend(f, { ...base, runId: 'r1', approver: 'a', factIds: fact.ok ? [fact.value.id] : [] }).ok,
    ).toBe(true);
    expect(recordSend(f, { ...base, runId: 'r1', approver: 'a', factIds: [] }).ok).toBe(false);
    expect(invariantViolations(f)).toEqual([]);
  });
});

describe('parties', () => {
  it('never share a channel address on one file', () => {
    const f = opened();
    const r = addParty(f, {
      personId: 'p2',
      role: 'landlord',
      name: null,
      canonical: 'phone:+447700900942',
      channels: [{ kind: 'whatsapp', address: '+447700900942', lastInboundAt: null }],
      prefersText: false,
      alreadyRung: false,
      callOffered: false,
    });
    expect(r.ok).toBe(false);
    expect(
      addParty(f, {
        personId: 'p2',
        role: 'landlord',
        name: null,
        canonical: 'email:landlord@example.invalid',
        channels: [{ kind: 'email', address: 'landlord@example.invalid', lastInboundAt: null }],
        prefersText: false,
        alreadyRung: false,
        callOffered: false,
      }).ok,
    ).toBe(true);
    expect(invariantViolations(f)).toEqual([]);
  });
});

describe('runs and cost (the page\'s `§boxes` "Observability, cost tracker"; answer 30)', () => {
  const call = (
    role: 'router' | 'specialist' | 'composer' | 'vision',
    costPence: number | null,
    over: Record<string, unknown> = {},
  ) => ({
    role,
    model: 'claude-sonnet-5',
    effort: null,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costPence,
    durationMs: 400,
    ...over,
  });

  it('keeps a run on the conversation whether or not anything went, and stamps every call with the conversation, turn and run', () => {
    const f = opened();
    const turnId = f.turns[0]!.id;
    const kept = recordRun(f, {
      runId: 'run_1',
      turnId,
      kind: 'turn',
      decision: 'hold',
      calls: [
        call('router', 1),
        call('specialist', 3, { caseId: f.id, turnId, runId: 'run_1' }),
        call('vision', null, { model: 'gemini-x' }),
      ],
      tools: ['scoping.describe_media'],
    });
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept.value).toMatchObject({
      runId: 'run_1',
      turnId,
      kind: 'turn',
      decision: 'hold',
      costPence: 4,
      unpricedCalls: 1,
      durationMs: 1200,
      tools: ['scoping.describe_media'],
    });
    for (const c of kept.value.calls) expect(c).toMatchObject({ caseId: f.id, turnId, runId: 'run_1' });
    expect(runsOf(f)).toHaveLength(1);
    expect(invariantViolations(f)).toEqual([]);
  });

  it("refuses a run kept twice, a turn not on the file, and a call carrying another conversation's id", () => {
    const f = opened();
    expect(
      recordRun(f, { runId: 'run_1', turnId: f.turns[0]!.id, kind: 'turn', decision: 'none', calls: [] }).ok,
    ).toBe(true);
    expect(
      recordRun(f, { runId: 'run_1', turnId: f.turns[0]!.id, kind: 'turn', decision: 'none', calls: [] }),
    ).toMatchObject({ ok: false, reason: 'run run_1 is already kept' });
    expect(
      recordRun(f, { runId: 'run_2', turnId: 'turn_nope', kind: 'turn', decision: 'none', calls: [] }),
    ).toMatchObject({ ok: false, reason: 'the turn is not on the file' });
    expect(
      recordRun(f, {
        runId: 'run_3',
        turnId: null,
        kind: 'background_draft',
        decision: null,
        calls: [call('specialist', 2, { caseId: 'case_other' })],
      }).ok,
    ).toBe(false);
    expect(recordRun(f, { runId: '', turnId: null, kind: 'turn', decision: 'none', calls: [] }).ok).toBe(
      false,
    );
  });

  it("counts the conversation's cost over every run, held turns and a background draft included, plus the sends kept before runs", () => {
    const f = opened();
    const turnId = f.turns[0]!.id;
    recordRun(f, {
      runId: 'run_1',
      turnId,
      kind: 'turn',
      decision: 'send',
      calls: [call('router', 1), call('composer', 5)],
    });
    recordRun(f, {
      runId: 'run_2',
      turnId,
      kind: 'turn',
      decision: 'hold',
      calls: [call('router', 1), call('specialist', 3)],
    });
    recordRun(f, {
      runId: 'run_3',
      turnId,
      kind: 'background_draft',
      decision: null,
      calls: [call('specialist', 7, { model: 'estimator' })],
    });
    recordRun(f, {
      runId: 'run_4',
      turnId,
      kind: 'turn',
      decision: 'none',
      calls: [call('router', 1), call('composer', null, { model: 'unknown-model' })],
    });
    // A send that predates runs (no run of its own) still counts its calls; a send whose run is kept is not counted twice.
    const base = {
      partyId: 'p1',
      channel: 'whatsapp' as const,
      windowState: 'open' as const,
      templateId: null,
      bubbles: [{ text: 'hi', gapMs: 1000 }],
      factIds: [],
      kbIds: [],
      at: '2026-09-11T10:02:00.000Z',
      mode: 'dry_run' as const,
      partial: false,
      turnId: null,
    };
    expect(
      recordSend(f, {
        ...base,
        runId: 'run_1',
        approver: 'agent.comms_v2',
        calls: [call('router', 1), call('composer', 5)],
      }).ok,
    ).toBe(true);
    expect(
      recordSend(f, { ...base, runId: 'run_old', approver: 'agent.comms_v2', calls: [call('composer', 2)] })
        .ok,
    ).toBe(true);
    expect(conversationCost(f)).toEqual({
      costPence: 20,
      calls: 8,
      unpricedCalls: 1,
      runs: 5,
      heldOrSilent: 2,
    });
    expect(conversationCost(opened())).toEqual({
      costPence: null,
      calls: 0,
      unpricedCalls: 0,
      runs: 0,
      heldOrSilent: 0,
    });
  });

  it('measures each send as it is recorded: characters, bubbles and sentences of what went (`§voice`)', () => {
    expect(
      measureSend([
        { text: 'Hi Sam, a leaking tap, got it.', gapMs: 0 },
        { text: 'Whereabouts are you? Is it the kitchen one', gapMs: 0 },
      ]),
    ).toEqual({ characters: 72, bubbles: 2, sentences: 3 });
    // The sign-off counts as a bubble the customer got, but neither its characters nor its sentences are the writing.
    expect(measureSend([{ text: 'Sorted, see you Tuesday.\nThanks\nBen', gapMs: 0 }])).toEqual({
      characters: 24,
      bubbles: 1,
      sentences: 1,
    });
    expect(
      measureSend([
        { text: 'Sorted, see you Tuesday.', gapMs: 0 },
        { text: 'Thanks\nBen', gapMs: 0 },
      ]),
    ).toEqual({ characters: 24, bubbles: 2, sentences: 1 });
    // An email letter: the adapter's greeting and close are not the writing either.
    expect(
      measureSend([
        { text: 'Hi Sam,\n\nSorted, see you Tuesday.\n\nThanks,\nBen\nHandy Services', gapMs: 0 },
      ]),
    ).toEqual({ characters: 24, bubbles: 1, sentences: 1 });
    expect(measureSend([])).toEqual({ characters: 0, bubbles: 0, sentences: 0 });
    const f = opened();
    const base = {
      partyId: 'p1',
      channel: 'whatsapp' as const,
      windowState: 'open' as const,
      templateId: null,
      factIds: [],
      kbIds: [],
      calls: [],
      at: '2026-09-11T10:02:00.000Z',
      mode: 'dry_run' as const,
      partial: false,
      turnId: null,
    };
    const sent = recordSend(f, {
      ...base,
      runId: 'run_1',
      approver: 'agent.comms_v2',
      bubbles: [{ text: 'Got it. Whereabouts are you?', gapMs: 0 }],
    });
    expect(sent.ok && sent.value.measure).toEqual({ characters: 28, bubbles: 1, sentences: 2 });
    const own = recordSend(f, {
      ...base,
      runId: 'run_2',
      approver: 'human:ben@example.invalid',
      bubbles: [{ text: 'On it', gapMs: 0 }],
      measure: { characters: 5, bubbles: 1, sentences: 1 },
    });
    expect(own.ok && own.value.measure).toEqual({ characters: 5, bubbles: 1, sentences: 1 });
  });

  it('sums fractions of a penny before rounding once, so a held turn of cheap calls is not read as free', () => {
    const f = opened();
    const turnId = f.turns[0]!.id;
    const held = recordRun(f, {
      runId: 'run_1',
      turnId,
      kind: 'turn',
      decision: 'hold',
      calls: [call('router', 0.1), call('specialist', 0.3), call('specialist', 0.4)],
    });
    expect(held.ok && held.value.costPence).toBe(1);
    // Two held turns at 0.4p each round to 0p apiece, but the conversation is 1.6p, rounded once from its calls.
    const cheap = recordRun(f, {
      runId: 'run_2',
      turnId,
      kind: 'turn',
      decision: 'hold',
      calls: [call('router', 0.2), call('specialist', 0.2)],
    });
    expect(cheap.ok && cheap.value.costPence).toBe(0);
    recordRun(f, {
      runId: 'run_3',
      turnId,
      kind: 'turn',
      decision: 'hold',
      calls: [call('router', 0.2), call('specialist', 0.2)],
    });
    expect(conversationCost(f).costPence).toBe(2);
  });

  it('a stored file with no runs reads as none, and the invariants name a run whose calls lost their conversation', () => {
    const f = opened();
    delete (f as Partial<CaseFile>).runs;
    expect(runsOf(f)).toEqual([]);
    expect(conversationCost(f).runs).toBe(0);
    upgradeCaseFile(f);
    expect(f.runs).toEqual([]);
    recordRun(f, {
      runId: 'run_1',
      turnId: f.turns[0]!.id,
      kind: 'turn',
      decision: 'none',
      calls: [call('router', 1)],
    });
    (f.runs![0]!.calls[0] as { caseId?: string }).caseId = 'case_other';
    expect(invariantViolations(f)).toEqual([
      'a router call on run run_1 does not carry this conversation and run',
    ]);
  });
});

describe("readiness (the page's `§nets` R11; X18; answers 3, 167, 175, 186)", () => {
  const at = (n: number) => new Date(Date.parse('2026-09-11T10:00:00.000Z') + n * 60_000).toISOString();
  const inbound = (f: CaseFile, body: string, kind: 'text' | 'call_transcript' = 'text', n = 1) => {
    const r = appendTurn(f, {
      at: at(n),
      channel: kind === 'call_transcript' ? 'call' : 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind,
      body,
      media: [],
      runId: null,
      approver: null,
    });
    if (!r.ok) throw new Error(r.reason);
    return r.value;
  };
  it('"office", "UNKNOWN" or half a postcode is never the location that makes a file ready; a full postcode is (answer 167; `§case study` J)', () => {
    const f = opened();
    recordFact(f, {
      key: 'job_type',
      value: 'three office jobs',
      source: { kind: 'thread', turnId: f.turns[0]!.id },
      by: 'scoping',
    });
    for (const value of ['office', 'OFFICE', 'UNKNOWN', 'NG9', 'the office in Beeston']) {
      recordFact(f, {
        key: 'location',
        value,
        source: { kind: 'thread', turnId: f.turns[0]!.id },
        by: 'scoping',
      });
      expect(isReady(f), value).toBe(false);
    }
    recordFact(f, {
      key: 'location',
      value: 'ng9 2ab',
      source: { kind: 'thread', turnId: f.turns[0]!.id },
      by: 'scoping',
    });
    expect(isReady(f)).toBe(true);
  });
  it('a job and a full postcode read off a call alone never make the file ready; the customer naming the job on the conversation does (answer 186)', () => {
    const f = opened();
    const call = inbound(
      f,
      '[answered inbound call]\nCustomer: my fence panel has blown down, NG9 2AB',
      'call_transcript',
    );
    recordFact(f, {
      key: 'job_type',
      value: 'fence panel blown down',
      source: { kind: 'thread', turnId: call.id },
      by: 'call_reader',
    });
    recordFact(f, {
      key: 'location',
      value: 'NG9 2AB',
      source: { kind: 'thread', turnId: call.id },
      by: 'call_reader',
    });
    expect(jobConfirmedOnConversation(f)).toBe(false);
    expect(isReady(f)).toBe(false);
    // A message that does not name the job confirms nothing.
    inbound(f, "Hi, it's Sam from the call", 'text', 2);
    expect(isReady(f)).toBe(false);
    // The job named again from their own message: confirmed, and ready.
    const said = inbound(f, 'Yes, the fence panel please', 'text', 3);
    recordFact(f, {
      key: 'job_type',
      value: 'fence panel blown down',
      source: { kind: 'thread', turnId: said.id },
      by: 'scoping',
    });
    expect(jobConfirmedOnConversation(f)).toBe(true);
    expect(isReady(f)).toBe(true);
  });
  it('the job question marked answered, on the call or on a customer message after it, confirms nothing: only the job recorded from their turn does', () => {
    const f = opened();
    const call = inbound(
      f,
      '[answered inbound call]\nCustomer: gate hanging off, NG9 2AB',
      'call_transcript',
    );
    recordFact(f, {
      key: 'job_type',
      value: 'gate hanging off',
      source: { kind: 'thread', turnId: call.id },
      by: 'call_reader',
    });
    recordFact(f, {
      key: 'location',
      value: 'NG9 2AB',
      source: { kind: 'thread', turnId: call.id },
      by: 'call_reader',
    });
    answered(f, 'job');
    expect(isReady(f)).toBe(false);
    const said = inbound(f, 'sorry, which job?', 'text', 2);
    answered(f, 'job');
    expect(jobConfirmedOnConversation(f)).toBe(false);
    expect(isReady(f)).toBe(false);
    recordFact(f, {
      key: 'job_type',
      value: 'gate hanging off',
      source: { kind: 'thread', turnId: said.id },
      by: 'scoping',
    });
    expect(isReady(f)).toBe(true);
  });
  it('a job from the conversation with the postcode from the call is ready: the call supplied a fact, the conversation the job', () => {
    const f = opened();
    recordFact(f, {
      key: 'job_type',
      value: 'dead bathroom fan',
      source: { kind: 'thread', turnId: f.turns[0]!.id },
      by: 'scoping',
    });
    const call = inbound(f, '[answered inbound call]\nCustomer: NG9 2AB', 'call_transcript');
    recordFact(f, {
      key: 'location',
      value: 'NG9 2AB',
      source: { kind: 'thread', turnId: call.id },
      by: 'call_reader',
    });
    expect(isReady(f)).toBe(true);
  });
});
