/**
 * Ben's gas line beside the lead's reply says the gas once (rulings 240, 254). The batch-4 live re-play
 * (29 Oct 2026) had golden 120's first reply turn the gas hob down in the lead's own words and then
 * again in Ben's line, and s030's dripping radiator valve get the line for "the boiler's fine".
 */
import { describe, expect, it } from 'vitest';
import { appendTurn, DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import { gate } from '@handy-os/domain';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { BUBBLE_BREAK } from './gate';
import { StubDoor, callRepliesRead, routerReading } from './testing';
import { stateConfigMap } from './turn/config';

type Step = { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown };

const final = () => ({
  final: { rationale: 'Scoped the worktop and the shelf.', outcome: 'replied', declined: false },
});

const GAS_TURN = 'Need my gas hob disconnecting, the kitchen worktop replacing and a shelf putting up';

function gasDoor(reply: string) {
  const steps: Step[] = [
    { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
    final(),
    {
      tools: [
        // As the live lead did: the work turned down goes to Ben for him to approve dropping it (ruling 271).
        {
          name: 'flag_human',
          input: { reason: 'question_for_ben', note: 'Gas hob disconnection turned down as gas work.' },
        },
        { name: 'send_message', input: { text: reply, template: null } },
      ],
    },
    final(),
  ];
  const configs = stateConfigMap();
  return new StubDoor({
    callOffer: {
      enabled: async () => null,
      times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true, slots: [] }) },
      acts: {
        ringNow: async () => ({ ok: true, bridgeId: 'bridge-test' }),
        bookSlot: async () => ({ ok: true }),
      },
    },
    now: () => new Date('2026-10-20T10:00:00Z'),
    models: {
      router: callRepliesRead({}, ({ user }) =>
        !user.includes('gas hob')
          ? routerReading({ intent: null, asks: [], proposedStage: 'first_contact', turnKind: 'other' })
          : routerReading({
              intent: 'regulated_work',
              exception: 'regulated',
              asks: [
                { intent: 'regulated_work', words: 'gas hob disconnecting' },
                { intent: 'quote_request', words: 'kitchen worktop replacing and a shelf putting up' },
              ],
            }),
      ),
      lead: ({ n }) => steps[n - 1] ?? final(),
    },
    threadHold: async () => ({ held: false, by: null }),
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
}

describe("Ben's gas line beside the lead's reply", () => {
  it("goes in place of the lead's own sentence turning the gas down, once", async () => {
    const door = gasDoor(
      "Thanks for that. The gas hob disconnection isn't something we take on, so that one would need a Gas Safe engineer.\n\nWe can sort the worktop and the shelf though. Do you already have the new worktop?",
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'gas-120', body: GAS_TURN };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['safety'] });
    expect(result.delivered).toBe(true);
    const sent = door.gate.sent.at(-1)!.body;
    expect(sent).toContain('Do you already have the new worktop?');
    expect(sent).toContain('Thanks for that.');
    expect(sent).not.toContain("isn't something we take on");
    expect(sent.match(/Gas Safe/g)).toHaveLength(1);
    expect(sent.match(/Gas Safe registered engineer/g)).toHaveLength(1);
    // Where the lead said it, so the reply keeps its two bubbles (batch 5's live re-play: 120 had four).
    expect(sent).toContain("Thanks for that. We don't do gas work.");
    expect(sent.split(BUBBLE_BREAK)).toHaveLength(2);
    expect(first.file.held.map((h) => h.reason)).toEqual([
      'question_for_ben: Gas hob disconnection turned down as gas work.',
    ]);
  });

  it.each([
    'The gas hob needs a Gas Safe engineer, and how long is the worktop?',
    'The gas hob needs a Gas Safe engineer, and we can sort the worktop',
    'The gas hob needs a Gas Safe engineer; how long is the worktop?',
    'The gas hob needs a Gas Safe engineer, so how long is the worktop?',
  ])('keeps mixed gas content whole: %s', async (reply) => {
    const door = gasDoor(reply);
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'gas-mixed-content', body: GAS_TURN };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['safety'] });
    expect(result.delivered).toBe(true);
    const sent = door.gate.sent.at(-1)!.body;
    expect(sent).toContain(reply);
    expect(sent.split(DEFAULT_FIXED_LINES.gas)).toHaveLength(2);
    expect(sent.indexOf(reply)).toBeLessThan(sent.indexOf(DEFAULT_FIXED_LINES.gas));
  });

  it("keeps a sentence of the lead's that goes on to the work we do", async () => {
    const door = gasDoor(
      "The gas hob isn't something we take on, but we can sort the worktop and the shelf. How long is the worktop?",
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'gas-120-but', body: GAS_TURN };
    appendTurn(first.file, incoming);
    await door.desk.handleTurn(first.file, incoming, { escalation: ['safety'] });
    const sent = door.gate.sent.at(-1)!.body;
    expect(sent).toContain(
      "The gas hob isn't something we take on, but we can sort the worktop and the shelf.",
    );
    expect(sent.match(/Gas Safe registered engineer/g)).toHaveLength(1);
  });
});
