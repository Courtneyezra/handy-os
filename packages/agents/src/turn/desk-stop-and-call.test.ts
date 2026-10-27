/**
 * Two readings on the lead lane that must not hand the customer to Ben or a call: a stop put off or
 * made conditional is asked about once by the desk, with no Ben item and no stop recorded (ruling
 * 277; golden conversation 135), and a question about whether a call or a link comes next is
 * answered, never rung (sweep s006).
 */
import { describe, expect, it, vi } from 'vitest';
import { UNSURE_STOP_QUESTION } from '@handy-os/contracts';
import { gate } from '@handy-os/domain';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import { StubDoor, callRepliesRead, routerReading } from '../testing';
import { stateConfigMap } from './config';

type Step = { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown };

const final = (outcome = 'replied') => ({
  final: { rationale: 'Answered the customer.', outcome, declined: false },
});
const send = (text: string) => ({ tools: [{ name: 'send_message', input: { text, template: null } }] });

function leadDoor(
  steps: Step[],
  communication: (source: string) => { kind: string; confidence: number } | null,
  replies: Parameters<typeof callRepliesRead>[0] = {},
) {
  const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'bridge-test' }));
  const configs = stateConfigMap();
  const door = new StubDoor({
    callOffer: {
      enabled: async () => null,
      times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true, slots: [] }) },
      acts: { ringNow, bookSlot: async () => ({ ok: true }) },
    },
    now: () => new Date('2026-10-20T10:00:00Z'),
    models: {
      router: callRepliesRead(replies, ({ user }) => {
        const reading = communication(user);
        return routerReading(reading ? { communication: reading } : {});
      }),
      lead: ({ n }) => steps[n - 1] ?? final('silent'),
    },
    lead: {
      config: (state) => configs.get(state) ?? null,
      ports: () => ({
        knowledge: () => [],
        gate: (brief, c) => {
          const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
          return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
        },
      }),
      recordDecisions: async () => {},
    },
  });
  return { door, ringNow };
}

const STOP_FOR_NOW = "Can you stop with the messages for now, I'll be in touch when I've decided";

describe('an unsure stop on the lead lane (ruling 277)', () => {
  it.each([
    ['a stop put off, however sure the model', { kind: 'all_contact', confidence: 0.96 }],
    ['a stop read below the threshold', { kind: 'all_contact', confidence: 0.6 }],
  ])('%s: the rest is answered and the desk asks once, with nothing for Ben', async (_name, reading) => {
    const { door } = leadDoor(
      [send('No worries at all, just message us when you’re ready.'), final()],
      (user) => (user.includes('stop with the messages') ? reading : { kind: 'none', confidence: 0.99 }),
    );
    const told = await door.message({ from: DRAMA_PHONE, text: STOP_FOR_NOW });
    expect(told.received).toEqual([
      'No worries at all, just message us when you’re ready.',
      UNSURE_STOP_QUESTION,
    ]);
    expect(told.file.held).toEqual([]);
    expect(told.file.held.some((item) => item.reason.includes('opt_out'))).toBe(false);
  });

  it.each([
    'Is it a mixer tap?',
    'Is it a mixer tap.',
    'Could you send a video of the tap?',
    'Thanks for explaining.\n\nCould you send a photo of the tap?',
  ])('defers other questions when the final reply needs the stop question: %s', async (media) => {
    const { door } = leadDoor([send('Is it a mixer tap?'), final(), send(media), final()], (user) =>
      user.includes('stop with the messages')
        ? { kind: 'all_contact', confidence: 0.96 }
        : { kind: 'none', confidence: 1 },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips.' });
    const told = await door.message({ from: DRAMA_PHONE, text: `${STOP_FOR_NOW}. The kitchen tap drips.` });
    expect(told.received).toEqual(
      media.startsWith('Thanks') ? ['Thanks for explaining.', UNSURE_STOP_QUESTION] : [UNSURE_STOP_QUESTION],
    );
    expect(told.file.held).toEqual([]);
  });

  it.each(['Is it a mixer tap?', 'Is it a mixer tap.'])(
    'does not interpret a yes to a tap question as a stop beside an old confirmation: %s',
    async (question) => {
      const { door } = leadDoor([send(question), final(), send('Thanks.'), final()], () => ({
        kind: 'none',
        confidence: 1,
      }));
      const asked = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips.' });
      const previous = asked.file.turns.findLast((turn) => turn.direction === 'outbound')!;
      previous.body += '\n' + UNSURE_STOP_QUESTION;
      door.store.put(asked.file);
      const yes = await door.message({ from: DRAMA_PHONE, text: 'Yes' });
      expect(yes.file.held.some((item) => item.reason.includes('the customer asked us to stop'))).toBe(false);
    },
  );

  it('asks alone when the lead says nothing, so the turn is never silent', async () => {
    const { door } = leadDoor([final('silent')], (user) =>
      user.includes('stop with the messages') ? { kind: 'all_contact', confidence: 0.96 } : null,
    );
    const told = await door.message({ from: DRAMA_PHONE, text: STOP_FOR_NOW });
    expect(told.received).toEqual([UNSURE_STOP_QUESTION]);
    expect(told.file.held).toEqual([]);
  });

  it('a bare yes to the question is the stop: its one line and Ben’s item', async () => {
    const { door } = leadDoor(
      [send('No worries at all, just message us when you’re ready.'), final()],
      (user) =>
        user.includes('stop with the messages')
          ? { kind: 'all_contact', confidence: 0.96 }
          : { kind: 'none', confidence: 0.99 },
    );
    await door.message({ from: DRAMA_PHONE, text: STOP_FOR_NOW });
    const yes = await door.message({ from: DRAMA_PHONE, text: 'Yes' });
    expect(yes.file.held.some((item) => item.reason.includes('the customer asked us to stop ("Yes")'))).toBe(
      true,
    );
    expect(yes.received.join(' ')).not.toContain(UNSURE_STOP_QUESTION);
  });

  it('does not interpret yes as a stop after a refused confirmation', async () => {
    const { door } = leadDoor([send('No worries.'), final(), send('Thanks.'), final()], (user) =>
      user.includes('stop with the messages')
        ? { kind: 'all_contact', confidence: 0.6 }
        : { kind: 'none', confidence: 1 },
    );
    door.gate.refuseWith = 'provider_failed';
    const attempted = await door.message({ from: DRAMA_PHONE, text: STOP_FOR_NOW });
    expect(attempted.result.delivered).toBe(false);
    expect(door.gate.sent).toEqual([]);
    door.gate.refuseWith = null;
    const yes = await door.message({ from: DRAMA_PHONE, text: 'Yes' });
    expect(yes.file.held.some((item) => item.reason.includes('the customer asked us to stop'))).toBe(false);
  });

  it('a failed reading still holds the turn for Ben', async () => {
    const { door } = leadDoor([send('Thanks.'), final()], () => ({
      kind: 'all_contact',
      confidence: Number.NaN,
    }));
    const told = await door.message({ from: DRAMA_PHONE, text: STOP_FOR_NOW });
    expect(told.received).toEqual([]);
    expect(told.file.held.some((item) => item.reason.startsWith('confirm_opt_out:'))).toBe(true);
  });
});

describe('a question about what comes next (sweep s006)', () => {
  it.each([
    'Brilliant, thanks so much! Should I expect a quote link or will someone ring me first?',
    'Will you ring me first or just send the quote?',
  ])('is answered by the lead and never rung: %s', async (text) => {
    // The model reads it as a yes to a call now: only the desk's own reading keeps the ring back.
    const { door, ringNow } = leadDoor(
      [send('The quote comes as a link by message once it’s priced.'), final()],
      () => ({ kind: 'none', confidence: 0.99 }),
      { [text]: 'now' },
    );
    const told = await door.message({ from: DRAMA_PHONE, text });
    expect(ringNow).not.toHaveBeenCalled();
    expect(told.received.join(' ')).toContain('link');
  });

  it('a plain ask for a call beside it is still rung (ruling 270)', async () => {
    const text = 'Should I expect a quote link or will someone ring me first? Actually can you ring me now?';
    const { door, ringNow } = leadDoor([final('silent')], () => ({ kind: 'none', confidence: 0.99 }), {
      [text]: 'now',
    });
    await door.message({ from: DRAMA_PHONE, text });
    expect(ringNow).toHaveBeenCalledTimes(1);
  });
});
