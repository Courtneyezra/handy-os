/**
 * The brief as the gate reads it (`gateBriefOf`): a field taken from a message with no photo or video
 * is words alone, and a field the taxonomy settles by a photo then needs an explicit answer (the
 * local messaging bench, 23 Oct 2026: "Its just a normal door" passed door_type at 0.75).
 */
import { describe, expect, it } from 'vitest';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { gate } from '@handy-os/domain';
import { leadCase, thread } from '../tools/lead/test-case';
import { scopingStillNeeded } from '../tools/lead/tools';
import type { LeadBrief } from '../tools/lead/types';
import { gateBriefOf } from './desk-case';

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
