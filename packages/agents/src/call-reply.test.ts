/**
 * The customer's reply about a call, read by the model (the captain, 26 Oct 2026, option (a)). The
 * model is scripted here: these tests say what the reader asks, what it keeps of the answer and what
 * it falls back to, never that a real model reads a reply this way (the golden conversations do).
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from './testing';
import { CALL_REPLY_SYSTEM, readCallReply } from './call-reply';

const reader = (answer: unknown) => new FakeModelClient({ router: () => answer });
const thread = (text: string) => `desk: Fancy a quick call?\n>> customer: ${text}`;

describe('the call reply', () => {
  it('reads a plain yes or no in code, with no model call', async () => {
    const client = reader({ error: 'not asked' });
    expect(
      await readCallReply(client, { text: 'Yes please', thread: thread('Yes please'), offered: 'now' }),
    ).toEqual({ reply: { kind: 'now', time: '' }, by: 'code', call: null });
    expect((await readCallReply(client, { text: 'No thanks', thread: '', offered: 'now' })).reply?.kind).toBe(
      'declined',
    );
    expect(client.calls).toEqual([]);
  });

  it('puts the accepted rules and the offer to the model, and reads the marked turn', async () => {
    const client = reader({ answer: 'later', time: 'after I finish dinner' });
    const text = 'Yes ring me after I finish dinner';
    await readCallReply(client, { text, thread: thread(text), offered: 'now' });
    const [call] = client.calls;
    expect(call?.system).toBe(CALL_REPLY_SYSTEM);
    expect(JSON.parse(call!.user)).toEqual({
      offer: 'now: we offered to ring them now',
      thread: thread(text),
    });
  });

  // The replies eleven rounds of word rules kept misreading (golden tuning round 2, reviews 2 to 8).
  it.each([
    ['Yes ring me after I finish dinner', { answer: 'later', time: 'after I finish dinner' }, 'later'],
    ['Give me a buzz. Found the stopcock', { answer: 'now', time: '' }, 'now'],
    ["Yes please, it's not a good time", { answer: 'later', time: '' }, 'later'],
    ['The leak is around the base', { answer: 'not_an_answer', time: '' }, 'not_an_answer'],
  ] as const)('keeps the model reading of %j', async (text, answer, kind) => {
    const read = await readCallReply(reader(answer), { text, thread: thread(text), offered: 'now' });
    expect(read.by).toBe('model');
    expect(read.reply?.kind).toBe(kind);
    if (text.includes('dinner')) expect(read.reply?.time).toBe('after I finish dinner');
  });

  it('drops a time that is not the customer’s own words, so a stated time is never invented', async () => {
    const text = 'Yes please, sometime this week';
    const read = await readCallReply(reader({ answer: 'at_time', time: 'Tuesday at 3pm' }), {
      text,
      thread: thread(text),
      offered: 'now',
    });
    expect(read.reply).toEqual({ kind: 'later', time: '' });
  });

  it('rings a customer who asks for a call even where the model read no answer (ruling 270)', async () => {
    const text = "Can you ring me please? Found the stopcock, it's off";
    const read = await readCallReply(reader({ answer: 'not_an_answer', time: '' }), {
      text,
      thread: thread(text),
      offered: 'ring_us',
    });
    expect(read.reply).toEqual({ kind: 'now', time: '' });
  });

  it.each(['Can you ring me tomorrow afternoon?', 'Can you ring me, but not now?', 'Call me in ten minutes'])(
    'keeps a deferred call request from the not-an-answer floor: %s',
    async (text) => {
      const result = await readCallReply(reader({ answer: 'not_an_answer', time: '' }), {
        text,
        thread: thread(text),
        offered: 'now',
      });
      expect(result.by).toBe('model');
      expect(result.reply).toEqual({ kind: 'later', time: '' });
    },
  );

  it('asks no model with no call offered and no word about a call', async () => {
    const client = reader({ error: 'not asked' });
    const text = 'The leak is around the base';
    expect(await readCallReply(client, { text, thread: thread(text), offered: 'ring_us' })).toEqual({
      reply: null,
      by: 'code',
      call: null,
    });
    expect(client.calls).toEqual([]);
  });

  it.each([
    ['Yes ring me after I finish dinner', 'later'],
    ['Give me a buzz. Found the stopcock', 'now'],
    ['Can you ring me tomorrow afternoon?', 'later'],
    ['Can you ring me, but not now?', 'later'],
    ['Call me in ten minutes', 'later'],
    ['Call me in 2 hours', 'later'],
    ['Call me soon', 'later'],
    ['Call me in a bit', 'later'],
    ['Call me when you can', 'later'],
    ["Yes please, it's not a good time", null],
    ['The leak is around the base', null],
  ] as const)('never rings on a guess when the model cannot read %j', async (text, kind) => {
    const read = await readCallReply(reader({ error: 'provider down' }), {
      text,
      thread: thread(text),
      offered: 'now',
    });
    expect(read.by).toBe('fallback');
    expect(read.reply?.kind ?? null).toBe(kind);
    expect(read.reply?.needsCallback ?? false).toBe(kind === 'later');
  });
});
