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
import { houseRulesWords } from '@handy-os/contracts';
import { describe, expect, it, vi } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { LEAD_SYSTEM } from '../skills/handy/standing';
import { rulesOf } from '../tools/lead/tools';
import { configFor, leadCase } from '../tools/lead/test-case';
import { knowledgeBlock } from '../tools/lead/business-facts';
import { runLeadTurn, type LeadTurnInput } from './loop';
import { offerLines, renderCase, renderQuotedCase, stateBlock } from './prompt';
import { quotedStanding, quotedSplitApplies, quotedSplitSystem, skillList } from './quoted-split';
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
    for (const [name, hash] of Object.entries(expected))
      expect(sha(renderCase(cases[name]!, 'inbound', configFor(cases[name]!.state))), name).toBe(hash);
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

describe('the loop’s own choice of composer', () => {
  const knowledge = knowledgeBlock([]);
  const firstCall = async (name: string, replay?: LeadTurnInput['replay']) => {
    const client = new FakeModelClient({ lead: () => ({ final: FINAL }) });
    const c = quotedCases()[name]!;
    await runLeadTurn(input(client, c, replay));
    return { call: client.calls[0]!, c };
  };

  it('sends the default path the whole production pair, exactly', async () => {
    const { call, c } = await firstCall('photo_offer_complaint');
    expect(call.system).toBe(
      `${LEAD_SYSTEM}\n\n${houseRulesWords(rulesOf(c))}\n\n${knowledge}\n\n${stateBlock(configFor('quoted'))}`,
    );
    expect(call.user).toBe(
      JSON.stringify({ role: 'user', text: renderCase(c, 'inbound', configFor('quoted')) }),
    );
  });

  it('sends an opted-in quoted turn the split system and case view, media evidence id included', async () => {
    const { call, c } = await firstCall('photo_offer_complaint', { quotedSplit: true });
    expect(call.system).toBe(
      quotedSplitSystem({ houseRules: houseRulesWords(rulesOf(c)), knowledge, config: configFor('quoted') }),
    );
    expect(call.user).toBe(
      JSON.stringify({ role: 'user', text: renderQuotedCase(c, 'inbound', configFor('quoted')) }),
    );
    expect(call.user).toContain('img-77 image: a dripping tap');
    expect(call.user).toContain('Evidence you may cite: messages 1 to 1; media img-77; quote Q-1007');
    expect(call.system).not.toContain('Scoping. Record what the customer');
  });

  it('builds the split only on the first replay turn, never at import', async () => {
    vi.resetModules();
    vi.doMock('../skills/handy/standing', () => ({ LEAD_SYSTEM: 'standing text that was edited' }));
    try {
      const fresh = await import('./quoted-split');
      expect(() => fresh.quotedStanding()).toThrow(/scoping-only paragraph/);
    } finally {
      vi.doUnmock('../skills/handy/standing');
      vi.resetModules();
    }
  });
});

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
      expect(quotedStanding()).toContain(shared.find((p) => p.startsWith(head))!);
    expect(quotedStanding()).toContain(
      'Once a quote has been sent to them it is theirs: never say it is coming',
    );
    expect(quotedStanding()).not.toContain('When the case moves to ready');
    for (const head of ['Scoping. ', 'Invitations. ', 'Where we work. ', 'The video ask. '])
      expect(quotedStanding()).not.toContain(`\n\n${head}`);
    expect(quotedStanding()).toContain('Put the exact invitation wording offer_call returns in send_message');
    expect(quotedStanding().length).toBeLessThan(LEAD_SYSTEM.length - 12_000);
  });

  it('leaves out the two pre-quote choice sentences and keeps the rest of the answer-first paragraph', () => {
    const answer = quotedStanding()
      .split('\n\n')
      .find((p) => p.startsWith('Answer what they said first. '))!;
    expect(answer).not.toContain('Before their quote, when they ask which of two ways');
    expect(answer).not.toContain('supply_both_ways_');
    expect(answer).toContain('A customer pressing for their price');
    expect(answer).toContain('A discount or a lower price asked for (haggling)');
    expect(LEAD_SYSTEM).toContain('supply_both_ways_<material>');
  });

  it('keeps HAO-1113’s approved roster of ten skills as reminders, without growth, and marks the unbuilt ones', () => {
    expect(skillList().split('\n').slice(1)).toEqual([
      '- scoping: chat_scoping, ready, not_serviceable',
      '- quoted: quoted',
      '- job_day: booked',
      '- landlord: landlord',
      '- booking: not built yet',
      '- aftercare: post_job',
      '- money: not built yet',
      '- team: woken by the clock',
      '- watch: woken by the clock',
      '- outreach_prep: woken by the clock',
    ]);
  });

  it('puts the standing text, house rules, knowledge, the roster and the stage block in that order', () => {
    const list = skillList();
    const system = quotedSplitSystem({
      houseRules: houseRulesWords(rulesOf(leadCase())),
      knowledge: knowledgeBlock([]),
      config: configFor('quoted'),
    });
    expect(system.startsWith(quotedStanding())).toBe(true);
    expect(system.endsWith(stateBlock(configFor('quoted')))).toBe(true);
    expect(system.indexOf(list)).toBeGreaterThan(system.indexOf(quotedStanding()));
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

  it('pins only the exact reserved promise note, never a lookalike', () => {
    const view = renderQuotedCase(quotedCases().lookalike_notes!, 'inbound', configFor('quoted'));
    expect(view).toContain('- staff_promise: "valve brought at no charge" (from message 1)');
    expect(view).not.toContain('lookalike key');
    expect(view).not.toContain('customer wish');
  });

  it('keeps the offer they came from and a complaint already on the desk, as production words them', () => {
    const c = quotedCases().photo_offer_complaint!;
    const view = renderQuotedCase(c, 'inbound', configFor('quoted'));
    expect(view).toContain(offerLines(c)[0]);
    expect(view).toContain("complaint: their latest message is a complaint and it is on Ben's desk already");
    expect(renderCase(c, 'inbound', configFor('quoted'))).toContain(offerLines(c)[0]);
  });

  it('keeps the quote link’s standing and the scoping view out', () => {
    const view = renderQuotedCase(quotedCases().repricing!, 'inbound', configFor('quoted'));
    expect(view).toContain('BEING RE-PRICED');
    expect(view).not.toContain('Field vocabulary');
    expect(view).not.toContain('Brief so far');
  });
});

describe('the gates stay the same under the split', () => {
  const quote = {
    ref: 'Q-1004',
    status: 'sent' as const,
    lines: [{ id: 'l1', label: 'Fit a shelf', pence: 9500, status: 'unanswered' as const }],
    totalPence: 9500,
    depositPence: 2500,
    link: 'https://handy.example/q/s1',
  };
  const ports = { knowledge: () => [], readQuote: async () => quote };

  // One scripted try per turn, so each guard answers on its own: a refusal on the first never hides the second.
  const attempt = async (
    name: string,
    replay: LeadTurnInput['replay'],
    tools: { name: string; input: Record<string, unknown> }[],
  ) => {
    const client = new FakeModelClient({ lead: ({ n }) => (n === 1 ? { tools } : { final: FINAL }) });
    const res = await runLeadTurn({ ...input(client, quotedCases()[name]!, replay), ports });
    return {
      refusals: res.toolCalls.map((t) => [t.name, t.refused ?? null]),
      reply: res.reply,
      effects: res.effects,
    };
  };
  const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
  const read = { name: 'read_quote', input: { quote_ref: null } };

  it('refuses an unproven contact the quote before anything else', async () => {
    for (const replay of [undefined, { quotedSplit: true } as const]) {
      const got = await attempt('unproven', replay, [read]);
      expect(got.refusals).toEqual([['read_quote', expect.stringMatching(/identity is not proven/)]]);
    }
  });

  it.each([
    ['a figure', 'Your total is £480.', /no price: totals, deposits/],
    [
      'a named day',
      'We can do Thursday the 22nd at 9am.',
      /names a day: on a sent quote the customer picks their day on the quote link/,
    ],
    ['a booking', 'Good news, you are booked in with us.', /says a booking has been made/],
    ['a payment', 'Your deposit payment has gone through.', /says a payment has been made/],
  ])(
    'refuses %s with its own reason and stages no reply, as production does',
    async (_what, text, reason) => {
      const production = await attempt('link_question', undefined, [send(text)]);
      const split = await attempt('link_question', { quotedSplit: true }, [send(text)]);
      expect(split).toEqual(production);
      expect(split.refusals).toEqual([['send_message', expect.stringMatching(reason)]]);
      expect(split.reply).toBeNull();
      expect(split.effects).toEqual([]);
    },
  );

  it('withholds the link and figures while the quote is being re-priced, and refuses the stale link', async () => {
    for (const replay of [undefined, { quotedSplit: true } as const]) {
      const got = await attempt('repricing', replay, [read, send('It is here: https://handy.example/q/s1')]);
      expect(got.refusals[0]).toEqual(['read_quote', null]);
      expect(got.refusals[1]).toEqual([
        'send_message',
        expect.stringMatching(/will not let them book right now \(it is being re-priced\)/),
      ]);
      expect(got.reply).toBeNull();
    }
    const client = new FakeModelClient({ lead: ({ n }) => (n === 1 ? { tools: [read] } : { final: FINAL }) });
    const res = await runLeadTurn({
      ...input(client, quotedCases().repricing!, { quotedSplit: true }),
      ports,
    });
    expect(res.toolCalls[0]!.result).toMatchObject({ link: null, linkState: 'repricing' });
    expect(JSON.stringify(res.toolCalls[0]!.result)).not.toMatch(/9500|95\.00|handy\.example/);
  });
});
