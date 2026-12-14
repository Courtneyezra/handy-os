/**
 * HAO-1101 part 1 (the captain's approved plan): the desk AI reads writing style in its extraction
 * pass, in place of the word lists; the 26 invented threads are its eval set. Scripted models only.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { configFor, leadCase, thread } from '../tools/lead/test-case';
import { EXTRACTION_SYSTEM, extractBrief, extractionSchema, renderExtraction, styleOf } from './extract';
import { runLeadTurn } from './loop';
import { STYLE_CASES } from './reply-style-cases';

const context = { caseId: '00000000-0000-4000-8000-0000000000c1', turnId: null, runId: 'test' };
const messages = (kase: (typeof STYLE_CASES)[number]) =>
  thread(...kase.thread.map((m) => [m.from, m.text] as ['customer' | 'agent', string])).map((m, i) => ({
    ...m,
    ...(kase.thread[i]!.voiceNote ? { voiceNote: true as const } : {}),
  }));
const emptyReading = { statements: [], fields: [], flags: [], counts: [], terms: [] };

describe('the 26 invented messages', () => {
  it('are 26 distinct threads, each from the customer and in all three registers', () => {
    expect(STYLE_CASES).toHaveLength(26);
    expect(new Set(STYLE_CASES.map((k) => k.id)).size).toBe(26);
    expect(new Set(STYLE_CASES.map((k) => k.expected))).toEqual(new Set(['casual', 'neutral', 'formal']));
    for (const k of STYLE_CASES) expect(k.thread.some((m) => m.from === 'customer')).toBe(true);
  });

  it('keeps the upset customer and the voice note at neutral, and marks the voice note', () => {
    expect(STYLE_CASES.find((k) => k.id === 'angry-caps')?.expected).toBe('neutral');
    const voice = STYLE_CASES.find((k) => k.id === 'voice-note')!;
    expect(voice.expected).toBe('neutral');
    expect(voice.thread[0]!.voiceNote).toBe(true);
  });
});

describe('the style reading in the extraction pass', () => {
  it('asks the model for the register, with upset, voice notes and second language set aside', () => {
    expect(EXTRACTION_SYSTEM).toMatch(/Step 5, writing style/);
    expect(EXTRACTION_SYSTEM).toMatch(/upset or angry[^.]*is neutral, never casual/);
    expect(EXTRACTION_SYSTEM).toMatch(/voice note, transcribed\)[^.]*never read style from it/);
    expect(EXTRACTION_SYSTEM).toMatch(/second-language phrasing is not a reason/);
  });

  it('marks a voice note in the thread the model reads', () => {
    const voice = STYLE_CASES.find((k) => k.id === 'voice-note')!;
    const text = renderExtraction(leadCase({ thread: messages(voice) }), 'tap_replacement', new Map());
    expect(text).toContain('1. customer (voice note, transcribed): ');
  });

  it('takes style from the answer and defaults an answer without one to neutral', () => {
    const schema = extractionSchema('tap_replacement');
    expect(schema.parse({ ...emptyReading, style: 'formal' }).style).toBe('formal');
    expect(schema.parse(emptyReading).style).toBe('neutral');
    expect(schema.safeParse({ ...emptyReading, style: 'chatty' }).success).toBe(false);
  });

  it('reads neutral whatever the model says when the customer typed nothing', () => {
    const voice = STYLE_CASES.find((k) => k.id === 'voice-note')!;
    const casual = leadCase({ thread: messages(voice) });
    expect(styleOf({ style: 'casual' }, casual)).toBe('neutral');
    const typed = leadCase({ thread: thread(['customer', 'hey can u fix a dripping tap']) });
    expect(styleOf({ style: 'casual' }, typed)).toBe('casual');
  });

  it('returns the reading with the result', async () => {
    const k = STYLE_CASES.find((c) => c.id === 'formal-letter')!;
    const client = new FakeModelClient({
      specialist: () => ({ ...emptyReading, style: 'formal' }),
    });
    const result = await extractBrief({
      leadCase: leadCase({
        thread: messages(k),
        brief: { category: 'tap_replacement', fields: {}, questions: [] },
      }),
      client,
      ports: { knowledge: () => [] },
      context,
    });
    expect(result.style).toBe('formal');
  });

  it('puts the reading in the first reply round, with no second model call for it', async () => {
    const { PresentationDirectives } = await import('@handy-os/contracts');
    const directives = PresentationDirectives.parse({
      version: 1,
      pictureVersion: 1,
      leadWith: 'standard',
      detail: 'standard',
      tone: 'plain',
      channel: 'current',
      showProof: [],
      concernAnswers: [],
      payerNote: 'none',
      evidenceIds: [],
    });
    const k = STYLE_CASES.find((c) => c.id === 'casual-short')!;
    let extracted = 0;
    let firstRound = '';
    const client = new FakeModelClient({
      specialist: () => {
        extracted++;
        return { ...emptyReading, style: 'casual' };
      },
      lead: ({ messages: sent }) => {
        if (!firstRound) {
          firstRound = JSON.stringify(sent);
          return { tools: [{ name: 'send_message', input: { text: 'Which tap is it?', template: null } }] };
        }
        return { final: { rationale: 'Asked.', outcome: 'replied', declined: false } };
      },
    });
    const result = await runLeadTurn({
      leadCase: leadCase({
        thread: messages(k),
        brief: { category: 'tap_replacement', fields: {}, questions: [] },
      }),
      config: configFor('chat_scoping'),
      trigger: 'inbound',
      ports: { knowledge: () => [], readPresentation: () => directives },
      client,
      context,
      now: new Date('2026-12-14T10:00:00Z'),
    });
    expect(result.exit).toBe('answered');
    expect(extracted).toBe(1);
    expect(firstRound).toContain('Formality casual: relaxed wording');
  });
});
