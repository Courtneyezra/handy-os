/**
 * The lead agent on the desk: past the deterministic stops a customer's turn is the turn loop's;
 * its brief goes on the conversation, its one reply through the desk's one exit, its escalations on
 * Ben's list, its decisions to the decision log; a failed turn is held and sends nothing; a muted
 * agent calls no model (WORK-PACKAGES.md WP3; PRD.md requirements 9 to 11).
 */
import { describe, expect, it, vi } from 'vitest';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import { StubDoor } from '../testing';
import { stateConfigMap } from './config';
import type { LeadDeskDeps } from './desk-turn';
import type { LeadDecision } from './loop';
import { seamGate } from './gate-seam';

type Step =
  { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown } | { error: string };

const final = (outcome = 'replied') => ({
  final: { rationale: 'Scoped the tap job.', outcome, declined: false },
});

function leadDoor(steps: Step[], over: Partial<LeadDeskDeps> = {}, held = () => false) {
  const decisions: LeadDecision[][] = [];
  const configs = stateConfigMap();
  const door = new StubDoor({
    callOffer: {
      enabled: async () => null,
      times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true, slots: [] }) },
      acts: {
        ringNow: async () => ({ ok: true, bridgeId: 'bridge-test' }),
        bookSlot: async () => ({ ok: true }),
      },
    },
    now: () => new Date('2026-10-20T10:00:00Z'),
    models: { lead: ({ n }) => steps[n - 1] ?? final('silent') },
    threadHold: async () => ({
      held: held(),
      by: held() ? 'party:00000000-0000-4000-8000-000000000001' : null,
    }),
    lead: {
      config: (state) => configs.get(state) ?? null,
      ports: () => ({ facts: () => [], gate: (brief) => seamGate(brief) }),
      recordDecisions: async (_file, _turn, d) => {
        decisions.push(d);
      },
      ...over,
    },
  });
  return { door, decisions };
}

describe('the lead agent on the desk', () => {
  it('records the brief, sends its one reply, moves the case on when the gate passes, and logs its decisions', async () => {
    const sent = vi.fn(async () => {});
    const { door, decisions } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'job_type', value: 'replace kitchen tap', confidence: 0.9, evidence_message: 1 },
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                ],
              },
            },
            { name: 'transition', input: { to_stage: 'ready' } },
            {
              name: 'send_message',
              input: { text: 'Thanks, that is everything we need for now.', template: null },
            },
          ],
        },
        final(),
      ],
      { nudges: { sent, replied: async () => {} } },
    );
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Please replace my kitchen tap, NG9 2AB',
    });
    expect(result.delivered).toBe(true);
    expect(received).toEqual(['Thanks, that is everything we need for now.']);
    expect(file.stage).toBe('ready');
    expect(sent).not.toHaveBeenCalled();
    expect(file.job).toMatchObject({ type: 'replace kitchen tap', location: 'NG9 2AB' });
    expect(file.facts.filter((f) => f.by === 'agent:lead').map((f) => [f.key, f.confidence])).toEqual([
      ['job_type', 0.9],
      ['location', 0.95],
      ['category', 1],
    ]);
    expect(decisions[0]!.map((d) => d.action)).toEqual([
      'update_brief',
      'transition.ready',
      'send_message',
      'turn.replied',
    ]);
    // The lanes, the specialists and the composer do not run.
    expect(door.models.calls.map((c) => c.role)).toEqual(['lead', 'lead']);
  });

  it('skips an old scoping nudge after the case becomes ready', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
      final(),
    ]);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    const source = file.turns.findLast((t) => t.direction === 'outbound')!;
    file.stage = 'ready';
    const calls = door.models.calls.length;
    const result = await door.desk.nudge(file, { fromTurnId: source.id, nudge: 1, workingHoursOnly: true });
    expect(result.delivered).toBe(false);
    expect(door.models.calls).toHaveLength(calls);
  });

  it('dispatches a quote clarification to the handyman without a Ben hold', async () => {
    const dispatch = vi.fn(async () => ({ ok: true as const }));
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'escalate',
              input: {
                target: 'handyman',
                reason: 'quote_clarification',
                note: 'Does the quote include disposal?',
              },
            },
            { name: 'send_message', input: { text: 'I have passed your question on.', template: null } },
          ],
        },
        final(),
      ],
      { enrich: (_file, c) => ({ ...c, quote: { ref: 'q1', status: 'sent' } }), escalateHandyman: dispatch },
    );
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'Does the quote include disposal?',
    });
    expect(result.delivered).toBe(true);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(file.held).toEqual([]);
  });

  it('puts an escalation on Ben’s list and still sends the acknowledgement', async () => {
    const { door } = leadDoor([
      {
        tools: [
          {
            name: 'escalate',
            input: { target: 'ben', reason: 'complaint', note: 'unhappy with a past visit' },
          },
          {
            name: 'send_message',
            input: { text: 'Sorry to hear that. Ben will pick this up.', template: null },
          },
        ],
      },
      final(),
    ]);
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'Your man left a mess last week',
    });
    expect(result.delivered).toBe(true);
    expect(file.held).toHaveLength(1);
    expect(file.held[0]!.reason).toMatch(/to ben, complaint/);
    expect(file.held[0]!.onTop).toBe(true);
  });

  it('holds a turn whose model failed and sends nothing', async () => {
    const { door, decisions } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] },
      { error: 'overloaded' },
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Tap is dripping' });
    expect(result.delivered).toBe(false);
    expect(result.decision).toBe('hold');
    expect(door.gate.sent).toHaveLength(0);
    expect(file.held[0]!.reason).toMatch(/turn failed \(overloaded\)/);
    expect(decisions[0]?.map((d) => d.action)).toEqual(['turn.failed']);
  });

  it('holds an unsent reply when its send tool was refused', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'We can come tomorrow at 9am.', template: null } }] },
      final(),
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'When can you come?' });
    expect(result.delivered).toBe(false);
    expect(file.held.some((h) => h.reason.includes('lead reply was refused'))).toBe(true);
  });

  it('does not charge a historical call invitation to the scoping budget', async () => {
    const configs = stateConfigMap();
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            { name: 'send_message', input: { text: 'Fancy a quick call?', template: null } },
          ],
        },
        final(),
        { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
        final(),
      ],
      { config: (state) => ({ ...configs.get(state)!, questionBudget: 1 }) },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    const second = await door.message({ from: DRAMA_PHONE, text: 'No thanks, text only please' });
    expect(second.received).toEqual(['Is it a mixer tap?']);
  });

  it('records missing config before holding the turn', async () => {
    const { door, decisions } = leadDoor([], { config: () => null });
    const { result } = await door.message({ from: DRAMA_PHONE, text: 'Tap drips' });
    expect(result.delivered).toBe(false);
    expect(decisions[0]?.map((d) => d.action)).toEqual(['turn.missing_config']);
  });

  it('fails the turn when decision persistence fails, before sending', async () => {
    const { door } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] }, final()],
      {
        recordDecisions: async () => {
          throw new Error('decision store unavailable');
        },
      },
    );
    await expect(door.message({ from: DRAMA_PHONE, text: 'Tap drips' })).rejects.toThrow(
      'decision store unavailable',
    );
    expect(door.gate.sent).toHaveLength(0);
  });

  it('records the offered call and rings through the existing acceptance handler', async () => {
    const { door, decisions } = leadDoor([
      {
        tools: [
          { name: 'offer_call', input: { when: 'now' } },
          { name: 'send_message', input: { text: 'Fancy a quick call?', template: null } },
        ],
      },
      final(),
    ]);
    const offered = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(offered.file.callOffer).toMatchObject({ state: 'offered', nowOffered: true });
    const accepted = await door.message({ from: DRAMA_PHONE, text: 'Now please' });
    expect(accepted.file.callOffer).toMatchObject({ state: 'taken', takenAs: 'now' });
    expect(accepted.received.join(' ')).toMatch(/give you a ring now/);
    expect(door.models.calls).toHaveLength(2);
    expect(decisions[1]?.map((d) => d.action)).toEqual(['turn.call_answer']);
  });

  it('opens a second case for separate work while continuing the current brief', async () => {
    const openCase = vi.fn<NonNullable<LeadDeskDeps['openCase']>>(async () => {});
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [{ key: 'tap_type', value: 'mixer', confidence: 1, evidence_message: 1 }],
              },
            },
            { name: 'flag_human', input: { reason: 'new_job', note: 'repair separate garden gate' } },
            {
              name: 'send_message',
              input: {
                text: "I've opened a separate case for the gate. Can you get under the sink?",
                template: null,
              },
            },
          ],
        },
        final(),
      ],
      { openCase },
    );
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'It is a mixer; I also have a separate garden gate to repair',
    });
    expect(openCase).toHaveBeenCalledOnce();
    expect(openCase.mock.calls[0]?.[2]).toBe('repair separate garden gate');
    expect(file.facts.some((f) => f.key === 'tap_type' && f.value === 'mixer')).toBe(true);
    expect(file.held).toHaveLength(0);
    expect(result.delivered).toBe(true);
  });

  it('calls no model while a person holds the thread', async () => {
    let held = false;
    const { door } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] }, final()],
      {},
      () => held,
    );
    held = true;
    const { result } = await door.message({ from: DRAMA_PHONE, text: 'Hello?' });
    expect(result.delivered).toBe(false);
    expect(door.models.calls).toHaveLength(0);
    expect(door.gate.sent).toHaveLength(0);
  });

  it('proposes not_serviceable for Ben to approve rather than closing the case itself', async () => {
    const { door } = leadDoor([
      {
        tools: [
          { name: 'transition', input: { to_stage: 'not_serviceable' } },
          {
            name: 'send_message',
            input: {
              text: 'Sorry, gas work needs a registered engineer, so it is not one for us.',
              template: null,
            },
          },
        ],
      },
      final(),
    ]);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Can you fit a new gas boiler?' });
    expect(file.stage).not.toBe('not_serviceable');
    expect(file.held.some((h) => /proposes closing this case as not_serviceable/.test(h.reason))).toBe(true);
  });
});
