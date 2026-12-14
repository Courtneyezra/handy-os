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
import { lengthOf, namesReading, replyStyleLine } from './reply-style';

const plainThread = thread(
  ['customer', 'My kitchen tap drips all the time and the washer looks worn.'],
  ['agent', 'Is it a mixer tap?'],
  ['customer', 'Yes it is a mixer tap with a swivel spout.'],
);

describe('the length reading', () => {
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

  it('carries the formality the extraction pass read and puts the house rules line after the style lines', () => {
    const text = rendered(leadCase({ thread: plainThread, writingStyle: 'formal' }));
    expect(text).toContain('Formality formal: fuller sentences');
    const at = (line: string) => text.indexOf(line);
    expect(at('The house rules win over every line above')).toBeGreaterThan(at('Formality formal'));
    expect(at('The house rules win over every line above')).toBeGreaterThan(at('Length:'));
    const casual = rendered(leadCase({ thread: plainThread, writingStyle: 'casual' }));
    expect(casual).toContain('Formality casual: relaxed wording');
    expect(casual).not.toContain('Formality formal');
  });

  it('does not read formality from the words itself: only the pass sets it', () => {
    const line = replyStyleLine('standard', 'plain', thread(['customer', 'hey mate pls fix my tap lol']));
    expect(line).toContain('Formality neutral');
  });

  it('uses the standard rules when no reading reached the case', () => {
    const text = rendered(leadCase({ thread: plainThread }));
    expect(text).toContain('Detail standard');
    expect(text).toContain('Formality neutral');
  });
});

describe('the standard version of the tailoring test (HAO-1096 Part 1)', () => {
  const rendered = (c: ReturnType<typeof leadCase>) => renderCase(c, 'inbound', configFor('chat_scoping'));
  const formalThread = thread(
    [
      'customer',
      'Good afternoon. I would be grateful if someone could look at the dripping kitchen mixer tap, which has been leaking from the spout for roughly a fortnight and appears to have worsened since the weekend.',
    ],
    ['agent', 'Is it the hot or the cold side?'],
    ['customer', 'It is the cold side, and I should add that the isolation valve beneath the sink is stiff.'],
  );
  const casualThread = thread(['customer', 'tap drips pls fix'], ['customer', 'mixer one lol']);

  it('answers a formal customer who writes at length in the usual voice and length', () => {
    const standard = rendered(
      leadCase({ thread: formalThread, writingStyle: 'formal', standardVersion: true }),
    );
    expect(standard).toContain('Formality neutral');
    expect(standard).toContain('Length: our usual size');
    expect(standard).not.toContain('Match their length');
    expect(standard).not.toContain('size of their messages');
    expect(standard).not.toContain('never longer than theirs');
    expect(standard).not.toContain('Formality formal');
    const tailored = rendered(leadCase({ thread: formalThread, writingStyle: 'formal' }));
    expect(tailored).toContain('Formality formal');
  });

  it('answers a terse casual customer the same way, and keeps the house rules last', () => {
    const text = rendered(leadCase({ thread: casualThread, writingStyle: 'casual', standardVersion: true }));
    expect(text).toContain('Formality neutral');
    expect(text).not.toContain('Formality casual');
    expect(text).not.toContain('Length: they write short');
    expect(text.indexOf('The house rules win over every line above')).toBeGreaterThan(
      text.indexOf('Length:'),
    );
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
