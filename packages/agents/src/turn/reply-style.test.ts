/**
 * Piece 9 of HAO-611: reply style (the captain's answer desk_style = match, 7 Dec 2026). Invented
 * customers only; no model is called.
 */
import { describe, expect, it } from 'vitest';
import { PresentationDirectives } from '@handy-os/contracts';
import { runLeadTool } from '../tools/lead/index';
import { configFor, leadCase, thread, toolContext } from '../tools/lead/test-case';
import { LEAD_TOOLS } from '@handy-os/contracts';
import { renderCase } from './prompt';
import { formalityOf, lengthOf, namesReading } from './reply-style';

const formalThread = thread(
  ['customer', 'Good morning. I am writing to enquire regarding a dripping kitchen tap at my property.'],
  ['agent', 'Is it a mixer tap?'],
  ['customer', 'Yes, it is a mixer tap. Kind regards, Alison'],
);
const casualThread = thread(
  ['customer', 'hey mate my tap is dripping lol'],
  ['agent', 'Is it a mixer tap?'],
  ['customer', "yeah mixer, can't be bothered with it pls sort it"],
);
const plainThread = thread(
  ['customer', 'My kitchen tap drips all the time and the washer looks worn.'],
  ['agent', 'Is it a mixer tap?'],
  ['customer', 'Yes it is a mixer tap with a swivel spout.'],
);

describe('the formality and length readings', () => {
  it('reads formal, casual and neutral from the customer own messages', () => {
    expect(formalityOf(formalThread)).toBe('formal');
    expect(formalityOf(casualThread)).toBe('casual');
    expect(formalityOf(plainThread)).toBe('neutral');
  });

  it('never reads the agent or Ben, and does not guess from too little', () => {
    const agentFormal = thread(
      ['customer', 'my tap drips'],
      ['agent', 'Good morning. Kind regards, we would be grateful if you could advise regarding the tap.'],
      ['ben', 'Dear customer, kind regards, further to your enquiry'],
    );
    expect(formalityOf(agentFormal)).toBe('neutral');
    expect(formalityOf([])).toBe('neutral');
  });

  it.each([
    'oh dear the toilet is blocked again and the water is rising',
    'The U bend under the sink is leaking and the floor is wet',
    'We need a yo-yo blind fitted in the spare bedroom this week',
    'I should be in all day Friday if someone can come round',
    'Please could you have a look at the dripping kitchen tap',
  ])('does not misread the ordinary words in %j', (text) => {
    expect(formalityOf(thread(['customer', text]))).toBe('neutral');
  });

  it('reads a letter opening and a lower-case texting word', () => {
    expect(
      formalityOf(thread(['customer', 'Dear Handy Services, my tap drips and needs a new washer'])),
    ).toBe('formal');
    expect(formalityOf(thread(['customer', 'can u fit a new washer to my dripping kitchen tap']))).toBe(
      'casual',
    );
  });

  it('reads how long they write', () => {
    expect(lengthOf(thread(['customer', 'tap drips'], ['customer', 'yes mixer']))).toBe('terse');
    expect(lengthOf(plainThread)).toBe('ordinary');
    expect(lengthOf(thread(['customer', Array(45).fill('word').join(' ')]))).toBe('full');
    expect(lengthOf([])).toBe('ordinary');
  });
});

const directives = (detail: 'concise' | 'standard' | 'detailed', tone: 'plain' | 'reassuring') =>
  PresentationDirectives.parse({
    version: 1,
    pictureVersion: 1,
    leadWith: 'standard',
    detail,
    tone,
    channel: 'current',
    showProof: [],
    concernAnswers: [],
    payerNote: 'none',
    evidenceIds: [],
  });

describe('the style rules in the lead prompt', () => {
  const rendered = (c: ReturnType<typeof leadCase>) => renderCase(c, 'inbound', configFor('chat_scoping'));

  it.each([
    ['concise', 'plain', 'Detail concise: one fact or one question per bubble', 'Tone plain'],
    [
      'detailed',
      'reassuring',
      'Detail detailed: give the reason beside the answer',
      'Tone reassuring: when they raise a worry',
    ],
    ['standard', 'plain', 'Detail standard: the answer, then at most one line', 'Tone plain'],
  ] as const)('says what %s detail and %s tone do', (detail, tone, detailRule, toneRule) => {
    const text = rendered(leadCase({ thread: plainThread, presentation: directives(detail, tone) }));
    expect(text).toContain(detailRule);
    expect(text).toContain(toneRule);
  });

  it('carries the formality of the customer and puts the house rules line after the style lines', () => {
    const text = rendered(leadCase({ thread: formalThread }));
    expect(text).toContain('Formality formal: fuller sentences');
    const at = (line: string) => text.indexOf(line);
    expect(at('The house rules win over every line above')).toBeGreaterThan(at('Formality formal'));
    expect(at('The house rules win over every line above')).toBeGreaterThan(at('Length:'));
    const casual = rendered(leadCase({ thread: casualThread }));
    expect(casual).toContain('Formality casual: relaxed wording');
    expect(casual).not.toContain('Formality formal');
  });

  it('uses the standard rules when no reading reached the case', () => {
    const text = rendered(leadCase({ thread: plainThread }));
    expect(text).toContain('Detail standard');
    expect(text).toContain('Formality neutral');
  });
});

describe('a reply never names the reading', () => {
  const send = (text: string) =>
    runLeadTool(
      'send_message',
      { text, template: null },
      LEAD_TOOLS,
      toolContext(leadCase({ thread: plainThread })),
    );

  it.each([
    "You seem quite formal, so we'll keep it brief.",
    "We've matched your tone, as you prefer short messages.",
    'Based on how you write, we will keep this short.',
    "We've worked from how you've written to us, so this is short.",
    "I'll keep it short as you prefer.",
    'You’re very formal, so we will keep this short.',
    'We’ll keep it short as you’d like.',
    'From how you’ve written, we will keep this brief.',
    "We'll keep replies brief as you'd like.",
  ])('refuses %j', async (text) => {
    expect(namesReading(text)).not.toBeNull();
    expect((await send(text)).refused).toMatch(/how we read them/);
  });

  it.each([
    'Thanks, a mixer tap then. Is it the kitchen one?',
    'A quick fix like that is brief work, and the formal quote comes as a link.',
    'We can keep it short: the washer is usually a quick swap.',
    'From your messages, it sounds like the leak is under the sink.',
    'Based on your messages, we have everything we need to price it.',
    "We'll keep the existing tiles, as you prefer.",
    "We'll match the paint colour you prefer.",
    "We've noted that you prefer text.",
    'As long as the style is similar, we can fit it.',
    "We'll keep you posted by text or call, whichever you prefer.",
    "We'll keep things simple as you'd like, just the one shelf.",
    "We'll keep it simple as you like: white gloss throughout.",
    'We can match your style of skirting board.',
    "We'll match the new handles to your style.",
    "We'll keep your style of tiles throughout.",
  ])('lets the ordinary reply %j through', async (text) => {
    expect(namesReading(text)).toBeNull();
    expect((await send(text)).refused).toBeUndefined();
  });
});
