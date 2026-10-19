/**
 * The lead agent on the desk: past the deterministic stops a customer's turn is the turn loop's;
 * its brief goes on the conversation, its one reply through the desk's one exit, its escalations on
 * Ben's list, its decisions to the decision log; a failed turn is held and sends nothing; a muted
 * agent calls no model (WORK-PACKAGES.md WP3; PRD.md requirements 9 to 11).
 */
import { describe, expect, it } from 'vitest';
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
    const { door, decisions } = leadDoor([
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
    ]);
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Please replace my kitchen tap, NG9 2AB',
    });
    expect(result.delivered).toBe(true);
    expect(received).toEqual(['Thanks, that is everything we need for now.']);
    expect(file.stage).toBe('ready');
    expect(file.job).toMatchObject({ type: 'replace kitchen tap', location: 'NG9 2AB' });
    expect(file.facts.filter((f) => f.by === 'agent:lead').map((f) => [f.key, f.confidence])).toEqual([
      ['job_type', 0.9],
      ['postcode', 0.95],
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
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] },
      { error: 'overloaded' },
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Tap is dripping' });
    expect(result.delivered).toBe(false);
    expect(result.decision).toBe('hold');
    expect(door.gate.sent).toHaveLength(0);
    expect(file.held[0]!.reason).toMatch(/turn failed \(overloaded\)/);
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
