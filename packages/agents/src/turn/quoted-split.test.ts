/**
 * Intent: HAO-1265's part build-quoted-split (task HAO-1271). The captain's words: "production keeps
 * HAO-1113's approved shape, and its prompt stays byte-identical"; "code picks the stage, never the
 * model"; the quoted turn gets the shared standing text, the quoted procedure and tools, and a case
 * view with pinned promises and evidence ids; the speaker, identity, quote, booking and payment gates
 * stay unchanged. The captain's skill-list pick: keep HAO-1113's list.
 * Desk rules kept: the desk rulebook's quoted-stage rules (identity before a quote is read, no day
 * named, no figure that is not the quote's own, no payment or booking claimed): code holds them, and
 * the gate tests below show the split changes none.
 */
import { createHash } from 'node:crypto';
import { houseRulesWords, SKILLS } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { LEAD_SYSTEM } from '../skills/handy/standing';
import { rulesOf } from '../tools/lead/tools';
import { configFor, leadCase } from '../tools/lead/test-case';
import { knowledgeBlock } from '../tools/lead/business-facts';
import { runLeadTurn, type LeadTurnInput } from './loop';
import { renderCase, stateBlock } from './prompt';
import {
  QUOTED_STANDING,
  quotedSplitApplies,
  quotedSplitSystem,
  renderQuotedCase,
  skillList,
} from './quoted-split';
import { quotedCases } from './quoted-split-cases';

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const NOW = new Date('2026-10-20T10:00:00Z');
const context = { caseId: 'case-1', turnId: 'turn-1', runId: 'run-1' };

describe('production keeps HAO-1113’s approved shape', () => {
  // Hashes taken from main before the split existed; a change to any of these words must be a deliberate, reviewed one.
  it('leaves the standing text and each case’s first message byte-identical', () => {
    expect(sha(LEAD_SYSTEM)).toBe('41c234763617e621');
    expect(LEAD_SYSTEM).toHaveLength(35259);
    const cases = quotedCases();
    const expected: Record<string, string> = {
      scoping: '831cd2d71f90699b',
      link_question: 'd4c3ad280bf7d3bb',
      staff_promise: '9b20ecd2840219c5',
      unproven: '6383430fabb07350',
      repricing: '0ba1502d3856b20f',
      booked: '4cd793d51b221008',
    };
    for (const [name, c] of Object.entries(cases))
      expect(sha(renderCase(c, 'inbound', configFor(c.state))), name).toBe(expected[name]);
    expect(sha(stateBlock(configFor('quoted')))).toBe('103073bd1b064a90');
  });

  it('sends production turns the whole standing text, with or without a replay option', async () => {
    for (const replay of [undefined, {}] as const) {
      const client = new FakeModelClient({ lead: () => ({ final: FINAL }) });
      await runLeadTurn(input(client, quotedCases().link_question!, replay));
      expect(client.calls[0]!.system.startsWith(LEAD_SYSTEM)).toBe(true);
      expect(client.calls[0]!.system.endsWith(stateBlock(configFor('quoted')))).toBe(true);
    }
  });
});

const FINAL = { rationale: 'done', outcome: 'silent', declined: false };

function input(
  client: FakeModelClient,
  leadCaseIn = leadCase(),
  replay?: LeadTurnInput['replay'],
): LeadTurnInput {
  return {
    leadCase: leadCaseIn,
    config: configFor(leadCaseIn.state),
    trigger: 'inbound',
    ports: { knowledge: () => [] },
    client,
    context,
    now: NOW,
    ...(replay ? { replay } : {}),
  };
}

describe('code picks the stage', () => {
  it('takes the split only for a quoted-skill state and only when asked', () => {
    const { scoping, link_question, booked } = quotedCases();
    expect(quotedSplitApplies({ quotedSplit: true }, link_question!)).toBe(true);
    expect(quotedSplitApplies(undefined, link_question!)).toBe(false);
    expect(quotedSplitApplies({}, link_question!)).toBe(false);
    expect(quotedSplitApplies({ quotedSplit: true }, scoping!)).toBe(false);
    expect(quotedSplitApplies({ quotedSplit: true }, booked!)).toBe(false);
  });

  it('leaves a scoping turn with the replay option on exactly as production composes it', async () => {
    const plain = new FakeModelClient({ lead: () => ({ final: FINAL }) });
    const replayed = new FakeModelClient({ lead: () => ({ final: FINAL }) });
    await runLeadTurn(input(plain));
    await runLeadTurn(input(replayed, leadCase(), { quotedSplit: true }));
    expect(replayed.calls[0]!.system).toBe(plain.calls[0]!.system);
    expect(replayed.calls[0]!.user).toBe(plain.calls[0]!.user);
  });
});

describe('the quoted split’s prompt', () => {
  it('reads the shared standing text without the scoping-only paragraphs and with the call rule', () => {
    const shared = LEAD_SYSTEM.split('\n\n');
    for (const head of ['You are the desk', 'What you never do.', 'Voice.'])
      expect(QUOTED_STANDING).toContain(shared.find((p) => p.startsWith(head))!);
    expect(QUOTED_STANDING).toContain(
      'Once a quote has been sent to them it is theirs: never say it is coming',
    );
    expect(QUOTED_STANDING).not.toContain('When the case moves to ready');
    for (const head of ['Scoping. ', 'Invitations. ', 'Where we work. ', 'The video ask. '])
      expect(QUOTED_STANDING).not.toContain(`\n\n${head}`);
    expect(QUOTED_STANDING).toContain('Put the exact invitation wording offer_call returns in send_message');
    expect(QUOTED_STANDING.length).toBeLessThan(LEAD_SYSTEM.length - 12_000);
  });

  it('lists every built skill with its stages, and the quoted procedure comes last', () => {
    const list = skillList();
    expect(list).toContain('- quoted: quoted');
    expect(list).toContain('- watch: woken by the clock');
    expect(list.split('\n').length - 1).toBe(Object.values(SKILLS).filter((s) => s.built).length);
    const system = quotedSplitSystem({
      houseRules: houseRulesWords(rulesOf(leadCase())),
      knowledge: knowledgeBlock([]),
      config: configFor('quoted'),
    });
    expect(system.startsWith(QUOTED_STANDING)).toBe(true);
    expect(system.endsWith(stateBlock(configFor('quoted')))).toBe(true);
    expect(system.indexOf(list)).toBeGreaterThan(system.indexOf(QUOTED_STANDING));
  });

  it('mounts exactly the quoted skill’s tools', async () => {
    const client = new FakeModelClient({ lead: () => ({ final: FINAL }) });
    await runLeadTurn(input(client, quotedCases().link_question!, { quotedSplit: true }));
    expect((client.calls[0]!.tools ?? []).map((t) => t.name).sort()).toEqual(
      [...configFor('quoted').tools].sort(),
    );
  });

  it('pins a staff promise and lists the ids a reply may cite', () => {
    const c = quotedCases().staff_promise!;
    const view = renderQuotedCase(c, 'inbound', configFor('quoted'));
    expect(view).toContain(
      'Promises already made to this customer (keep to every one; contradict none):\n- staff_promise: "spare valve brought at no charge" (from message 2)',
    );
    expect(view).toContain('Evidence you may cite: messages 1 to 4; quote Q-1002');
    expect(view).toContain('2. ben: "We will bring a spare valve, no extra charge for that."');
    expect(renderQuotedCase(quotedCases().link_question!, 'inbound', configFor('quoted'))).toContain(
      'Promises already made to this customer (keep to every one; contradict none):\n- none',
    );
  });

  it('keeps the quote link’s standing and the scoping view out', () => {
    const view = renderQuotedCase(quotedCases().repricing!, 'inbound', configFor('quoted'));
    expect(view).toContain('BEING RE-PRICED');
    expect(view).not.toContain('Field vocabulary');
    expect(view).not.toContain('Brief so far');
  });
});

describe('the gates stay the same under the split', () => {
  // A scripted model that tries each refused move; the guards answer from code, never from the prompt.
  const script = [
    {
      tools: [
        { name: 'read_quote', input: { quote_ref: null } },
        { name: 'propose_slots', input: { within: 'this_week' } },
        {
          name: 'send_message',
          input: { text: 'Your total is £480 and Thursday at 9am is booked, payment taken.', template: null },
        },
      ],
    },
    { final: FINAL },
  ];

  const refusals = async (name: string, replay: LeadTurnInput['replay']) => {
    const client = new FakeModelClient({ lead: ({ n }) => script[n - 1] ?? { final: FINAL } });
    const c = quotedCases()[name]!;
    const res = await runLeadTurn(input(client, c, replay));
    return {
      tools: res.toolCalls.map((t) => [t.name, t.refused ?? null]),
      reply: res.reply,
      effects: res.effects,
      exit: res.exit,
    };
  };

  it.each(['unproven', 'link_question', 'staff_promise', 'repricing'])(
    'refuses what production refuses on the %s case',
    async (name) => {
      const production = await refusals(name, undefined);
      const split = await refusals(name, { quotedSplit: true });
      expect(split).toEqual(production);
    },
  );

  it('still refuses to read a quote for an unproven identity and a figure or a booking claim', async () => {
    const split = await refusals('unproven', { quotedSplit: true });
    expect(split.tools[0]).toEqual(['read_quote', expect.stringMatching(/identity|proven/i)]);
    const send = split.tools.find(([name]) => name === 'send_message')!;
    expect(send[1]).toEqual(expect.stringMatching(/./));
    expect(split.reply).toBeNull();
  });
});
