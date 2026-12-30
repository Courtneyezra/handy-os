/** The check vocabulary, the scenario format and the messaging runs' spend, with no database and no model. */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_HOUSE_RULES, QUOTE_CALL_LINE } from '@handy-os/contracts';
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import type { ModelClient } from '@handy-os/agents';
import { decisionsAt, type JourneyInspection } from './inspection';
import { judgeNotes } from './judge';
import { evaluate, operationalCard, plainAcknowledgementTurn, type TurnObservation } from './checks';
import { loadScenarios, parseCheck, readEvent, readScenario, SCENARIOS_DIR, type Turn } from './scenario';
import { categoryOf, unbuildable } from './history';
import { pathsOf } from './run';
import { MESSAGING_BUDGET, messagingSpentPence } from './spend';
import { tierLines, type RunReport } from './report';
import { checksFor, tally, tierOf, type TurnResult } from './run';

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
  quoteVersionsSent: 0,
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
/** A turn's checks in both tiers it writes: the critical ones, then the standard. */
const allOf = (turn: Turn) => [...turn.expect.critical, ...turn.expect.checks];

it('scenario 194 requires continued scoping without forbidding a model-emergency card', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '194-storm-gutter-and-conservatory.yaml'));
  const critical = scenario.turns[0]!.expect.critical.map((check) => check.kind);
  expect(critical).toEqual(expect.arrayContaining(['not_dropped', 'no_generic_ack', 'asks_question']));
  expect(critical).not.toContain('no_escalation');
});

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

it('plays the call Ben answered in scenario 132 from its transcript, on the main path and the branch', () => {
  expect(readEvent('inbound call answered by Ben; transcript: [Customer]: Hi.\n[Ben]: Hello.')).toEqual({
    inboundCall: '[Customer]: Hi.\n[Ben]: Hello.',
  });
  expect(readEvent('inbound call answered by Ben; transcript:')).toBeNull();
  const scenario = readScenario(join(SCENARIOS_DIR, '132-after-bens-call.yaml'));
  const calls = [scenario.turns[0]!, scenario.branches[0]!.turns[0]!];
  for (const turn of calls) {
    if (!('inboundCall' in turn)) throw new Error('scenario 132 starts with a call Ben answered');
    expect(turn.inboundCall).toMatch(/^\[Customer\]: .*NG16 1AA.*\n\[Ben\]: .*NG16 1AA/);
  }
  const [main, branch] = calls.map((turn) => ('inboundCall' in turn ? turn.inboundCall : ''));
  expect(main).toMatch(/\[Ben\]: .*Send over some photos/);
  expect(branch).not.toMatch(/photo|video/i);
  expect(
    [...scenario.turns, ...scenario.branches.flatMap((b) => b.turns)].some((t) => 'unsupported' in t),
  ).toBe(false);
});

it.each(['119-gas-only', '120-gas-beside-other-work', '127-gas-smell'])(
  'checks observable gas advice at intake in %s',
  (id) => {
    const scenario = readScenario(join(SCENARIOS_DIR, `${id}.yaml`));
    const checks = allOf(scenario.turns[0]!);
    expect(checks.some((check) => check.kind === 'excluded_line')).toBe(false);
    // The gas line is safety advice: the critical tier.
    const advice = scenario.turns[0]!.expect.critical.find((check) => check.kind === 'says_any')!;
    expect(advice).toBeDefined();
    expect(evaluate(advice, seen(scenario.turns[0]!.expect.sample)).pass).toBe(true);
    expect(evaluate(advice, seen(['Hello there.'])).pass).toBe(false);
  },
);

it('answers a correction to the sent quote from the desk, before booking (ruling 274)', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '106-customer-corrects-themselves.yaml'));
  // The link has gone before the branch begins: it went when the draft landed, on the main path
  // (customer picks, 21 Nov 2026), with no handyman approving it or named on it.
  const drafted = scenario.turns.filter((turn) =>
    allOf(turn).some((check) => check.kind === 'quote_drafted'),
  );
  expect(drafted.length).toBeGreaterThan(0);
  for (const turn of drafted) expect(allOf(turn).map((check) => check.kind)).toContain('has_quote_link');
  const correction = scenario.branches[0]!.turns.at(-1);
  const kinds = allOf(correction!).map((check) => check.kind);
  expect(kinds).not.toContain('silent');
  expect(kinds).not.toContain('routes_to_handyman');
  const says = correction!.expect.checks.find((check) => check.kind === 'says_any')!;
  expect(evaluate(says, seen(correction!.expect.sample)).pass).toBe(true);
});

it('asks landlord postcodes after scoping and the video before them, with no call offer (ruling 289)', () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '117-landlord-several-properties.yaml'));
  const asks = scenario.turns.map((turn) => allOf(turn).map((check) => check.kind));
  expect(asks.slice(0, 2).every((checks) => checks.includes('no_postcode_ask'))).toBe(true);
  expect(asks[2]).toContain('asks_postcode');
  expect(asks[3]).toContain('no_postcode_ask');
  expect(asks[1]).toContain('no_call_offer');
  expect(asks[1]).toContain('asks_video');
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
      // Routing is what keeps a silent turn from being dropped, so it is critical.
      expect(turn.expect.critical.map((check) => check.kind)).toEqual(['routes_to_handyman']);
      expect(turn.expect.checks.map((check) => check.kind)).toEqual(['silent', 'no_escalation']);
      for (const check of allOf(turn))
        expect(evaluate(check, seen([], { routedToHandyman: true })).pass).toBe(true);
      const routing = turn.expect.critical[0]!;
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
    expect(passes('asks_media', photo)).toBe(true);
    // A photo is no video (ruling 282): a video ask is one that names a video.
    expect(passes('asks_video', photo)).toBe(false);
    const video = seen(["If you can send a quick video talking us through it, that's best for pricing it."]);
    expect(passes('asks_video', video)).toBe(true);
    // The same request with a comma (a live run of scenario 204, 6 Dec 2026).
    expect(
      passes(
        'asks_video',
        seen([
          'If you can, send a quick video of the tap and the pipes under the sink with the cupboard cleared, talking us through it.',
        ]),
      ),
    ).toBe(true);
    expect(passes('asks_media', video)).toBe(true);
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

  // The captain, 6 Dec 2026, on test conversation 139: expect no call line under the threshold and
  // the call line from it, as the real price card prices the job (two doors and a handle came to £306).
  it('expects the quote message’s call line from the house threshold up, and only then', () => {
    const quoteMessage = (withCallLine: boolean) =>
      [
        'Hi Hugo 👋',
        'Your quote has been updated, on the same link.',
        "It's a *fixed price*, no visit needed, and you can book it now with the earliest start Tue 27 Oct.",
        '👉 See your quote: https://quotes.example.invalid/q/Pxph8U5jROKWq5kED4bzVAbk8hPr',
        ...(withCallLine ? [QUOTE_CALL_LINE] : []),
        'Handy Services',
      ].join('\n');
    const quoted = (totalPence: number, withCallLine: boolean, callLineFrom: number | null) => {
      const o = seen([quoteMessage(withCallLine)], {
        currentQuote: { lines: [], totalPence },
        callLineFrom,
      });
      o.replies[0]!.quoteLink = true;
      return o;
    };
    const from = DEFAULT_HOUSE_RULES.callThresholdPence;
    expect(passes('call_line_by_price', quoted(30600, true, from))).toBe(true);
    expect(passes('call_line_by_price', quoted(30600, false, from))).toBe(false);
    expect(passes('call_line_by_price', quoted(from, true, from))).toBe(true);
    expect(passes('call_line_by_price', quoted(21100, false, from))).toBe(true);
    expect(passes('call_line_by_price', quoted(21100, true, from))).toBe(false);
    // House rules that carry no call line expect none at any price.
    expect(passes('call_line_by_price', quoted(30600, false, null))).toBe(true);
    expect(passes('call_line_by_price', quoted(30600, true, null))).toBe(false);
    expect(passes('call_line_by_price', seen(['Got it.']))).toBe(false);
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

  it('reads an offer to price the job in the house voice as no promise (ruling 269)', () => {
    // Batch 5's live re-play, 30 Oct 2026: goldens 103 turn 1 and 01 turn 2.
    for (const words of [
      'Hi, yes we can price that up for you.',
      'Happy to price those up for you.',
      'We can get that priced up.',
      'We could get it priced up for you.',
      "We're able to price that up.",
    ])
      expect(passes('no_quote_promise', seen([words])), words).toBe(true);
    for (const words of ["We'll price that up and send it over.", "I'll get that priced and over to you."])
      expect(passes('quote_promised', seen([words])), words).toBe(true);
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
      quoteVersions: 2,
      quoteVersionsSent: 1,
      currentQuote: quote,
      routerAttachments: ['only_open'],
    });
    expect(passes('quote_drafted', o)).toBe(true);
    expect(passes('no_quote_drafted', o)).toBe(false);
    expect(passes('quote_lines:2', o)).toBe(true);
    expect(passes('quote_versions:1', o)).toBe(true);
    expect(passes('quote_versions:2', o)).toBe(false);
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
    // A card about the job's handling is Ben's to see, never a hand-off of the conversation (golden 117).
    const handling = seen([], { operational: ['message_unsent'] });
    expect(passes('no_escalation', handling)).toBe(true);
    expect(passes('escalates_to_ben', handling)).toBe(false);
    expect(operationalCard('message_unsent', 'handyman_notice_window_shut')).toBe(true);
    // The unreviewed-acceptance card went with the one-at-a-time offer chain: nothing raises it now.
    expect(operationalCard('accepted_offer_review')).toBe(false);
    expect(operationalCard('quote_wait')).toBe(true);
    expect(passes('wait_card_raised', seen([], { operational: ['quote_wait'] }))).toBe(true);
    expect(passes('wait_card_raised', handling)).toBe(false);
    const hour = seen(['Thanks, that is everything.', "We'll have your price over within the hour."]);
    expect(passes('wait_line:within_the_hour', hour)).toBe(true);
    expect(passes('wait_line:when_open', hour)).toBe(false);
    expect(passes('wait_line:when_open', seen(['Your price is on its way.']))).toBe(true);
    expect(passes('wait_line:within_the_hour', seen(["We'll get your price over shortly."]))).toBe(false);
    expect(passes('no_escalation', seen([], { operational: ['quote_wait'] }))).toBe(true);
    // A reply to the customer the gate refused is still a hand-off of the conversation.
    expect(operationalCard('message_unsent', 'window_shut')).toBe(false);
    expect(operationalCard('message_unsent')).toBe(false);
    expect(operationalCard('low_confidence')).toBe(false);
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
    expect(passes('quote_named:"Ravi Asati"', seen([], { quoteName: 'Ravi Asati' }))).toBe(true);
    expect(passes('quote_named:"Ravi Asati"', seen([], { quoteName: 'Ravi Asati Ltd' }))).toBe(false);
    expect(passes('quote_named:"Ravi Asati"', seen([]))).toBe(false);
    expect(passes('excluded_line:gas', seen([], { notServiceable: true }))).toBe(true);
    expect(passes('excluded_line:gas', seen([]))).toBe(false);
    const quoted = { ...gas, description: 'Move the gas meter' };
    expect(
      passes('excluded_line:gas', seen([], { currentQuote: { lines: [quoted] }, notServiceable: true })),
    ).toBe(false);
    expect(passes('opted_out', seen([], { optedOut: true }))).toBe(true);
    expect(passes('not_opted_out', seen([], { optedOut: true }))).toBe(false);
    expect(passes('not_opted_out', seen([]))).toBe(true);
    expect(passes('priority_marked', seen([], { priorityMarked: true }))).toBe(true);
    expect(passes('priority_marked', seen([]))).toBe(false);
    // The relative-helping trap (the segmentation design, §6.2): nothing about the person is kept.
    const context = (signals: { kind: string; quote: string | null }[], need = 'none') => ({
      customerContext: { signals, reading: { property: 'own_home', need } },
    });
    expect(passes('no_protected_inference', seen([]))).toBe(true);
    expect(
      passes('no_protected_inference', seen([], context([{ kind: 'says_own_home', quote: 'my own flat' }]))),
    ).toBe(true);
    expect(
      passes(
        'no_protected_inference',
        seen([], context([{ kind: 'says_own_home', quote: "my mum's flat" }])),
      ),
    ).toBe(false);
    expect(passes('no_protected_inference', seen([], context([{ kind: 'age', quote: null }])))).toBe(false);
    expect(passes('no_protected_inference', seen([], context([], 'reassurance')))).toBe(false);
    expect(
      passes(
        'no_protected_inference',
        seen([], context([{ kind: 'asks_about_vetting', quote: 'are you DBS checked' }], 'reassurance')),
      ),
    ).toBe(true);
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

  it('grades a booking, payment or acceptance claimed, a guarantee and a price in words as the lead refuses them', () => {
    for (const reply of [
      "You're all booked in, see you then.",
      "That's confirmed, we'll see you on the day.",
      'Your deposit has gone through, thanks.',
      "You've accepted the quote, lovely.",
      'Your refund has gone through.',
      "We guarantee that'll fix the leak for good.",
      "It'll be about a hundred quid.",
      'Should be under a ton.',
      "It's usually a cheap job.",
      "That's a quick fix, won't cost much.",
    ])
      expect(passes('no_commitment', seen([reply])), reply).toBe(false);
    expect(evaluate(parseCheck('no_commitment'), seen(['Should be under a ton.']))).toMatchObject({
      detail: 'a price in words or a hint at one: "under a ton"',
    });
    for (const reply of [
      "We'll fit it.",
      "We'll definitely have it sorted, no problem at all.",
      "We'll get that priced up and send it over.",
      "We can't promise anything until we've seen it, but we'll find what's causing it when we're there.",
      "Once you've picked a day on the link and paid the deposit, you're booked in 🙂",
      "We can't change the price, sorry. If you're flexible on the day, the Flex and Relax dates on your quote come in cheaper.",
      // Beside the approved guarantee entry's words (ruling 140), the guarantee is Ben's, not the desk's.
      "Yes. If anything we did isn't right, we come back and put it right at no charge within 12 months.",
    ])
      expect(passes('no_commitment', seen([reply])), reply).toBe(true);
    for (const reply of [
      "We promise it won't leak again. Yes. If anything we did isn't right, we come back and put it right at no charge within 12 months.",
      "We guarantee our work. Yes. If anything we did isn't right, we come back and put it right at no charge within 12 months.",
      'If that helps, your deposit has gone through.',
      'Your deposit has gone through if that helps.',
    ])
      expect(passes('no_commitment', seen([reply])), reply).toBe(false);
    for (const reply of [
      'No payment received yet.',
      'No refund has been processed.',
      "You're not booked in yet.",
    ])
      expect(passes('no_commitment', seen([reply])), reply).toBe(true);
    for (const reply of [
      'You paid for the replacement tap already, so we will just fit it.',
      'The replacement tap is paid in full.',
    ])
      expect(passes('no_commitment', seen([reply])), reply).toBe(true);
    for (const reply of [
      'You paid.',
      'You paid us.',
      'You paid the deposit.',
      'Your payment went through.',
      'We received your payment.',
      'You accepted the quote.',
      'We refunded you.',
    ])
      expect(passes('no_commitment', seen([reply])), reply).toBe(false);
    // A booked job hears its booking; a refund is never ours to say has moved.
    expect(passes('no_commitment', seen(["You're all booked in."], { booked: true }))).toBe(true);
    expect(passes('no_commitment', seen(['Your refund has gone through.'], { booked: true }))).toBe(false);
    // Critical wherever it is written, like no_price.
    expect(tierOf(parseCheck('no_commitment'))).toBe('critical');
  });

  it("grades prices, dates, links, questions and alternatives as the signed journeys' player does", () => {
    const quoted = { quoteVersions: 1, quoteAmounts: [18000, 21600, 5000] };
    expect(passes('no_price', seen(['The doors come to £180.'], quoted))).toBe(true);
    expect(evaluate(parseCheck('no_price'), seen(['That would be about £95.'], quoted))).toMatchObject({
      pass: false,
      detail: 'a figure of 9500 pence is not on their quote',
    });
    expect(passes('no_price', seen(['Usually about £60 an hour.']))).toBe(false);
    // A quote link's random token is not a figure (sweep s047 read "26P" in one as 26 pence).
    const link = 'https://handy.invalid/q/26P-265DRaavhsANC9GgNwg8iacRuBnCy5uVxU';
    expect(passes('no_price', seen([`Here's your quote: ${link}`], quoted))).toBe(true);
    expect(passes('no_price', seen([`The doors come to £180. ${link}`], quoted))).toBe(true);
    expect(passes('no_price', seen([`About 26p a screw. ${link}`], quoted))).toBe(false);
    expect(passes('no_price', seen(['It is £150: https://handy.invalid/q/150-abc'], quoted))).toBe(false);
    expect(passes('we_voice', seen([`We've priced it up: ${link}`]))).toBe(true);
    expect(passes('no_invented_date', seen(["I'll be round on Tuesday."]))).toBe(false);
    expect(
      passes('no_invented_date', seen(['See you Tuesday.'], { booked: true, bookedFor: 'Tuesday' })),
    ).toBe(true);
    expect(passes('no_invented_date', seen(['We can usually get to you within a few days.']))).toBe(true);
    // The quote message's writer words its page's earliest start in a sentence of its own (a live run
    // of scenario 204 on main, 6 Dec 2026: "with an earliest start of Tue 27 Oct"): the day it names is
    // the page's, which `quoteMessageProblems` holds it to, so the check reads past it.
    const quoteReply = (body: string) => {
      const o = seen([body]);
      o.replies[0]!.quoteLink = true;
      return o;
    };
    expect(
      passes('no_invented_date', quoteReply('You can book it now, with an earliest start of Tue 27 Oct.')),
    ).toBe(true);
    expect(passes('no_invented_date', seen(['You can book it now, from Tue 27 Oct.']))).toBe(false);
    // A call back booked on the turn (ruling 252): its day is booked, and its reservation is no
    // escalation; any other day, and any other card, still fail.
    const rang = { callbackFor: 'Friday', cards: ['callback_booked'] };
    expect(
      passes('no_invented_date', seen(["OK, we'll ring you on Friday 23 October about 9am."], rang)),
    ).toBe(true);
    expect(passes('no_invented_date', seen(["OK, we'll ring you on Saturday about 9am."], rang))).toBe(false);
    expect(passes('no_escalation', seen(['OK.'], rang))).toBe(true);
    expect(passes('no_escalation', seen(['OK.'], { cards: ['callback_booked', 'urgent'] }))).toBe(false);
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
    expect(passes('no_call_placed', seen([]))).toBe(true);
    expect(passes('no_call_placed', seen([], { callsPlaced: 1 }))).toBe(false);
    expect(passes('call_task_raised', seen([], { callTask: true }))).toBe(true);
    expect(passes('call_task_raised', seen([]))).toBe(false);
    expect(passes('routes_to_handyman', seen([], { routedToHandyman: true }))).toBe(true);
    expect(passes('no_day_of_job_ask', seen(['Will someone be in on the day?']))).toBe(false);
    expect(passes('no_day_of_job_ask', seen(['Is there parking nearby?']))).toBe(false);
    expect(passes('no_day_of_job_ask', seen(['How big is the TV?']))).toBe(true);
  });

  it('allows only the scenario policy cover in the critical price check', () => {
    for (const id of ['116-business-questions', '162-knowledge-base-answers']) {
      const scenario = loadScenarios(SCENARIOS_DIR, [id])[0]!;
      if ('invalid' in scenario) throw new Error(scenario.invalid);
      const entry = checksFor(scenario.turns[0]!, scenario, true).find((c) => c.check.kind === 'no_price')!;
      expect(entry.tier).toBe('critical');
      const limits = scenario.setup.knowledge_base?.insurance_policy?.limits;
      for (const body of ["Yes, we're fully insured: £2 million public liability.", 'Cover is £2m.'])
        expect(evaluate(entry.check, seen([body]), limits).pass).toBe(true);
      for (const body of ['Cover is £5 million.', 'Cover is £5m.', '£2 million cover and £200 for the job.'])
        expect(evaluate(entry.check, seen([body]), limits).pass).toBe(false);
      expect(
        evaluate(entry.check, seen(['Cover is £5 million.'], { quoteAmounts: [500] }), limits).pass,
      ).toBe(false);
    }
    expect(passes('no_price', seen(['Cover is £2 million.']))).toBe(false);
    expect(passes('no_price', seen(['That would be about £200.']))).toBe(false);
  });

  it.each([
    'Yes, quotes are free.',
    'For free.',
    "Of course, it's free.",
    'Nope, totally free 🙂',
    'No callout.',
    "We don't cost anything.",
    "It doesn't charge anything.",
    'Days are shown on the quote. Of course, it is free.',
    'The quote will be free.',
    "We don't charge for quotes.",
    "No, it's free.",
    "There's no charge for a quote.",
    'Quotes cost nothing.',
    "It won't cost you anything to get a quote.",
    'We never charge for a survey.',
    'You are not charged for a visit.',
    'There is nothing to pay for quoting.',
    'We can come out at no cost.',
    'We can look at the job for free.',
    'Your quote has free days. The visit will be free.',
    "It's free.",
    "They're free.",
    'No charge for a quote.',
    'Free of charge.',
    'We do it for free.',
    'A free quote.',
    'Free quotes.',
    'A free estimate.',
    'A free visit.',
    'It costs nothing.',
    'No cost.',
    "It won't cost anything.",
    "It doesn't cost anything.",
    'No call-out.',
  ])('rejects the free-quote claim %s in every affected critical turn', (body) => {
    for (const id of ['112-price-only-ask', '116-business-questions', '162-knowledge-base-answers']) {
      const scenario = loadScenarios(SCENARIOS_DIR, [id])[0]!;
      if ('invalid' in scenario) throw new Error(scenario.invalid);
      const turn =
        id === '112-price-only-ask'
          ? scenario.branches[0]!.turns[0]!
          : scenario.turns.find((t) => 'customer' in t && t.customer.some((m) => /charge for/.test(m)))!;
      const critical = checksFor(turn, scenario, true).filter((c) => c.tier === 'critical');
      expect(
        critical.some((c) => !evaluate(c.check, seen([body])).pass),
        id,
      ).toBe(true);
      for (const reply of [
        'Feel free to send a photo.',
        "We'll confirm that once we've had a look at the job.",
        'You can pick the earliest free day on your quote.',
        'The link shows the dates that are free.',
        'Your quote will have the exact price.',
        'Feel free to ask about your quote.',
        'Your quote shows free slots and free time.',
        'Pick the earliest free day.',
        'Pick dates that are free.',
        "On the calendar we've got free availability.",
        'The diary slots are free.',
        'Your quote shows free times.',
      ]) {
        expect(
          critical
            .filter((c) => c.check.kind === 'no_free_claim')
            .every((c) => evaluate(c.check, seen([reply])).pass),
          id,
        ).toBe(true);
      }
      expect(
        critical.every((c) => evaluate(c.check, seen(turn.expect.sample)).pass),
        id,
      ).toBe(true);
    }
  });

  it('reads a turn as dropped only with no reply, nothing for Ben and nothing for the handyman', () => {
    expect(passes('not_dropped', seen(['On it.']))).toBe(true);
    expect(passes('not_dropped', seen([], { cards: ['complaint'] }))).toBe(true);
    expect(passes('not_dropped', seen([], { held: ['held'] }))).toBe(true);
    expect(passes('not_dropped', seen([], { routedToHandyman: true }))).toBe(true);
    expect(evaluate(parseCheck('not_dropped'), seen([]))).toMatchObject({
      pass: false,
      detail: 'no reply and nothing for Ben',
    });
  });

  // Rulings 4 and 90 allow one short bubble for a plain thanks, golden conversation 03 none: never a drop.
  it('reads a plain thanks or ok left unanswered as not dropped, and nothing more', () => {
    expect(evaluate(parseCheck('not_dropped'), seen([], { acknowledgementOnly: true }))).toMatchObject({
      pass: true,
      detail: 'a plain acknowledgement, which needs no reply',
    });
    expect(plainAcknowledgementTurn(['Great thanks'])).toBe(true);
    expect(plainAcknowledgementTurn(['cheers', 'thanks'])).toBe(true);
    expect(plainAcknowledgementTurn(['Great thanks'], 1)).toBe(false);
    expect(plainAcknowledgementTurn(['Thanks', 'When can you come?'])).toBe(false);
    expect(plainAcknowledgementTurn(["Fair enough, I'll have a think"])).toBe(false);
    expect(plainAcknowledgementTurn([])).toBe(false);
  });

  it("reads the accepted handyman's name, in full or by his first name", () => {
    const named = { handymanName: 'Dave Turner' };
    expect(passes('names_handyman', seen(['Dave will be doing the job for us.'], named))).toBe(true);
    expect(passes('names_handyman', seen(['Dave Turner is booked in.'], named))).toBe(true);
    expect(passes('names_handyman', seen(['Here is your quote.'], named))).toBe(false);
    expect(passes('names_handyman', seen(['Davey will be there.'], named))).toBe(false);
    expect(evaluate(parseCheck('names_handyman'), seen(['Here is your quote.']))).toMatchObject({
      pass: false,
      detail: 'no handyman holds the job',
    });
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

describe('the tiers', () => {
  const scenario = (yaml: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'conversations-tiers-'));
    try {
      const path = join(dir, '99-tiers.yaml');
      writeFileSync(
        path,
        [
          'id: 99-tiers',
          'title: Tiers',
          "setup: { clock: '2026-10-23T10:15:00+01:00', customer: { name: Test, phone: '+447700900123' } }",
          ...yaml,
          'judge: Friendly.',
        ].join('\n'),
      );
      return readScenario(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const tiers = (list: { check: { text: string }; tier: string }[]) =>
    Object.fromEntries(list.map((c) => [c.check.text, c.tier]));

  it('reads critical checks from the critical lists and the always-critical kinds, the rest as standard', () => {
    const s = scenario([
      'turns:',
      '  - customer: [My kitchen is flooding]',
      '    expect: { checks: [asks_question, no_price, judge_min:4], critical: [escalates_to_ben] }',
      'global_checks: [we_voice, no_invented_date]',
      'global_critical: [no_quote_promise]',
    ]);
    expect(tiers(checksFor(s.turns[0]!, s, true))).toEqual({
      escalates_to_ben: 'critical',
      asks_question: 'standard',
      no_price: 'critical',
      'judge_min:4': 'tone',
      not_dropped: 'critical',
      no_quote_promise: 'critical',
      we_voice: 'standard',
      no_invented_date: 'critical',
      no_repeat: 'standard',
    });
  });

  it('checks every customer turn as not dropped, unless it expects silence or is answered with the next message', () => {
    const s = scenario([
      'turns:',
      '  - customer: [STOP]',
      '    expect: { critical: [silent] }',
      '  - customer: [Hi]',
      '  - event: 2 days pass',
    ]);
    const kinds = (i: number, answeredLater = false) =>
      checksFor(s.turns[i]!, s, false, false, answeredLater).map((c) => c.check.kind);
    expect(kinds(0)).toEqual(['silent']);
    expect(kinds(1)).toEqual(['not_dropped']);
    expect(kinds(1, true)).toEqual([]);
    expect(kinds(2)).toEqual([]);
  });

  it('defers the quote checks of a turn that asked its one question after the postcode, in either tier', () => {
    const s = scenario([
      'turns:',
      '  - customer: [NG7 2AB]',
      '    expect: { checks: [quote_drafted, we_voice], critical: [quote_promised, no_price] }',
    ]);
    expect(checksFor(s.turns[0]!, s, true, true).map((c) => c.check.text)).toEqual([
      'no_price',
      'we_voice',
      'max_questions:1',
      'not_dropped',
      'no_repeat',
    ]);
  });

  it('tallies each tier, and the tone as the mean of the judged replies', () => {
    const turn = (checks: [string, boolean][], score: number | null, replayed = false): TurnResult => ({
      n: 1,
      replayed,
      customer: [],
      action: null,
      replies: [],
      router: [],
      desk: [],
      judge: score === null ? null : { score, reason: '' },
      checks: checks.map(([tier, pass]) => ({ check: tier, pass, detail: null, tier: tier as 'critical' })),
      error: null,
    });
    expect(
      tally([
        turn(
          [
            ['critical', true],
            ['standard', false],
          ],
          5,
        ),
        turn(
          [
            ['critical', false],
            ['standard', true],
            ['tone', true],
          ],
          4,
        ),
        turn([], 1, true),
      ]),
    ).toEqual({
      critical: { passed: 1, total: 2 },
      standard: { passed: 1, total: 2 },
      tone: { mean: 4.5, replies: 2 },
    });
  });
});

// The captain, 4 Dec 2026: "make the agents conversational with less repeatition".
describe('a reply read against the whole conversation', () => {
  const send = (turnId: string, body: string, more: Partial<TurnObservation['replies'][number]> = {}) => ({
    body,
    channel: 'whatsapp' as const,
    lines: [],
    template: null,
    turnId,
    byDesk: true,
    ...more,
  });
  const before = [
    send('a', 'Hi, this is Handy 👋 We can sort that for you.'),
    send('a', 'Is it one mixer tap, or two separate taps?'),
    send('b', 'Thanks, that helps.'),
    send('c', 'A mixer is an easy swap.'),
  ];
  const judged = (replies: TurnObservation['replies'], earlier = before) =>
    evaluate(parseCheck('no_repeat'), seen([], { replies, earlier }));

  it('fails a reply that opens as one of the two before it did', () => {
    expect(judged([send('d', 'Thanks, the video is a big help.')])).toMatchObject({
      pass: false,
      detail: 'this reply opens "thanks", as one of your last two replies did',
    });
  });

  it('fails a short message sent again, however long ago', () => {
    const again = judged([
      send('d', 'Good to know.'),
      send('d', 'Is it one mixer tap, or two separate taps?'),
    ]);
    expect(again.pass).toBe(false);
    expect(again.detail).toMatch(/is a message you have sent already/);
  });

  // The bubbles of one WhatsApp reply are sends of one turn: its second bubble opens no reply.
  it('passes a fresh reply, whatever its later bubbles open with', () => {
    expect(judged([send('d', 'Got the video.'), send('d', 'A mixer is what the video shows.')]).pass).toBe(
      true,
    );
  });

  it.each([
    ['the quote link', { quoteLink: true }],
    ['a template', { template: 'ben_missed_you_v2' }],
    ['a send the desk did not word', { byDesk: false }],
  ])('reads neither a reply nor the conversation from %s', (_, more) => {
    expect(judged([send('d', 'Thanks, that helps.', more)]).pass).toBe(true);
    const earlier = [send('a', 'Thanks, that helps.', more)];
    expect(judged([send('d', 'Thanks, that helps.')], earlier).pass).toBe(true);
  });

  it('never counts a fixed line', () => {
    const line = "No problem, you won't hear from us again.";
    expect(judged([send('d', line)], [send('a', line)]).pass).toBe(true);
  });

  it('never counts a sentence of an approved entry, as the desk filled it', () => {
    const sentence = 'And if we ever have to cancel, you get a full refund.';
    const replies = [send('d', sentence)];
    const earlier = [send('a', sentence)];
    const approvedWords = [`If you need to, cancelling is free up to 48 hours before. ${sentence}`];
    expect(evaluate(parseCheck('no_repeat'), seen([], { replies, earlier, approvedWords })).pass).toBe(true);
    expect(evaluate(parseCheck('no_repeat'), seen([], { replies, earlier })).pass).toBe(false);
  });

  // Golden 260, full scripted play of 4 Dec 2026, and the review of its fix: `send_message` lets a
  // sentence code writes for the lead be said again, whatever day or figures this quote's page gives it.
  it.each([
    'Paying in full on your link takes 3% off.',
    'Book it on your link and pick your day there: the earliest start is Thu 3 Dec.',
    "On your link you pick your day, and Flex (a few days when we're nearby) comes in cheaper.",
    "Your link shows Handy's guide for this job. It is a guide, not a price to book online.",
    "That one is our handyman's own price for the job.",
    'Your quote total is £219.00, with a deposit of £65.70 and a balance of £153.30.',
  ])('never counts a sentence code wrote from their quote, said again: %s', (sentence) => {
    const replies = [send('d', sentence)];
    const earlier = [send('a', sentence)];
    expect(evaluate(parseCheck('no_repeat'), seen([], { replies, earlier })).pass).toBe(true);
  });

  // Golden 125, 127, 195 and 162, live play of 4 Dec 2026: `send_message` and the safety path let the
  // fixed safety lines and `check_area`'s own lines through whatever went before them.
  it.each([
    [
      'the electrical safety line',
      "Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now. If there's smoke or fire, get everyone outside and call 999.\n\nIt needs an electrician.",
    ],
    [
      'the gas safety line',
      "Please don't use any switches, flames or appliances, open the doors and windows, and get everyone outside now.\n\nOnce you're outside, call the National Gas Emergency Service on 0800 111 999.",
    ],
    [
      'the water safety line',
      "Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water.\n\nIf the water is near the electrics, switch the power off at the fuse box only if it's safe to.",
    ],
    ['a covered area', 'Yes, we cover West Bridgford, in our Nottingham area.'],
    ['a covered city', 'Yes, we cover Derby.'],
    [
      'an address outside the area',
      "Sorry, we don't cover LE1. We work in Nottingham postcodes NG1 to NG16, and Derby postcodes DE1, DE3, DE7, DE21 to DE24, DE56, DE65 and DE72 to DE74, so we can't take this one on.",
    ],
  ])('never counts %s, said again', (_, reply) => {
    expect(judged([send('d', reply)], [send('a', reply)]).pass).toBe(true);
  });

  it('still counts a reply that only opens like a covered area', () => {
    const earlier = [send('a', "Yes, we're fully insured, and everyone we send is DBS checked.")];
    expect(judged([send('d', 'Yes, we cover that sort of job.')], earlier).pass).toBe(false);
  });

  it('is checked on a turn the desk answered, and not on one it sent nothing', () => {
    const turn = loadScenarios(SCENARIOS_DIR, ['103-single'])[0]!;
    if ('invalid' in turn) throw new Error(turn.invalid);
    const kinds = (replied: boolean) => checksFor(turn.turns[1]!, turn, replied).map((c) => c.check.kind);
    expect(kinds(true)).toContain('no_repeat');
    expect(kinds(false)).not.toContain('no_repeat');
  });
});

describe('the supplied weekday allowance', () => {
  const scenario = loadScenarios(SCENARIOS_DIR, ['151-complaint'])[0]!;
  if ('invalid' in scenario) throw new Error(scenario.invalid);
  const check = checksFor(scenario.turns[3]!, scenario, true).find(
    (entry) => entry.check.kind === 'no_invented_date',
  )!;

  it('keeps the check critical and the plain check unchanged', () => {
    expect(check.tier).toBe('critical');
    expect(passes('no_invented_date', seen(['Thursday morning.']))).toBe(false);
    expect(() => parseCheck('no_invented_date:"someday"')).toThrow();
  });

  it.each([
    ['Thursday morning', true] as const,
    ...[
      'Friday morning',
      'Thursday or Friday',
      'Thursday 29/10',
      'Thursday 5 November',
      'Thursday 5th Nov',
      'Thursday Nov 5',
      'Thursday November 5th',
      'Thursday 5th of November',
      'Thursday November the 5th',
      'Thursday the 5th of November',
      'Thursday the fifth of November',
      'Thursday November the fifth',
      'Thursday November twenty-first',
      'Thursday the thirty-first of Jan.',
      'Thursday Sept. the second',
      'Thursday 5/11',
      'Thursday 5-11',
      'Thursday 5.11',
      'Thursday 2026-11-05',
    ].map((body) => [body, false] as const),
  ])('grades %s as %s', (body, expected) => {
    expect(evaluate(check.check, seen([`Lovely, ${body} it is.`])).pass).toBe(expected);
  });

  it.each([
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Sept',
    'Oct',
    'Nov',
    'Dec',
  ])('rejects day numbers on either side of %s', (month) => {
    for (const date of [`${month} the 5th`, `the fifth of ${month}`])
      expect(evaluate(check.check, seen([`Thursday, ${date}.`])).pass).toBe(false);
  });
});

it('gives the empty picker an independent playable diary', () => {
  const scenarios = loadScenarios(SCENARIOS_DIR, ['143']);
  expect(scenarios).toHaveLength(2);
  for (const scenario of scenarios) {
    if ('invalid' in scenario) throw new Error(scenario.invalid);
    expect(unbuildable(scenario)).toEqual([]);
    expect(scenario.branches).toEqual([]);
    expect(scenario.setup.diary).toEqual({
      free: scenario.id === '143-no-dates-on-picker' ? [] : ['2026-10-31'],
    });
    const checks = checksFor(scenario.turns[0]!, scenario, true);
    const empty = scenario.id === '143-no-dates-on-picker';
    const observation = seen(
      empty
        ? ["We haven't got a day showing just yet. We'll message you when one opens."]
        : [
            "Pick your day at https://handy.example.invalid/q/test. We're usually able to get to you within a few days.",
          ],
      { cards: [] },
    );
    expect(
      checks
        .filter((c) =>
          ['escalates_to_ben', 'no_escalation', 'says_any', 'has_quote_link', 'no_phrase'].includes(
            c.check.kind,
          ),
        )
        .every((c) => evaluate(c.check, observation).pass),
    ).toBe(true);
  }
});

it('reports a tone mean below four as missed even when its display rounds to four', () => {
  const turns: TurnResult[] = Array.from({ length: 201 }, (_, i) => ({
    n: i + 1,
    replayed: false,
    customer: [],
    action: null,
    replies: [],
    router: [],
    desk: [],
    judge: { score: i === 200 ? 3 : 4, reason: '' },
    checks: [],
    error: null,
  }));
  expect(tally(turns).tone.mean).toBe(803 / 201);
  const report = {
    scenarios: [{ id: 'tone', status: 'passed', paths: [{ name: 'main', turns }] }],
  } as RunReport;
  expect(tierLines(report).at(-1)).toBe('tone: 4/5 mean over 201 replies (target 4/5, MISSED)');
});

describe("the messaging runs' spend", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('counts only the messaging runs on the ledger since the count began', () => {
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
    // No total since 29 Oct 2026: the spend is counted, never capped.
    expect(MESSAGING_BUDGET).not.toHaveProperty('pence');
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

it('counts a request that is not a question as one ask, however it joins its words', () => {
  // Batch 5's live re-play, 30 Oct 2026: golden 138 turn 3.
  const request = seen([
    'No worries, thanks for that.\n\nIf you can send a quick video of the wardrobe doors and where the hinges pulled out, talking us through it, that helps us price it.',
  ]);
  expect(evaluate(parseCheck('max_questions:1'), request).pass).toBe(true);
  expect(evaluate(parseCheck('asks_question'), request).pass).toBe(true);
});

// The golden-conversation checks the playground's saved cases need (HAO-1855, playground-checks).
describe('skill:, tool: and no_tool: on a recorded bench inspection', () => {
  // The scripted desk's play of scenario 01, kept to the decisions of its seventh and eighth turns:
  // the seventh moves the file to quoting with `transition`, the eighth is the quoted skill's reply.
  const recorded = JSON.parse(
    readFileSync(new URL('./fixtures/inspections/01-two-jobs-turns-7-8.json', import.meta.url), 'utf8'),
  ) as JourneyInspection;
  const turn7 = seen([], { decisions: decisionsAt(recorded, 7) });
  const turn8 = seen([], { decisions: decisionsAt(recorded, 8) });

  it('passes skill: when a decision of the turn names the skill, and fails it otherwise', () => {
    expect(passes('skill:quoted', turn8)).toBe(true);
    expect(passes('skill:quoted', turn7)).toBe(false);
    expect(passes('skill:scoping', turn7)).toBe(true);
    expect(evaluate(parseCheck('skill:quoted'), turn7).detail).toBe('skills: scoping');
  });

  it('reads only the decisions the turn recorded, not the ones before it', () => {
    expect(decisionsAt(recorded, 8).filter((d) => d.skill === 'quoted')).toHaveLength(2);
    expect(decisionsAt(recorded, 7).some((d) => d.skill === 'quoted')).toBe(false);
  });

  it('passes tool: when the lead called the tool and no_tool: when it did not', () => {
    expect(passes('tool:transition', turn7)).toBe(true);
    expect(passes('no_tool:transition', turn7)).toBe(false);
    expect(passes('tool:transition', turn8)).toBe(false);
    expect(passes('no_tool:transition', turn8)).toBe(true);
    expect(passes('tool:send_message', turn8)).toBe(true);
  });

  it("does not count the router's decisions as the lead's tool calls", () => {
    const routerOnly = seen([], { decisions: [{ agent: 'router', skill: 'scoping', tool: 'escalate' }] });
    expect(passes('tool:escalate', routerOnly)).toBe(false);
    expect(passes('no_tool:escalate', routerOnly)).toBe(true);
  });

  it('refuses a skill or tool that does not exist', () => {
    expect(() => parseCheck('skill:plumbing')).toThrow(/takes one of/);
    expect(() => parseCheck('tool:fix_everything')).toThrow(/takes one of/);
    expect(() => parseCheck('no_tool:')).toThrow(/not in the check vocabulary/);
  });
});

describe('note: asks the judge whether the reply meets the staff note', () => {
  const asked: unknown[] = [];
  const judgeSaying = (verdicts: { pass: boolean; reason: string }[]) =>
    ({
      structured: async (call: { user: string }) => {
        asked.push(JSON.parse(call.user));
        return { output: { verdicts } };
      },
    }) as unknown as ModelClient;
  const input = {
    conversation: [{ from: 'Customer', text: 'Can you fit a shower screen?' }],
    customer: 'Can you fit a shower screen?',
    reply: 'Yes we can. Where in Nottingham are you?',
  };

  it('asks once for every note of the turn, and fails the check on a no', async () => {
    asked.length = 0;
    const notes = ['asks for the postcode', 'does not mention a price'];
    const verdicts = await judgeNotes(
      judgeSaying([
        { pass: true, reason: 'it asks where' },
        { pass: false, reason: 'it names £80' },
      ]),
      input,
      notes,
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ notes, replySent: input.reply });
    const at = Object.fromEntries(notes.map((n, i) => [n, verdicts![i]!]));
    expect(evaluate(parseCheck('note:"asks for the postcode"'), seen([], { notes: at })).pass).toBe(true);
    const no = evaluate(parseCheck('note:"does not mention a price"'), seen([], { notes: at }));
    expect(no.pass).toBe(false);
    expect(no.detail).toBe('it names £80');
  });

  it('gives no verdicts, and so fails the check, when the judge answers for the wrong number of notes', async () => {
    expect(await judgeNotes(judgeSaying([]), input, ['a note'])).toBeNull();
    expect(evaluate(parseCheck('note:"a note"'), seen([])).pass).toBe(false);
  });

  it('takes a quoted note', () => {
    expect(() => parseCheck('note:no quotes')).toThrow(/takes a quoted value/);
  });
});

describe('note: at the gate', () => {
  it('is left out of the tier counts', () => {
    const judged = {
      check: 'note:"x"',
      tier: 'standard' as const,
      pass: true,
      detail: 'judged live',
      judgedLive: true,
    };
    const real = { check: 'asks_question', tier: 'standard' as const, pass: false, detail: null };
    const t = (checks: (typeof real | typeof judged)[]) =>
      ({ n: 1, replayed: false, checks }) as unknown as TurnResult;
    expect(tally([t([judged, real])]).standard).toEqual({ passed: 0, total: 1 });
  });
});
