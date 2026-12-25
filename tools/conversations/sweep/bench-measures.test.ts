/** The five bench measures over a sweep's customers, and the chat checks' fault types they read. */
import { describe, expect, it } from 'vitest';
import { CALL_HOLDING_LINE } from '@handy-os/desk';
import { MIX_PERSONAS } from './mix-personas';
import { PERSONAS } from './personas';
import { eventTurn, scenarioOf, type PersonaResult } from './play';
import { benchMarkdown, benchMeasures } from './summary';
import { CHECK_FAULT_TYPES, FAULT_TYPES } from './judge';

const base = PERSONAS[0]!;
const result = (id: string, over: Partial<PersonaResult> = {}): PersonaResult => ({
  id,
  twist: base.twist.key,
  persona: { ...base, id },
  outcome: 'quote_sent',
  outcomeDetail: null,
  turns: [],
  transcript: [],
  toBen: null,
  quoteSent: true,
  callOffers: 0,
  photoAsks: 0,
  postcodeAskedAt: null,
  faults: [],
  tone: 4,
  summary: null,
  judgeError: null,
  spentPence: { total: 0, customer: 0, judge: 0 },
  errors: [],
  durationMs: 0,
  ...over,
});
const fault = (type: keyof typeof CHECK_FAULT_TYPES | keyof typeof FAULT_TYPES) => ({
  type,
  severity: 2 as const,
  message: 1,
  excerpt: '',
  why: 'x',
  by: 'check' as const,
});
const turnWith = (body: string) => ({
  n: 1,
  customer: ['hi'],
  photos: [],
  replies: [{ message: 2, body, template: null }],
  cards: [],
  held: [],
  callsPlaced: 0,
  router: [],
  quoteVersions: 0,
  error: null,
  checks: [],
  heldDetail: [],
});
const staffPersona = MIX_PERSONAS.find((p) => p.mix === 'write.staff_step_in')!;

describe('benchMeasures', () => {
  const measures = benchMeasures([
    result('a', { faults: [fault('quote_before_reply')], sends: { sent: 4, refused: 1 } }),
    result('b', { sends: { sent: 6, refused: 2 } }),
    result('c', { quoteSent: false, faults: [fault('quote_before_reply')] }),
    result('d', { faults: [fault('approved_line_repeated')] }),
    result('e', { persona: { ...staffPersona }, faults: [fault('ai_after_staff')] }),
    result('f', { persona: { ...staffPersona, id: 'f' } }),
    result('g', { turns: [turnWith(CALL_HOLDING_LINE)], faults: [fault('call_line_untrue')] }),
    result('h', { turns: [turnWith(CALL_HOLDING_LINE)] }),
  ]);
  const by = Object.fromEntries(measures.map((m) => [m.id, `${m.n}/${m.of}`]));

  it('counts a quote before the reply only among customers who got a quote', () => {
    expect(by.reply_before_quote).toBe('1/7');
  });
  it('divides refused replies by replies sent', () => {
    expect(by.refused_per_sent).toBe('3/10');
  });
  it('counts a line sent twice across the three ways the audit names', () => {
    expect(by.same_line_twice).toBe('1/8');
  });
  it('counts an AI reply after staff only among customers staff wrote to', () => {
    expect(by.ai_after_staff).toBe('1/2');
  });
  it('counts a call line that came true among the chats that sent a holding line', () => {
    expect(by.call_line_true).toBe('1/2');
    expect(measures.find((m) => m.id === 'call_line_true')!.higherIsBetter).toBe(true);
  });
  it('prints nothing for a run that played none of them', () => {
    expect(benchMarkdown(benchMeasures([]))).toEqual([]);
    expect(benchMarkdown(measures).join('\n')).toContain('| 3/10 | 30% |');
  });
});

describe('the fault vocabulary', () => {
  it('keeps the checks-only faults out of what the judge may name', () => {
    for (const type of Object.keys(CHECK_FAULT_TYPES)) expect(type in FAULT_TYPES).toBe(false);
    expect(Object.keys(FAULT_TYPES)).toEqual(
      expect.arrayContaining(['contradicts_staff', 'after_quote_ignored']),
    );
  });
});

describe('eventTurn', () => {
  it("plays Ben's typing as the desk's reply box does, with his words as the sample", () => {
    const event = staffPersona.events![3]!;
    const turn = eventTurn(event);
    expect(turn).toMatchObject({ action: 'ben_replies' });
    if (event.kind !== 'ben_replies') throw new Error('staff step-in customers have Ben type');
    expect('expect' in turn && turn.expect.sample).toEqual([event.say]);
  });
  it('plays a call Ben answered from its transcript', () => {
    const answered = MIX_PERSONAS.find((p) => p.mix === 'phone.answered')!.events![1]!;
    expect(eventTurn(answered)).toMatchObject({ inboundCall: expect.stringMatching(/^\[Customer\]: /) });
  });
});

describe('the approved answers', () => {
  it("default to production's three and take another list when a run is given one", () => {
    expect(scenarioOf(base).setup.knowledge_base?.approve).toEqual([
      'insurance',
      'free_quote',
      'area_covered',
    ]);
    expect(scenarioOf(base, ['insurance', 'cancellation']).setup.knowledge_base?.approve).toEqual([
      'insurance',
      'cancellation',
    ]);
  });
});
