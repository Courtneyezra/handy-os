/**
 * The brief as the gate reads it (`gateBriefOf`): a field taken from a message with no photo or video
 * is words alone, and a field the taxonomy settles by a photo then needs an explicit answer (the
 * local messaging bench, 23 Oct 2026: "Its just a normal door" passed door_type at 0.75).
 */
import { describe, expect, it } from 'vitest';
import { GATE_TAXONOMY, LEAD_TOOLS } from '@handy-os/contracts';
import { gate } from '@handy-os/domain';
import { runLeadTool } from '../tools/lead/index';
import { configFor, leadCase, thread, toolContext } from '../tools/lead/test-case';
import { scopingStillNeeded } from '../tools/lead/tools';
import type { LeadBrief } from '../tools/lead/types';
import { gateBriefOf } from './desk-case';
import { renderCase } from './prompt';

const door = thread(
  ['customer', 'I need a door planing after new carpets.\n\nI live in carlton'],
  ['agent', 'Is it just the one door, and is it an internal door?'],
  ['customer', 'yes just one door please. How much?'],
  ['agent', 'If you can send a photo of the door, that would help me price it.'],
  ['customer', 'Its just a normal door'],
);
const brief = (doorType: { confidence: number; evidence: number }): LeadBrief => ({
  category: 'door_repair',
  fields: {
    job_type: { value: 'ease door', confidence: 0.95, evidence: 1 },
    fault: { value: 'sticking', confidence: 0.95, evidence: 1 },
    door_type: { value: 'internal', ...doorType },
  },
  questions: [],
});

// The same thread before the customer answered the photo ask: it is not spent yet.
const asking = door.slice(0, 4);

describe('the gate over how a field was evidenced', () => {
  it('reads a photo field inferred from words as missing, and the same reading from a photo as met', () => {
    const inferred = gateBriefOf(
      leadCase({ thread: asking, brief: brief({ confidence: 0.75, evidence: 3 }) }),
    );
    expect(inferred.fields.door_type).toMatchObject({ wordsOnly: true });
    expect(gate(GATE_TAXONOMY, inferred)).toMatchObject({
      verdict: 'fail',
      missing: [expect.objectContaining({ key: 'door_type', evidence: 'photo', confidence: 0.75 })],
    });

    // The lead agent's own readout of what scoping still needs reads it the same way.
    expect(
      scopingStillNeeded(leadCase({ thread: asking, brief: brief({ confidence: 0.75, evidence: 3 }) })).map(
        (f) => f.key,
      ),
    ).toEqual(['door_type']);

    const answered = gateBriefOf(
      leadCase({ thread: asking, brief: brief({ confidence: 0.95, evidence: 3 }) }),
    );
    expect(gate(GATE_TAXONOMY, answered).verdict).toBe('pass');

    const photo = [
      ...door,
      {
        n: 6,
        from: 'customer' as const,
        text: '',
        at: null,
        media: [{ id: 'media-1', kind: 'image' as const, description: 'a white painted internal door' }],
      },
    ];
    const shown = gateBriefOf(leadCase({ thread: photo, brief: brief({ confidence: 0.75, evidence: 6 }) }));
    expect(shown.fields.door_type).toMatchObject({ wordsOnly: false });
    expect(gate(GATE_TAXONOMY, shown).verdict).toBe('pass');
  });

  it('keeps a field words-only when a later customer image concerns something else', () => {
    const c = leadCase({
      thread: [
        ...asking,
        {
          n: 5,
          from: 'customer',
          text: 'Here are the new handles in their packaging',
          at: null,
          media: [{ id: 'handles', kind: 'image', description: 'Packaged door handles' }],
        },
      ],
      brief: brief({ confidence: 0.75, evidence: 3 }),
    });
    expect(gateBriefOf(c).fields.door_type).toMatchObject({ wordsOnly: true });
    expect(gate(GATE_TAXONOMY, gateBriefOf(c))).toMatchObject({
      verdict: 'fail',
      missing: [expect.objectContaining({ key: 'door_type' })],
    });
    expect(scopingStillNeeded(c).map((f) => f.key)).toEqual(['door_type']);
  });

  // The local messaging bench (25 Oct 2026): once the one photo ask is answered without a photo,
  // the description stands and the quote states it as an assumption, so scoping moves on.
  it('takes the photo field from the description once the photo ask is answered without one', () => {
    const c = leadCase({ thread: door, brief: brief({ confidence: 0.75, evidence: 5 }) });
    const result = gate(GATE_TAXONOMY, gateBriefOf(c));
    expect(result).toMatchObject({
      verdict: 'pass',
      missing: [],
      fromDescription: [expect.objectContaining({ key: 'door_type', evidence: 'photo', confidence: 0.75 })],
    });
    expect(scopingStillNeeded(c)).toEqual([]);
  });
});

// The sweep rerun (26 Oct 2026): the quoter reopened the wall, the customer had already said they
// could not tell, and their "not sure" could never count, so the case looped without a quote.
describe('a reopened field the customer could not answer in our terms', () => {
  const rule = GATE_TAXONOMY.categories
    .find((c) => c.id === 'door_repair')!
    .fields.find((f) => f.key === 'door_type')!;
  const reopened = (value: string): LeadBrief => ({
    ...brief({ confidence: 0.9, evidence: 3 }),
    fields: {
      ...brief({ confidence: 0.9, evidence: 3 }).fields,
      door_type: { value, confidence: 0.9, evidence: 3 },
    },
    reopened: { fields: [rule], atRevision: 4, atMessage: 4 },
  });
  it('counts from the message they said it in; an answer in our terms still needs one after the reopen', () => {
    expect(
      gate(GATE_TAXONOMY, gateBriefOf(leadCase({ thread: door, brief: reopened('not_known') }))).verdict,
    ).toBe('pass');
    expect(
      gate(GATE_TAXONOMY, gateBriefOf(leadCase({ thread: door, brief: reopened('internal') }))).verdict,
    ).toBe('fail');
  });
});

// The sweep of 5 Nov 2026 (s013): kitchen cupboard doors, scoped as a door repair. The customer sent
// a photo that did not show what the doors are made of, was asked, and said "think its chipboard".
// Recorded below an explicit answer's 0.9, it did not meet door_type, the question was asked again,
// and the case went to Ben with no quote.
describe('a photo field the customer answered in words when asked', () => {
  const cupboards = (answer: string, ...more: [from: 'agent' | 'customer', text: string][]) => [
    ...thread(
      ['customer', 'Four of my kitchen cupboard doors have dropped and one hinge has pulled out'],
      ['agent', 'If you can send a quick video of the doors, talking us through it, that helps us price it.'],
    ),
    {
      n: 3,
      from: 'customer' as const,
      text: 'here you go',
      at: null,
      media: [
        {
          id: 'media-1',
          kind: 'image' as const,
          description: 'kitchen wall cupboards, two doors hanging low',
        },
      ],
    },
    ...thread(['agent', 'What are the cupboard doors made of?'], ['customer', answer], ...more).map((m) => ({
      ...m,
      n: m.n + 3,
    })),
  ];
  const hedged = (confidence: number, evidence = 5): LeadBrief => ({
    category: 'door_repair',
    fields: {
      job_type: { value: 'fix dropped kitchen cupboard doors', confidence: 0.95, evidence: 1 },
      fault: { value: 'hinge', confidence: 0.95, evidence: 1 },
      door_type: { value: 'chipboard', confidence, evidence },
    },
    questions: [],
  });

  it.each([0.75, 0.5])('takes a hedged answer recorded at %s from their description', (confidence) => {
    const c = leadCase({
      thread: cupboards('think its chipboard'),
      brief: hedged(confidence),
      settledQuestions: ['q4.1'],
    });
    expect(gateBriefOf(c).fields.door_type).toMatchObject({ wordsOnly: true, answered: true });
    expect(gate(GATE_TAXONOMY, gateBriefOf(c))).toMatchObject({
      verdict: 'pass',
      missing: [],
      fromDescription: [expect.objectContaining({ key: 'door_type' })],
    });
    // Nothing is left to ask, so the next step moves on and the question is never put again.
    expect(scopingStillNeeded(c)).toEqual([]);
  });

  it('never asks about it again, in words or for a photo', async () => {
    const c = leadCase({
      thread: cupboards('think its chipboard'),
      brief: hedged(0.75),
      questionsAsked: 1,
      settledQuestions: ['q4.1'],
    });
    const again = await runLeadTool(
      'send_message',
      { text: 'Just to be sure, are the doors made of chipboard or solid wood?', template: null },
      LEAD_TOOLS,
      toolContext(c),
    );
    expect(again.refused).toMatch(/door_type .* is quoted from their description.*never ask about it again/);
    expect(renderCase(c, 'inbound', configFor('chat_scoping'))).toMatch(
      /They answered these in words when we asked, sure or not, so we quote them from what they told us, and the quote says so: door_type/,
    );
  });

  it.each([
    'Are the cupboard doors chipboard or solid wood?',
    'Is it chipboard?',
    'Chipboard, are you sure?',
    'Are the doors made of chipboard or solid wood?',
    'Just to be sure, chipboard?',
    'What are the cupboard doors made of?',
  ])('refuses a repeated material question: %s', async (text) => {
    const c = leadCase({
      thread: cupboards('think its chipboard'),
      brief: hedged(0.75),
      questionsAsked: 1,
      settledQuestions: ['q4.1'],
    });
    const result = await runLeadTool('send_message', { text, template: null }, LEAD_TOOLS, toolContext(c));
    expect(result.refused).toMatch(/never ask.*again/);
  });

  describe.each([0.75, 0.95])('material recorded at %s', (confidence) => {
    it.each([
      'Has the hinge pulled out of the chipboard?',
      'Is the screw hole in the chipboard chipped out?',
    ])('allows a fault question: %s', async (text) => {
      const c = leadCase({
        thread: cupboards('think its chipboard'),
        brief: hedged(confidence),
        questionsAsked: 1,
        settledQuestions: ['q4.1'],
      });
      const result = await runLeadTool('send_message', { text, template: null }, LEAD_TOOLS, toolContext(c));
      expect(result.refused).toBeUndefined();
    });
  });

  describe.each([0.75, 0.95])('multiword material recorded at %s', (confidence) => {
    it.each([
      { text: 'Has the hinge pulled out of the laminated chipboard?', refused: false },
      { text: 'Are the doors laminated chipboard or solid wood?', refused: true },
    ])('checks the material question: $text', async ({ text, refused }) => {
      const brief = hedged(confidence);
      brief.fields.door_type = { value: 'laminated chipboard', confidence, evidence: 5 };
      const c = leadCase({
        thread: cupboards('think its laminated chipboard').map((m) =>
          confidence >= 0.9 ? { ...m, media: [] } : m,
        ),
        brief,
        questionsAsked: 1,
        settledQuestions: ['q4.1'],
      });
      const result = await runLeadTool('send_message', { text, template: null }, LEAD_TOOLS, toolContext(c));
      if (refused) expect(result.refused).toMatch(/never ask.*again/);
      else expect(result.refused).toBeUndefined();
    });
  });

  it('still waits for the one photo ask before a reading from words stands', () => {
    // No photo ask yet: the field is the photo ask's to settle first (the bench, 23 Oct 2026).
    const early = leadCase({
      thread: thread(
        ['customer', 'Four of my kitchen cupboard doors have dropped'],
        ['agent', 'What are the cupboard doors made of?'],
        ['customer', 'think its chipboard'],
      ),
      brief: hedged(0.75, 3),
    });
    expect(gateBriefOf(early).fields.door_type).not.toHaveProperty('answered');
    expect(scopingStillNeeded(early).map((f) => f.key)).toEqual(['door_type']);
    // Said in their opening description, not in answer to a question: an inference, as before.
    const unasked = leadCase({
      thread: cupboards('think its chipboard'),
      brief: hedged(0.75, 1),
      settledQuestions: ['q4.1'],
    });
    expect(gateBriefOf(unasked).fields.door_type).not.toHaveProperty('answered');
    expect(scopingStillNeeded(unasked).map((f) => f.key)).toEqual(['door_type']);
    // A reply that left our question open has not answered it: reminded once, then let go.
    const open = leadCase({ thread: cupboards('how much will it be?'), brief: hedged(0.75) });
    expect(gateBriefOf(open).fields.door_type).not.toHaveProperty('answered');
    expect(scopingStillNeeded(open).map((f) => f.key)).toEqual(['door_type']);
  });
});
