/**
 * Ready follows from the case, not from the lead saying so (the architecture check's gap 1; the
 * captain, 30 Oct 2026: "for 1 ai saying so should become state?"). After the turn, code moves a
 * scoping case to ready when the gate passes, the postcode is in, no question is open and the reply
 * asks nothing (rulings 3 and 268).
 */
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { gate } from '@handy-os/domain';
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { configFor, leadCase, thread } from '../tools/lead/test-case';
import type { LeadCase, LeadPorts } from '../tools/lead/types';
import { gateBriefOf } from './desk-case';
import { READY_LINE, runLeadTurn } from './loop';

const scoped = (lines: Parameters<typeof thread>, over: Partial<LeadCase> = {}) =>
  leadCase({
    thread: thread(...lines),
    brief: {
      category: 'tap_replacement',
      fields: {
        job_type: { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 },
        tap_type: { value: 'mixer', confidence: 0.95, evidence: 1 },
        under_sink_access: { value: true, confidence: 0.95, evidence: 1 },
        isolation_valve: { value: true, confidence: 0.95, evidence: 1 },
        postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 3 },
      },
      questions: [],
    },
    ...over,
  });

const ports: LeadPorts = {
  knowledge: () => [],
  gate: (brief, c) => {
    const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
    return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
  },
};

async function play(c: LeadCase, tools: { name: string; input: Record<string, unknown> }[]) {
  const client = new FakeModelClient({
    lead: ({ n }) =>
      n === 1 ? { tools } : { final: { rationale: 'answered', outcome: 'replied', declined: false } },
  });
  return runLeadTurn({
    leadCase: c,
    config: configFor('chat_scoping'),
    trigger: 'inbound',
    ports: { ...ports, escalate: async () => ({ ok: true as const }) },
    client,
    context: { caseId: 'c', turnId: 't', runId: 'r' },
    now: new Date('2026-10-20T10:00:00Z'),
  });
}

const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
const lines: Parameters<typeof thread> = [
  ['customer', 'New kitchen mixer tap please, plenty of room, the valve works'],
  ['agent', "What's the postcode for the job?"],
  ['customer', 'NG9 2AB'],
];
const readied = (r: Awaited<ReturnType<typeof play>>) =>
  r.effects.some((e) => e.kind === 'transition' && e.to === 'ready');

describe('the move to ready, made by code', () => {
  it('follows the turn when the gate passes, the postcode is in, nothing is open and the reply asks nothing', async () => {
    const r = await play(scoped(lines, { settledQuestions: ['q2.1'] }), [send('Lovely, thanks.')]);
    expect(readied(r)).toBe(true);
    expect(r.toolCalls.find((c) => c.name === 'transition')?.preconditions).toContain('ready_by_code');
    // The customer hears their price is coming, in the reply's last bubble.
    expect(r.reply?.text).toBe(`Lovely, thanks.\n\n${READY_LINE}`);
  });

  it('says the price is coming when the lead promised it without the move, and the send refused it', async () => {
    const r = await play(scoped(lines, { settledQuestions: ['q2.1'] }), [
      send("Thanks, we'll get your price over shortly."),
    ]);
    expect(r.toolCalls.find((c) => c.name === 'send_message')?.refused).toMatch(/moved to ready/);
    expect(readied(r)).toBe(true);
    expect(r.reply?.text).toBe(READY_LINE);
  });

  it('adds nothing to a reply that already says the price is coming', async () => {
    const r = await play(scoped(lines, { settledQuestions: ['q2.1'] }), [
      { name: 'transition', input: { to_stage: 'ready' } },
      send("Thanks, we'll get your price over shortly."),
    ]);
    expect(readied(r)).toBe(true);
    expect(r.toolCalls.filter((c) => c.preconditions.includes('ready_by_code'))).toEqual([]);
    expect(r.reply?.text).toBe("Thanks, we'll get your price over shortly.");
  });

  it('waits while the reply asks something, a question is open, or the gate fails', async () => {
    expect(readied(await play(scoped(lines, { settledQuestions: ['q2.1'] }), [send('Is it a mixer?')]))).toBe(
      false,
    );
    const open = scoped([
      ['customer', 'New kitchen mixer tap please. NG9 2AB'],
      ['agent', 'Is there plenty of room under the sink?'],
      ['customer', 'Cheers'],
    ]);
    expect(readied(await play(open, [send('No worries.')]))).toBe(false);
    const unscoped = scoped(lines, { settledQuestions: ['q2.1'] });
    delete unscoped.brief.fields.tap_type;
    expect(readied(await play(unscoped, [send('Lovely, thanks.')]))).toBe(false);
  });

  it('leaves a turn that handed the case to Ben as it is', async () => {
    const r = await play(scoped(lines, { settledQuestions: ['q2.1'] }), [
      { name: 'escalate', input: { target: 'ben', reason: 'complaint', note: 'unhappy with a past job' } },
      send("Sorry to hear that. We'll look into it."),
    ]);
    expect(readied(r)).toBe(false);
  });

  it.each([
    ['Not sure about the isolation valve. NG9 2AB', true],
    ['Next week would suit me. NG9 2AB', true],
    ["I haven't decided on the paint finish yet. NG9 2AB", true],
    ["I've not made up my mind about the valve. NG9 2AB", true],
    ['Not ready to go ahead', false],
    ["I'm not ready for the work yet", false],
    ["haven't decided yet", false],
    ['The paint finish is not decided yet. NG9 2AB', true],
    ['The isolation valve is not ready yet. NG9 2AB', true],
    ['Stop the messages for now', false],
    ["I haven't decided whether to go ahead", false],
    ["I just haven't decided yet", false],
    ["I'll come back to you next month about the shed", false],
    ['Stop the messages for the time being', false],
  ])('respects work deferral rather than detail uncertainty: %s', async (text, ready) => {
    const c = scoped([...lines.slice(0, 2), ['customer', text]], { settledQuestions: ['q2.1'] });
    if (text.includes('about the shed')) c.brief.fields.job_type!.value = 'repair the shed';
    expect(readied(await play(c, [send('Thanks for letting us know.')]))).toBe(ready);
  });

  it.each([
    "I haven't decided on the paint finish yet. NG9 2AB",
    "Please go ahead with the quote. I'll come back to you next week about the paint finish.",
    'The paint finish is not decided yet. NG9 2AB',
    'The paint finish is not sure yet. NG9 2AB',
  ])('readies a complete painting brief when only the finish is undecided: %s', async (text) => {
    const c = scoped(
      [
        ['customer', 'Paint the bedroom walls, 3 by 4 metres, I supply the paint'],
        ['agent', 'What finish is there now?'],
        ['customer', text],
      ],
      {
        settledQuestions: ['q2.1'],
        brief: {
          category: 'painting',
          fields: Object.fromEntries(
            Object.entries({
              job_type: 'paint bedroom',
              paint_surfaces: 'walls',
              room_size: '3 by 4 metres',
              customer_supplies_paint: true,
              postcode: 'NG9 2AB',
            }).map(([key, value]) => [key, { value, confidence: 0.95, evidence: 1 }]),
          ),
          questions: [],
        },
      },
    );
    expect(readied(await play(c, [send('Thanks for letting us know.')]))).toBe(true);
  });

  it('makes no move of its own when the customer puts it off (ruling 8)', async () => {
    const c = scoped(
      [
        ['customer', 'New kitchen mixer tap please, plenty of room, the valve works. NG9 2AB'],
        ['agent', 'Lovely, thanks.'],
        ['customer', "Things are hectic, I'll come back to you next month"],
      ],
      { settledQuestions: [] },
    );
    const r = await play(c, [send("No worries at all, just message us when you're ready.")]);
    expect(readied(r)).toBe(false);
    expect(r.reply?.text).toBe("No worries at all, just message us when you're ready.");
  });
});
