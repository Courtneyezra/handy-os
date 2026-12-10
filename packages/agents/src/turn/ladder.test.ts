/**
 * The autonomy ladder as the lead agent's turn reads it (PRD.md section 8; EVALS.md section 5): for
 * each action on the ladder the turn decides, at each level, what the turn does. At `never` the
 * tool is refused and nothing is staged; at `approve` the reply is staged for a person to approve
 * before it goes; at `auto` it goes as it does at launch. The level is read through the ports when
 * the tool decides, once a turn, so a level moved between turns holds from the next one.
 */
import { describe, expect, it } from 'vitest';
import { AUTONOMY_LEVELS, type AutonomyLevel, type LadderAction } from '@handy-os/contracts';
import { FakeModelClient } from '../models/clients';
import { configFor, leadCase, thread } from '../tools/lead/test-case';
import type { LeadPorts, LeadTrigger } from '../tools/lead/types';
import { runLeadTurn } from './loop';

const NOW = new Date('2026-10-20T10:00:00Z');
const FINAL = { final: { rationale: 'Answered the customer.', outcome: 'replied', declined: false } };

type Use = { name: string; input: Record<string, unknown> };

function scripted(uses: Use[]) {
  return new FakeModelClient({ lead: ({ n }) => (n === 1 ? { tools: uses } : FINAL) });
}

const reply = (text: string): Use => ({ name: 'send_message', input: { text, template: null } });

/** Each action on the ladder the lead agent decides, with a turn that exercises it. */
const ACTIONS = {
  send_message: { trigger: 'inbound', uses: [reply('Thanks. Is it a mixer tap with one lever?')] },
  nudge: { trigger: 'nudge', uses: [reply('Just checking in: is it a mixer tap with one lever?')] },
  offer_call: {
    trigger: 'inbound',
    uses: [
      { name: 'offer_call', input: { when: 'now' } },
      reply('Thanks for the photos. Fancy a quick call?'),
    ],
  },
  business_facts: {
    trigger: 'inbound',
    uses: [
      { name: 'business_facts', input: { topic: 'insurance' } },
      reply('We carry public liability insurance. [kb:insurance]'),
    ],
  },
  'transition.not_serviceable': {
    trigger: 'inbound',
    uses: [{ name: 'transition', input: { to_stage: 'not_serviceable' } }],
  },
} satisfies Partial<Record<LadderAction, { trigger: LeadTrigger; uses: Use[] }>>;

function turn(action: keyof typeof ACTIONS, level: AutonomyLevel, reads: string[] = []) {
  const { trigger, uses } = ACTIONS[action];
  const ports: LeadPorts = {
    knowledge: () => [
      {
        versionId: 'insurance-v1',
        key: 'insurance',
        topic: 'insurance',
        question: 'Are you insured?',
        words: 'We carry public liability insurance.',
      },
    ],
    // Only the action under test is moved; every other stands at its launch level.
    autonomy: (asked) => {
      reads.push(asked);
      return asked === action ? level : asked === 'transition.not_serviceable' ? 'approve' : 'auto';
    },
  };
  return runLeadTurn({
    // A call on the first reply is offered only to a customer who asked for one (ruling 258).
    leadCase:
      action === 'offer_call'
        ? leadCase({ thread: thread(['customer', 'My kitchen tap drips. NG9 2AB. Can you give me a ring?']) })
        : leadCase(),
    config: configFor('chat_scoping'),
    trigger,
    ports,
    client: scripted(uses),
    context: { caseId: 'case-1', turnId: 'turn-1', runId: 'run-1' },
    now: NOW,
  });
}

const refusedAtNever = /the autonomy ladder has \S+ at never/;

describe('the autonomy ladder in the lead turn', () => {
  describe.each(['send_message', 'nudge'] as const)('a reply (%s)', (action) => {
    it.each(AUTONOMY_LEVELS)('at %s', async (level) => {
      const result = await turn(action, level);
      if (level === 'never') {
        expect(result.toolCalls[0]!.refused).toMatch(refusedAtNever);
        expect(result.reply).toBeNull();
        expect(result.replyAutonomy).toBeNull();
        expect(result.decisions.map((d) => d.action)).toEqual(['send_message.refused', 'turn.silent']);
        return;
      }
      expect(result.reply?.text).toBe((ACTIONS[action].uses[0]!.input as { text: string }).text);
      expect(result.replyAutonomy).toBe(level);
      expect(result.decisions.map((d) => [d.action, d.autonomy])).toEqual([
        [action, level],
        ['turn.replied', 'auto'],
      ]);
    });
  });

  describe('a call offer', () => {
    it.each(AUTONOMY_LEVELS)('at %s', async (level) => {
      const result = await turn('offer_call', level);
      if (level === 'never') {
        expect(result.toolCalls[0]!.refused).toMatch(refusedAtNever);
        // With no offer made, the reply's invitation is refused by its own guard: nothing offers a call.
        expect(result.toolCalls[1]!.refused).toMatch(/needs offer_call/);
        expect(result.effects.some((e) => e.kind === 'offer_call')).toBe(false);
        expect(result.reply).toBeNull();
        return;
      }
      expect(result.effects.map((e) => e.kind)).toEqual(['offer_call', 'reply']);
      // The reply carries the offer, so it goes at the offer's level.
      expect(result.replyAutonomy).toBe(level);
      expect(result.decisions.map((d) => [d.action, d.autonomy])).toEqual([
        ['offer_call', level],
        ['send_message', level],
        ['turn.replied', 'auto'],
      ]);
    });
  });

  describe('an answer from the facts file', () => {
    it.each(AUTONOMY_LEVELS)('at %s', async (level) => {
      const result = await turn('business_facts', level);
      if (level === 'never') {
        expect(result.toolCalls[0]!.refused).toMatch(refusedAtNever);
        // A reply citing the knowledge base is a business answer too: it is refused at never.
        expect(result.toolCalls[1]!.refused).toMatch(refusedAtNever);
        expect(result.reply).toBeNull();
        return;
      }
      expect(result.toolCalls.map((c) => c.refused ?? 'ran')).toEqual(['ran', 'ran']);
      expect(result.replyAutonomy).toBe(level);
      expect(result.decisions.map((d) => [d.action, d.autonomy])).toEqual([
        ['send_message', level],
        ['turn.replied', 'auto'],
      ]);
    });
  });

  describe('closing a case as not serviceable', () => {
    it.each(AUTONOMY_LEVELS)('at %s', async (level) => {
      const result = await turn('transition.not_serviceable', level);
      if (level === 'never') {
        expect(result.toolCalls[0]!.refused).toMatch(refusedAtNever);
        expect(result.effects).toEqual([]);
        return;
      }
      expect(result.effects).toEqual([{ kind: 'transition', to: 'not_serviceable', autonomy: level }]);
      expect(result.toolCalls[0]!.result).toEqual(
        level === 'approve'
          ? expect.objectContaining({ proposed: 'not_serviceable' })
          : { moved: 'not_serviceable' },
      );
      expect(result.decisions[0]).toMatchObject({ action: 'transition.not_serviceable', autonomy: level });
    });
  });

  it('reads each level once a turn, when the tool decides, and stands at launch with no port', async () => {
    const reads: string[] = [];
    await turn('offer_call', 'auto', reads);
    expect(reads).toEqual(['offer_call', 'send_message']);
    reads.length = 0;
    await turn('offer_call', 'approve', reads);
    expect(reads).toEqual(['offer_call', 'send_message']);

    const launch = await runLeadTurn({
      leadCase: leadCase(),
      config: configFor('chat_scoping'),
      trigger: 'inbound',
      ports: { knowledge: () => [] },
      client: scripted(ACTIONS['transition.not_serviceable'].uses),
      context: { caseId: 'case-1', turnId: 'turn-1', runId: 'run-1' },
      now: NOW,
    });
    // The owner's approved plan: the desk declines work we do not do itself.
    expect(launch.effects).toEqual([{ kind: 'transition', to: 'not_serviceable', autonomy: 'auto' }]);
  });

  it('refuses the reply when the level cannot be read: nothing goes unchecked', async () => {
    const result = await runLeadTurn({
      leadCase: leadCase(),
      config: configFor('chat_scoping'),
      trigger: 'inbound',
      ports: {
        knowledge: () => [],
        autonomy: () => Promise.reject(new Error('the ladder is unreadable')),
      },
      client: scripted(ACTIONS.send_message.uses),
      context: { caseId: 'case-1', turnId: 'turn-1', runId: 'run-1' },
      now: NOW,
    });
    expect(result.toolCalls[0]!.refused).toMatch(/the tool failed: the ladder is unreadable/);
    expect(result.reply).toBeNull();
  });
});
