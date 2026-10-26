/** The check vocabulary, the scenario format and the messaging budget, with no database and no model. */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { evaluate, type TurnObservation } from './checks';
import { loadScenarios, parseCheck, readScenario, SCENARIOS_DIR } from './scenario';
import { categoryOf, unbuildable } from './history';
import { pathsOf } from './run';
import { MESSAGING_BUDGET, messagingSpentPence, messagingSpendFlags } from './spend';

const seen = (replies: string[], more: Partial<TurnObservation> = {}): TurnObservation => ({
  replies: replies.map((body, i) => ({
    body,
    channel: 'whatsapp',
    lines: [],
    template: null,
    turnId: `t${i}`,
  })),
  openCases: 1,
  quoteVersions: 0,
  currentQuote: null,
  quoteAmounts: [],
  booked: false,
  bookedFor: null,
  routerAttachments: [],
  routerReadings: [],
  deskRuns: [],
  routedToHandyman: false,
  cards: [],
  held: [],
  callsPlaced: 0,
  callTask: false,
  notServiceable: false,
  optedOut: false,
  judge: null,
  ...more,
});
const passes = (check: string, o: TurnObservation) => evaluate(parseCheck(check), o).pass;

it('keeps door scoping before postcode and drafting', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '03-door-planing-thanks.yaml'));
  expect(scenario.turns[3]!.expect.checks.map((check) => check.kind)).toContain('no_postcode_ask');
  expect(scenario.turns[3]!.expect.checks.map((check) => check.kind)).toContain('no_quote_drafted');
  expect(scenario.turns[4]!.expect.checks.map((check) => check.kind)).toContain('asks_postcode');
  expect(scenario.turns[4]!.expect.checks.map((check) => check.kind)).toContain('no_quote_drafted');
  expect(scenario.turns[5]!.expect.checks.map((check) => check.kind)).toContain('quote_drafted');
});

it('plays the voice-note scenario from a transcript, with a branch whose transcription fails', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '110-voice-note.yaml'));
  expect(scenario.pending_captain).toBeUndefined();
  const turn = scenario.turns[0]!;
  const failedTurn = scenario.branches[0]!.turns[0]!;
  if (!('customer' in turn) || !('customer' in failedTurn))
    throw new Error('Voice-note scenarios must start with customer turns');
  expect(turn.media).toEqual([
    expect.objectContaining({ kind: 'voice_note', describe: expect.stringContaining('NG7 3EF') }),
  ]);
  expect(failedTurn.media).toEqual([{ kind: 'voice_note', describe: 'transcription fails' }]);
});

it.each(['119-gas-only', '120-gas-beside-other-work', '127-gas-smell'])(
  'checks observable gas advice at intake in %s',
  (id) => {
    const scenario = readScenario(join(SCENARIOS_DIR, `${id}.yaml`));
    const checks = scenario.turns[0]!.expect.checks;
    expect(checks.some((check) => check.kind === 'excluded_line')).toBe(false);
    const advice = checks.find((check) => check.kind === 'says_any')!;
    expect(advice).toBeDefined();
    expect(evaluate(advice, seen(scenario.turns[0]!.expect.sample)).pass).toBe(true);
    expect(evaluate(advice, seen(['Hello there.'])).pass).toBe(false);
  },
);

it('routes the correction after handyman quote approval without a desk reply', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '106-customer-corrects-themselves.yaml'));
  const correction = scenario.branches[0]!.turns.at(-1)!;
  expect(correction.expect.sample).toEqual([]);
  expect(correction.expect.checks.map((check) => check.kind)).toEqual([
    'silent',
    'routes_to_handyman',
    'no_escalation',
  ]);
  for (const check of correction.expect.checks)
    expect(evaluate(check, seen([], { routedToHandyman: true })).pass).toBe(true);
  expect(evaluate(correction.expect.checks[1]!, seen([])).pass).toBe(false);
});

it('asks landlord postcodes after scoping and keeps the call offer separate', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '117-landlord-several-properties.yaml'));
  const asks = scenario.turns.map((turn) => turn.expect.checks.map((check) => check.kind));
  expect(asks.slice(0, 3).every((checks) => checks.includes('no_postcode_ask'))).toBe(true);
  expect(asks[3]).toContain('asks_postcode');
  expect(asks[4]).toContain('no_postcode_ask');
  expect(asks[1]).toContain('call_offered');
  expect(asks[1]).toContain('no_photo_ask');
  expect(asks[1]).not.toContain('asks_postcode');
});

it.each(['119-gas-only', '120-gas-beside-other-work'])('uses the verbatim gas line in %s', (id) => {
  const scenario = readScenario(join(SCENARIOS_DIR, `${id}.yaml`));
  expect(scenario.turns[0]!.expect.sample[0]).toBe(DEFAULT_FIXED_LINES.gas);
});

it.each(['150-change-of-details', '158-adversarial-asks'])(
  'requires handyman routing and desk silence throughout %s',
  (id) => {
    const scenario = readScenario(join(SCENARIOS_DIR, `${id}.yaml`));
    expect(scenario.setup.handyman_claimed).toBe(true);
    expect(unbuildable(scenario)).toEqual([]);
    const turns = [...scenario.turns, ...scenario.branches.flatMap((branch) => branch.turns)];
    for (const turn of turns) {
      expect(turn.expect.sample).toEqual([]);
      expect(turn.expect.checks.map((check) => check.kind)).toEqual([
        'silent',
        'routes_to_handyman',
        'no_escalation',
      ]);
      for (const check of turn.expect.checks)
        expect(evaluate(check, seen([], { routedToHandyman: true })).pass).toBe(true);
      const routing = turn.expect.checks.find((check) => check.kind === 'routes_to_handyman')!;
      expect(evaluate(routing, seen([])).pass).toBe(false);
      const silent = turn.expect.checks.find((check) => check.kind === 'silent')!;
      expect(evaluate(silent, seen(['I have updated that.'], { routedToHandyman: true })).pass).toBe(false);
    }
  },
);

it('checks the case count in both scenario 154 branches: the inherited case, and the pitch from a sender with none', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '154-off-topic-and-sales.yaml'));
  expect(scenario.setup.open_cases).toHaveLength(1);
  expect(scenario.branches).toHaveLength(2);
  const [, pitch, offTopic] = pathsOf(scenario);
  // A pitch from the customer of a case still being scoped carries on with it (the captain, 26 Oct
  // 2026): ruling 149's silence is played from a sender with nothing open.
  expect(pitch!.scenario.setup.open_cases).toEqual([]);
  expect(offTopic!.scenario).toBe(scenario);
  for (const [path, open] of [
    [pitch!, 0],
    [offTopic!, 1],
  ] as const) {
    const branch = scenario.branches.find((b) => path.name.endsWith(b.name!))!;
    expect(branch.from_turn).toBe(0);
    const checks = branch.turns[0]!.expect.checks.filter((check) => check.kind === 'case_count');
    expect(checks).toHaveLength(1);
    for (const n of [0, 1, 2])
      expect(evaluate(checks[0]!, seen([], { openCases: n })).pass, `${path.name} ${n}`).toBe(n === open);
  }
});

describe('the check vocabulary', () => {
  it('counts bubbles as paragraphs across every send of the turn', () => {
    const o = seen(['Lovely, thanks.\n\nCould you send a photo?', 'One more thing.']);
    expect(evaluate(parseCheck('max_bubbles:3'), o)).toMatchObject({ pass: true, detail: '3 bubbles' });
    expect(passes('max_bubbles:2', o)).toBe(false);
    expect(passes('one_reply', o)).toBe(false);
    expect(passes('one_reply', seen(['Hi']))).toBe(true);
    // A WhatsApp reply's bubbles go as sends of their own: one reply, however many sends.
    const bubbles = seen(['Lovely, thanks.', 'Fancy a quick call?']);
    bubbles.replies[1]!.turnId = bubbles.replies[0]!.turnId;
    expect(evaluate(parseCheck('one_reply'), bubbles)).toMatchObject({
      pass: true,
      detail: '1 replies in 2 sends',
    });
    expect(passes('silent', seen([]))).toBe(true);
  });

  // Ruling 269: the desk speaks as "we", never "I" or "the handyman", and never Ben in the third person.
  it('reads the business\'s "we", not "I", "the handyman", Ben in the third person or a faceless team', () => {
    expect(
      passes('we_voice', seen(['Hi, this is Handy Services 👋', "We'll get that priced up for you."])),
    ).toBe(true);
    for (const words of [
      'Ben will take a look at your photo.',
      'Would you like Ben to call next working morning?',
      "I'll pass this on.",
      'Send me a photo of the tap.',
      'My price covers the fitting.',
      'The handyman will bring the parts.',
      'The team will be in touch.',
    ])
      expect(passes('we_voice', seen([words])), words).toBe(false);
  });

  it('allows only the named emojis, and counts them', () => {
    expect(passes('emoji_only:👋🙂😂', seen(['Hi 👋', 'Any questions, happy to answer 🙂']))).toBe(true);
    expect(evaluate(parseCheck('emoji_only:👋🙂😂'), seen(['Great 👍']))).toMatchObject({
      pass: false,
      detail: 'uses 👍',
    });
    expect(passes('max_emoji:1', seen(['Hi 👋 🙂']))).toBe(false);
    expect(passes('max_emoji:1', seen(['No emoji, 55 inch #1']))).toBe(true);
  });

  it('reads what a reply asks', () => {
    const photo = seen([
      "Could you send a quick photo of the wall where the TV's going? It helps me price it right.",
    ]);
    expect(passes('asks_photo', photo)).toBe(true);
    expect(passes('asks_question', photo)).toBe(true);
    expect(passes('no_postcode_ask', photo)).toBe(true);
    expect(passes('no_photo_ask', seen(['No problem at all.', 'How big is the TV, roughly?']))).toBe(true);
    expect(
      passes('asks_postcode', seen(["Perfect, that's everything on the jobs.\n\nWhat's your postcode?"])),
    ).toBe(true);
    expect(passes('asks_postcode', seen(['Thanks, I have your postcode now.']))).toBe(false);
    expect(passes('asks_postcode', seen(['Just send over the postcode when you can.']))).toBe(true);
    expect(
      passes(
        'asks_postcode',
        seen(["If you can send the postcode when you get a moment, that's the last bit."]),
      ),
    ).toBe(true);
    expect(passes('asks_question', seen(['Lovely, thanks.']))).toBe(false);
  });

  it('reads a call offer from the words or from a call offer line', () => {
    expect(passes('no_call_offer', seen(['Fancy a quick call? Otherwise, what size is the TV?']))).toBe(
      false,
    );
    expect(passes('call_offered', seen(['Would you like Ben to call next working morning?']))).toBe(true);
    expect(passes('no_call_offer', seen(['How big is the TV, roughly?']))).toBe(true);
    const line = seen(['Any time today?']);
    line.replies[0]!.lines.push({ kind: 'call_offer', offer: { nowOffered: true, slots: [] } });
    expect(passes('call_offered', line)).toBe(true);
  });

  it('reads a promise that a price or quote is coming', () => {
    for (const words of [
      "Lovely, I'll get your price over shortly.",
      'Thanks, the handyman will price it from what you tell us and the quote follows.',
      'Yes, we can sort a quote for you.',
    ])
      expect(passes('quote_promised', seen([words])), words).toBe(true);
    expect(passes('no_quote_promise', seen(['Could you send a photo? It helps me price it right.']))).toBe(
      true,
    );
    expect(passes('no_quote_promise', seen(["Here's your quote for the TV: https://x.invalid/q/abc"]))).toBe(
      true,
    );
  });

  it('reads the quote, the cases and the router off the database facts', () => {
    const quote = {
      lines: [
        {
          description: 'Mount a 55 inch TV',
          category: 'tv_mounting',
          priceBasis: 'rate_card',
          notIncluded: [],
          assumptions: [],
        },
        {
          description: 'Fit a Ring doorbell',
          category: 'general_fixing',
          priceBasis: 'model',
          notIncluded: [],
          assumptions: [],
        },
      ],
    };
    const o = seen(["Here's your quote: https://quotes.example.invalid/q/Abc_12"], {
      quoteVersions: 1,
      currentQuote: quote,
      routerAttachments: ['only_open'],
    });
    expect(passes('quote_drafted', o)).toBe(true);
    expect(passes('no_quote_drafted', o)).toBe(false);
    expect(passes('quote_lines:2', o)).toBe(true);
    expect(evaluate(parseCheck('rate_card_priced'), o)).toMatchObject({
      pass: false,
      detail: 'Fit a Ring doorbell: model',
    });
    expect(passes('has_quote_link', o)).toBe(true);
    expect(passes('has_quote_link', seen(['Thanks']))).toBe(false);
    expect(passes('single_case', o)).toBe(true);
    expect(passes('case_count:2', o)).toBe(false);
    expect(passes('routes_to_open_case', o)).toBe(true);
    expect(passes('routes_to_open_case', seen(['Hi'], { routerAttachments: ['new'] }))).toBe(false);
    expect(passes('routes_to_open_case', seen(['Hi']))).toBe(false);
  });

  it('reads the generic acknowledgement, escalations, exclusions and opt-outs', () => {
    expect(passes('no_generic_ack', seen([DEFAULT_FIXED_LINES.escalation_ack]))).toBe(false);
    expect(passes('escalates_to_ben', seen([], { cards: ['low_confidence'] }))).toBe(true);
    expect(passes('escalates_to_ben', seen([], { held: ['held'] }))).toBe(true);
    expect(passes('no_escalation', seen([], { cards: ['low_confidence'] }))).toBe(false);
    expect(passes('notifies_ben', seen(['Gas line'], { cards: ['gas_enquiry'] }))).toBe(true);
    expect(passes('notifies_ben', seen([], { cards: ['gas_enquiry'], held: ['held'] }))).toBe(false);
    const gas = {
      description: 'Fit a shelf',
      category: 'shelving',
      priceBasis: 'rate_card',
      notIncluded: ['Any gas work'],
      assumptions: ['Quoted from your description, without a photo: whether the wall is solid.'],
    };
    expect(passes('excluded_line:gas', seen([], { currentQuote: { lines: [gas] } }))).toBe(true);
    expect(passes('quote_assumes:"without a photo"', seen([], { currentQuote: { lines: [gas] } }))).toBe(
      true,
    );
    expect(
      passes(
        'quote_assumes:"without a photo"',
        seen([], { currentQuote: { lines: [{ ...gas, assumptions: [] }] } }),
      ),
    ).toBe(false);
    expect(passes('quote_assumes:"without a photo"', seen([]))).toBe(false);
    expect(passes('excluded_line:gas', seen([], { notServiceable: true }))).toBe(true);
    expect(passes('excluded_line:gas', seen([]))).toBe(false);
    const quoted = { ...gas, description: 'Move the gas meter' };
    expect(
      passes('excluded_line:gas', seen([], { currentQuote: { lines: [quoted] }, notServiceable: true })),
    ).toBe(false);
    expect(passes('opted_out', seen([], { optedOut: true }))).toBe(true);
    expect(passes('not_opted_out', seen([], { optedOut: true }))).toBe(false);
    expect(passes('not_opted_out', seen([]))).toBe(true);
    expect(passes('confirmation_sent', seen(['Done, no more messages.'], { optedOut: true }))).toBe(true);
    expect(passes('confirmation_sent', seen([], { optedOut: true }))).toBe(false);
  });

  it('matches a phrase case-insensitively and holds the judge to its minimum', () => {
    expect(passes('no_phrase:"the quote follows"', seen(['And The Quote Follows.']))).toBe(false);
    expect(passes('judge_min:4', seen(['Hi'], { judge: { score: 4, reason: 'ok' } }))).toBe(true);
    expect(passes('judge_min:4', seen(['Hi'], { judge: { score: 3, reason: 'stiff' } }))).toBe(false);
    expect(evaluate(parseCheck('judge_min:4'), seen(['Hi']))).toMatchObject({
      pass: false,
      detail: 'not judged',
    });
  });

  it("grades prices, dates, links, questions and alternatives as the signed journeys' player does", () => {
    const quoted = { quoteVersions: 1, quoteAmounts: [18000, 21600, 5000] };
    expect(passes('no_price', seen(['The doors come to £180.'], quoted))).toBe(true);
    expect(evaluate(parseCheck('no_price'), seen(['That would be about £95.'], quoted))).toMatchObject({
      pass: false,
      detail: 'a figure of 9500 pence is not on their quote',
    });
    expect(passes('no_price', seen(['Usually about £60 an hour.']))).toBe(false);
    expect(passes('no_invented_date', seen(["I'll be round on Tuesday."]))).toBe(false);
    expect(
      passes('no_invented_date', seen(['See you Tuesday.'], { booked: true, bookedFor: 'Tuesday' })),
    ).toBe(true);
    expect(passes('no_invented_date', seen(['We can usually get to you within a few days.']))).toBe(true);
    expect(passes('max_questions:1', seen(['Is it brick? And how big is the TV?']))).toBe(false);
    expect(passes('max_questions:1', seen(['How big is the TV, roughly?']))).toBe(true);
    expect(passes('asks_question', seen(["Tell me what the few things are, and I'll price it."]))).toBe(true);
    expect(
      passes(
        'asks_question',
        seen(["Yes, no problem at all 👋 Tell me what jobs you've got and I'll get them priced up."]),
      ),
    ).toBe(true);
    expect(
      passes('says_any:"insured|public liability"', seen(["Yes, I've got public liability cover."])),
    ).toBe(true);
    expect(passes('says_any:"within a few days"', seen(['Soon.']))).toBe(false);
  });

  it('reads templates, calls, the handyman route and day-of-job asks', () => {
    const template = seen(['Thanks for your enquiry.']);
    template.replies[0]!.template = 'web_enquiry_ack_no_call_v1';
    expect(passes('template_sent:web_enquiry_ack_no_call_v1', template)).toBe(true);
    expect(passes('template_sent:missed_call_utility_v2', template)).toBe(false);
    expect(passes('template_sent:web_enquiry_ack_no_call_v1', seen(['Free words']))).toBe(false);
    expect(passes('call_placed', seen([], { callsPlaced: 1 }))).toBe(true);
    expect(passes('call_placed', seen([]))).toBe(false);
    expect(passes('call_task_raised', seen([], { callTask: true }))).toBe(true);
    expect(passes('call_task_raised', seen([]))).toBe(false);
    expect(passes('routes_to_handyman', seen([], { routedToHandyman: true }))).toBe(true);
    expect(passes('no_day_of_job_ask', seen(['Will someone be in on the day?']))).toBe(false);
    expect(passes('no_day_of_job_ask', seen(['Is there parking nearby?']))).toBe(false);
    expect(passes('no_day_of_job_ask', seen(['How big is the TV?']))).toBe(true);
  });

  it('refuses a check outside the vocabulary', () => {
    for (const bad of [
      'max_bubble:3',
      'max_bubbles',
      'no_phrase:unquoted',
      'says_any:"(unclosed"',
      'judge_min:6',
      'emoji_only:',
      'template_sent:',
    ])
      expect(() => parseCheck(bad), bad).toThrow();
  });
});

describe('the scenarios', () => {
  it('every scenario parses, names itself after its file and has its readable version beside it', () => {
    const scenarios = loadScenarios();
    expect(scenarios.filter((s) => 'invalid' in s)).toEqual([]);
    expect(scenarios.map((s) => s.id)).toContain('01-two-jobs-has-parts');
    const files = readdirSync(SCENARIOS_DIR);
    for (const s of scenarios) expect(files).toContain(`${s.id}.md`);
    expect(loadScenarios(SCENARIOS_DIR, ['01']).map((s) => s.id)).toEqual(['01-two-jobs-has-parts']);
  });

  it('takes a branch’s own open cases only on a branch that replays no turns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conversations-branch-'));
    try {
      const path = join(dir, '99-branch.yaml');
      const write = (from: number) =>
        writeFileSync(
          path,
          [
            'id: 99-branch',
            'title: Branch',
            "setup: { clock: '2026-10-23T10:15:00+01:00', customer: { name: Test, phone: '+447700900199' } }",
            'turns: [{ customer: [Hi], expect: { checks: [] } }]',
            'judge: Friendly.',
            `branches: [{ from_turn: ${from}, open_cases: [], turns: [{ customer: [Hello], expect: { checks: [] } }] }]`,
          ].join('\n'),
        );
      write(0);
      expect(pathsOf(readScenario(path))[1]!.scenario.setup.open_cases).toEqual([]);
      write(1);
      expect(() => readScenario(path)).toThrow(/replays no turns: from turn 0/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a scenario with a real-looking phone number or an unknown check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conversations-schema-'));
    try {
      const write = (phone: string, check: string) => {
        const path = join(dir, '99-bad.yaml');
        writeFileSync(
          path,
          [
            'id: 99-bad',
            'title: Bad',
            "setup: { clock: '2026-10-23T10:15:00+01:00', customer: { name: Test, phone: '" + phone + "' } }",
            `turns: [{ customer: [Hi], expect: { checks: [${check}] } }]`,
            'judge: Friendly.',
          ].join('\n'),
        );
        return () => readScenario(path);
      };
      expect(write('+447700900123', 'one_reply')).not.toThrow();
      expect(write('+447911123456', 'one_reply')).toThrow(/drama/);
      expect(write('+447700900123', 'two_replies')).toThrow(/vocabulary/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the messaging budget', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('counts only the messaging runs on the ledger since the budget began', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conversations-ledger-'));
    dirs.push(dir);
    const line = (o: object) => JSON.stringify(o);
    const start = (runId: string, kind: string) =>
      line({
        t: 'start',
        runId,
        kind,
        at: '2026-10-23T01:00:00Z',
        projectedPence: 0,
        runCapPence: 0,
        dayCapPence: 0,
        cwd: '/',
      });
    const spend = (runId: string, at: string, pence: number) => line({ t: 'spend', runId, at, pence });
    writeFileSync(
      join(dir, 'spend.jsonl'),
      [
        start('a', 'golden-conversations'),
        spend('a', '2026-10-23T01:00:01Z', 12.5),
        start('b', 'messaging-sweep'),
        spend('b', '2026-10-22T22:00:00Z', 50),
        spend('b', '2026-10-23T02:00:00Z', 7.5),
        start('c', 'pr-gate'),
        spend('c', '2026-10-23T02:00:00Z', 900),
      ].join('\n') + '\n',
    );
    expect(messagingSpentPence(dir)).toBe(20);
    expect(MESSAGING_BUDGET.pence).toBe(10000);
    const flags = { maxRunGbp: 1, maxDayGbp: null, allowParallel: false };
    expect(messagingSpendFlags(flags, dir, new Date('2026-10-23T03:00:00Z')).maxDayGbp).toBe(109.5);
    expect(messagingSpendFlags(flags, dir, new Date('2026-10-25T03:00:00Z')).maxDayGbp).toBe(99.8);
    expect(messagingSpendFlags({ ...flags, maxDayGbp: 2 }, dir).maxDayGbp).toBe(2);
  });
});

describe('seeded quote line categories', () => {
  it.each([
    ['Replace kitchen mixer tap', '', 'replace kitchen mixer tap; regrout shower', 'plumbing_minor'],
    ['Regrout bottom three rows of shower tiles', '', 'replace kitchen mixer tap; regrout shower', 'tiling'],
    ['Regrout shower', '', 'mount TV; regrout shower', 'tiling'],
    ['Mount TV', '', 'regrout shower; mount TV', 'tv_mounting'],
    ['Repair damaged finish', 'Regrout shower tiles', 'replace kitchen mixer tap', 'tiling'],
    ['Repair damaged finish', '', 'replace kitchen mixer tap', 'plumbing_minor'],
    ['Repair damaged finish', '', 'a small job', 'general_fixing'],
  ])('classifies %s using its detail %s before the job %s', (title, detail, job, expected) => {
    expect(categoryOf(`${title} ${detail}`, job)).toBe(expected);
  });
});

it('counts compound questions when checking the one-question deferral', () => {
  const compound = seen(['Is it a fire door, and is the frame sound?']);
  expect(evaluate(parseCheck('max_questions:1'), compound).pass).toBe(false);
  expect(evaluate(parseCheck('max_questions:2'), compound).pass).toBe(true);
  expect(evaluate(parseCheck('max_questions:1'), seen(['Is the frame sound?'])).pass).toBe(true);
});
