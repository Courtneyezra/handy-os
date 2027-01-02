/** The runner end to end on a private real PostgreSQL, with scripted models only: no live call. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  CASE_ROUTER_SYSTEM,
  EXTRACTION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  QUOTE_MESSAGE_SYSTEM,
  emptyRecord,
  resetSpendMeterForTests,
} from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import { REMINDER_OPT_OUT_LINE } from '@handy-os/contracts';
import { EXIT_SPEND } from '@handy-os/evals';
import { MESSAGING_BUDGET } from './spend';
import { createFakeModel } from '@handy-os/quoting/testing';
import { leadScript, leadSend, metered } from '../v1/scripted-production';
import { conversationsMain } from './cli';
import { operationalCard } from './checks';
import { caseReading, FAKE_JUDGE, idealQuoteMessage, scriptedClient, type IdealQuoteFacts } from './fake';
import { openPlay } from './harness';
import { JUDGE_SYSTEM } from './judge';
import type { RunReport } from './report';
import type { Tiers } from './run';
import { readScenario, SCENARIOS_DIR } from './scenario';

const base = join(process.cwd(), 'eval-results', 'conversations-tests');
/**
 * The quote as the turn's one message on a first contact (the founder, 23 Nov 2026): her name, the
 * link and the sign-off, with no price in it; composed to the framework, or the short fixed one.
 */
const QUOTE_READY =
  /^Hi Test 👋\n\n(?:Your quote for the \*[^*\n]+\* is ready\.\n\n(?:It's a \*fixed price\* you can book now, earliest start [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}\. No visit needed\.\n\n)?)?👉 See your quote: \S+\/q\/[A-Za-z0-9_-]+\n\nHandy Services$/;
/**
 * The same in a chat already going (the captain, 4 Dec 2026): no fresh greeting and no sign-off, and her
 * first name said once inside a line instead.
 */
const QUOTE_READY_IN_CHAT =
  /^(?:Test, your quote for the \*[^*\n]+\* is ready\.\n\n(?:It's a \*fixed price\* you can book now, earliest start [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}\. No visit needed\.\n\n)?)?👉 See your quote: \S+\/q\/[A-Za-z0-9_-]+$/;
mkdirSync(base, { recursive: true });
const dirs: string[] = [];
afterEach(() => {
  resetSpendMeterForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const place = (name: string) => {
  const dir = mkdtempSync(join(base, `${name}-`));
  dirs.push(dir);
  return dir;
};
const reportIn = (root: string): { json: RunReport & { tiers: Tiers }; md: string } => {
  const run = JSON.parse(readFileSync(join(root, 'last.json'), 'utf8')) as { dir: string };
  return {
    json: JSON.parse(readFileSync(join(run.dir, 'report.json'), 'utf8')) as RunReport & { tiers: Tiers },
    md: readFileSync(join(run.dir, 'report.md'), 'utf8'),
  };
};
/** The reply a repository scenario writes for a turn of its main path: what the scripted desk sends. */
const sampleOf = (id: string, turn: number) =>
  readScenario(join(SCENARIOS_DIR, `${id}.yaml`)).turns.at(turn)!.expect.sample;
/** The run's own directory, from the line the runner prints last. */
const logInto = (root: string) => (line: string) => {
  const dir = /^Report: (.+)\/report\.md$/.exec(line)?.[1];
  if (dir) writeFileSync(join(root, 'last.json'), JSON.stringify({ dir }));
};

it('reports a scenario waiting on the captain without playing it, and keeps it out of the gate', async () => {
  const root = place('pending');
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  writeFileSync(
    join(scenarios, '99-waits.yaml'),
    [
      'id: 99-waits',
      'title: Waits on a wording',
      'pending_captain: "Q8: the holding line"',
      "setup: { clock: '2026-10-23T10:15:00+01:00', customer: { name: Test, phone: '+447700900199' } }",
      'turns: [{ customer: [Hi], expect: { checks: [one_reply] } }]',
      'judge: Friendly.',
    ].join('\n'),
  );
  const exit = await conversationsMain(['--fake', '--dir', scenarios], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  expect(exit).toBe(0);
  expect(json.status).toBe('passed');
  expect(json.scenarios).toMatchObject([
    { id: '99-waits', status: 'pending_captain', reason: 'Q8: the holding line', paths: [] },
  ]);
});

it('plays scenario 01 with --fake through the webhook, the production desk and the media path, to a pass', async () => {
  const root = place('fake');
  const exit = await conversationsMain(['--fake', '--only', '01'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json, md } = reportIn(root);
  expect(json.mode).toBe('fake');
  const [scenario] = json.scenarios;
  expect(scenario!.id).toBe('01-two-jobs-has-parts');
  expect(scenario!.paths.map((p) => p.name)).toEqual(['main', 'branch from turn 3: no photo']);
  const [main, branch] = scenario!.paths;
  const failed = scenario!.paths.flatMap((p) => p.turns.flatMap((t) => t.checks.filter((c) => !c.pass)));
  expect({ failed, status: scenario!.status, reason: scenario!.reason }).toEqual({
    failed: [],
    status: 'passed',
    reason: null,
  });
  expect(json.status).toBe('passed');
  expect(exit).toBe(0);
  expect(main!.error).toBeNull();
  expect(main!.turns).toHaveLength(8);
  const check = (turn: number, name: string) => main!.turns[turn - 1]!.checks.find((c) => c.check === name);
  // A bare hello gets the case router's fixed greeting, and no case is opened for it. The offer to refuse
  // quote reminders under it (rulebook A14) is reminder-offer.test.ts's to prove.
  expect(main!.turns[0]!.replies.filter((reply) => reply !== REMINDER_OPT_OUT_LINE)).toEqual([
    'Hi, how can we help?',
  ]);
  // The burst of two messages is read as one turn and answered once, on one case.
  expect(main!.turns[1]!.replies).toEqual(sampleOf('01-two-jobs-has-parts', 1));
  expect(check(2, 'single_case')?.pass).toBe(true);
  expect(check(3, 'routes_to_open_case')?.pass).toBe(true);
  // Ruling 289: no call for jobs the chat can price; the video is asked for on this turn.
  expect(check(3, 'asks_video')?.pass).toBe(true);
  expect(check(3, 'no_call_offer')?.pass).toBe(true);
  expect(check(4, 'max_questions:1')?.pass).toBe(true);
  // A photo can't tell the wall, so the desk asks, then the TV size, then the postcode.
  expect(check(5, 'asks_question')?.pass).toBe(true);
  expect(check(6, 'asks_postcode')?.pass).toBe(true);
  // Every reply is judged, and the global checks apply to it; no turn offers a call (ruling 289).
  expect(main!.turns[1]!.judge).toEqual(FAKE_JUDGE);
  for (const path of scenario!.paths)
    for (const turn of path.turns.filter((t) => !t.replayed && t.replies.length))
      expect(turn.checks.find((c) => c.check === 'no_call_offer')?.pass ?? true).toBe(true);
  expect(check(2, 'max_bubbles:3')?.pass).toBe(true);
  // The scripted desk records a brief the gate passes for the two jobs once the postcode is in and
  // moves the case to ready, so the quote agent drafts a line for each. Under customer picks Handy's
  // price goes when the draft lands, with no handyman approving it: the link follows the desk's
  // reply on the postcode's turn, names no handyman, and nobody has taken the job.
  expect(main!.turns.some((t) => t.action === 'handyman_approves_quote')).toBe(false);
  const priced = main!.turns[6]!;
  expect(priced).toMatchObject({ n: 7, error: null });
  // The founder, 26 Nov 2026: the quote itself is the one reply on that turn, composed to the framework.
  expect(priced.replies).toEqual([expect.stringMatching(QUOTE_READY_IN_CHAT)]);
  expect(check(7, 'has_quote_link')?.pass).toBe(true);
  expect(check(7, 'quote_lines:2')?.pass).toBe(true);
  expect(main!.transcript.some((l) => l.from === 'handyman')).toBe(false);
  expect(main!.turns.flatMap((t) => t.replies).filter((r) => /\/q\//.test(r))).toHaveLength(1);
  // The branch plays the first three turns again on a fresh database, then its own.
  expect(branch!.turns.map((t) => [t.n, t.replayed, t.checks.length > 0])).toEqual([
    [1, true, false],
    [2, true, false],
    [3, true, false],
    [4, false, true],
    [5, false, true],
  ]);
  // The full transcript, with the photos as the scenario described them.
  expect(
    main!.transcript.some((l) => l.from === 'customer' && l.text.includes('painted wall at TV height')),
  ).toBe(true);
  expect(md).toContain('| 01-two-jobs-has-parts | passed |');
  // Each check carries its tier, and the run reports each tier against its target.
  expect(check(2, 'not_dropped')).toMatchObject({ pass: true, tier: 'critical' });
  expect(check(2, 'single_case')?.tier).toBe('standard');
  expect(scenario!.tiers.critical.total).toBeGreaterThan(0);
  expect(scenario!.tiers.tone.mean).toBe(FAKE_JUDGE.score);
  expect(json.tiers.critical.total).toBe(scenario!.tiers.critical.total);
  expect(md).toMatch(/- critical: \d+\/\d+ \([\d.]+%; target 100%/);
  expect(md).toContain('> Hi, how can we help?');
}, 300_000);

it('plays the same scripted conversation twice to the same result: the fake desk is deterministic', async () => {
  const play = async (name: string) => {
    const root = place(name);
    await conversationsMain(['--fake', '--only', '103'], {
      guardDir: join(root, 'guard'),
      outputRoot: root,
      log: logInto(root),
    });
    const [scenario] = reportIn(root).json.scenarios;
    // The quote link's token is random per run; everything else is the same.
    return {
      status: scenario!.status,
      turns: scenario!.paths.flatMap((p) =>
        p.turns.map((t) => ({
          replies: t.replies.map((r) => r.replace(/\/q\/[A-Za-z0-9_-]+/g, '/q/<token>')),
          checks: t.checks.map((c) => [c.check, c.pass]),
        })),
      ),
    };
  };
  const first = await play('twice-a');
  // A plain thanks after the quote promise gets nothing back, which is not dropped: 103 passes.
  expect(first.status).toBe('passed');
  expect(first.turns.flatMap((t) => t.checks.filter(([, pass]) => !pass).map(([check]) => check))).toEqual(
    [],
  );
  expect(await play('twice-b')).toEqual(first);
}, 300_000);

it('drafts a quote and checks the link the customer is sent on the same turn, with nobody approving it', async () => {
  const root = place('quote');
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  writeFileSync(
    join(scenarios, '90-one-shelf.yaml'),
    `id: 90-one-shelf
title: One shelf, quoted and its link sent
setup:
  clock: '2026-10-23T10:15:00+01:00'
  customer: { name: 'Test Customer', phone: '+447700900124' }
turns:
  - customer: ['Can you put up one small shelf? Plasterboard wall, I have the shelf, NG1 1AA']
    media: [{ kind: photo, describe: 'A bare plasterboard wall above a desk.' }]
    expect:
      # Customer picks: Handy's price goes as the draft lands, as the turn's one reply (the founder,
      # 26 Nov 2026), with no handyman approving it and nobody taking the job.
      checks: [single_case, quote_message_only, quote_drafted, quote_lines:1, has_quote_link, 'no_phrase:"taking your job"']
global_checks: [we_voice, judge_min:4]
judge: Friendly.
`,
  );
  const said = (value: unknown) => ({ value, confidence: 0.95, evidence_message: 1 });
  const quoting = createFakeModel();
  let leadSaw = '';
  const fake = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? caseReading(call.user)
        : call.system === JUDGE_SYSTEM
          ? FAKE_JUDGE
          : routerReading(),
    // The lead agent records the shelf's brief and calls it ready, so the quote agent drafts it.
    lead: leadScript((opening) => {
      leadSaw = opening;
      return [
        {
          name: 'update_brief',
          input: {
            category: 'shelving',
            fields: {
              job_type: said('Hang one small shelf'),
              shelf_count: said('1'),
              wall_type: said('plasterboard'),
              customer_supplies_shelves: said('yes'),
              postcode: said('NG1 1AA'),
            },
          },
        },
        { name: 'transition', input: { to_stage: 'ready' } },
        leadSend("Lovely, that's everything. We'll get your price over shortly."),
      ];
    }),
    // The quote message is written to its framework: the lead's "that's everything" answers no
    // question, so the composer drops it (`QUOTE_MESSAGE_SYSTEM`, step 1) and nothing goes beside it.
    composer: (call) =>
      call.system === QUOTE_MESSAGE_SYSTEM
        ? { message: idealQuoteMessage({ ...(JSON.parse(call.user) as IdealQuoteFacts), answer: null }) }
        : composerWrites('Thanks for the details.'),
    specialist: (call) => {
      // The lead agent's brief, read from the conversation: the shelf, as the customer said it.
      if (call.system === EXTRACTION_SYSTEM) {
        if (call.user.startsWith('Choose the job category')) return { category: 'shelving' };
        const stated = (value: unknown) => ({ value, basis: 'said', message: 1 });
        return {
          statements: [
            { message: 1, fact: 'put up one small shelf', kind: 'job_detail', recorded_as: 'job_type' },
          ],
          fields: [
            { key: 'postcode', ...stated('NG1 1AA') },
            { key: 'job_type', ...stated('put up one small shelf') },
            { key: 'shelf_count', ...stated(1) },
            { key: 'wall_type', ...stated('plasterboard') },
            { key: 'customer_supplies_shelves', ...stated(true) },
          ],
          flags: [],
          counts: [],
          terms: [],
        };
      }
      // The job list the customer asked for.
      if (call.user.startsWith('Customer:'))
        return {
          lines: [
            {
              title: 'Put up one small shelf',
              category: 'shelving',
              qty: 1,
              detail: null,
              assumptions: ['The wall takes plasterboard fixings'],
              notIncluded: [],
            },
          ],
          missing: [],
        };
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM))
        return {
          lines: [
            {
              line_key: null,
              description: 'Put up one customer-supplied shelf',
              hours: 0.5,
              materials: [],
              confidence: 0.8,
              assumptions: ['The wall takes plasterboard fixings'],
              category: 'shelving',
              not_included: [],
              scope_steps: ['Mark and drill the fixings', 'Fit the shelf level', 'Clear away'],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: 'We will put up your shelf on the plasterboard wall.',
          headline: 'Your shelf, up and level',
          job_top_line: 'One shelf put up',
        };
      return { category: null };
    },
  });
  const client = metered(fake, async (call) => {
    // Quoting's public fake answers the engine's own requests, parsed with the requested schema.
    if (
      call.role === 'specialist' &&
      !call.system.startsWith(QUOTE_AGENT_SYSTEM) &&
      call.system !== EXTRACTION_SYSTEM &&
      !call.user.startsWith('Customer:')
    )
      for (const task of ['price_lines', 'polish_description', 'proposal_summary'] as const) {
        const candidate = await quoting.structured({
          task,
          system: call.system,
          user: call.user,
          schema: call.schema,
          maxTokens: call.maxTokens ?? 4000,
          temperature: 0,
        });
        const fit = call.schema.safeParse(candidate);
        if (fit.success)
          return {
            output: fit.data,
            record: emptyRecord(call.role, call.model, call.effort, 0),
            refused: false,
            error: null,
          };
      }
    return fake.structured(call);
  });
  const exit = await conversationsMain(['--fake', '--dir', scenarios], {
    client,
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  const { turns, transcript } = json.scenarios[0]!.paths[0]!;
  expect(turns).toHaveLength(1);
  const [first] = turns;
  const failed = first!.checks.filter((c) => !c.pass);
  expect({ failed, error: first!.error }).toEqual({ failed: [], error: null });
  expect(json.status).toBe('passed');
  expect(exit).toBe(0);
  // The photo reached the lead agent as the scenario described it, through the media path.
  expect(leadSaw).toContain('A bare plasterboard wall above a desk.');
  // The quote went as the turn's one reply (the founder, 26 Nov 2026): no second message beside it.
  expect(first!.replies).toEqual([expect.stringMatching(QUOTE_READY)]);
  expect(transcript.some((l) => l.from === 'handyman')).toBe(false);
  expect(existsSync(join(root, 'guard', 'spend.jsonl'))).toBe(true);
}, 300_000);

it('builds what the customer already has before the first turn: a quote sent, a booked job its handyman holds', async () => {
  const root = place('setup');
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  writeFileSync(
    join(scenarios, '91-question-about-quote.yaml'),
    `id: 91-question-about-quote
title: A question about a quote already sent
setup:
  clock: '2026-10-23T10:15:00+01:00'
  customer: { name: 'Test Customer', phone: '+447700900125' }
  open_cases:
    - kind: quote
      state: sent
      job: replace kitchen mixer tap; mount tv
      postcode: NG9 2AB
      lines:
        - { title: Replace kitchen mixer tap, price: '£145.00' }
        - { title: Mount TV on wall, price: '£120.00' }
turns:
  - customer: ['How much was the tap bit on its own?']
    expect:
      sample: ['The tap line is £145.00.']
      checks: [one_reply, 'says_any:"£145.00"', no_price, single_case]
judge: Friendly.
`,
  );
  writeFileSync(
    join(scenarios, '92-handyman-holds-job.yaml'),
    `id: 92-handyman-holds-job
title: A booked job the handyman holds
setup:
  clock: '2026-10-26T10:00:00+00:00'
  customer: { name: 'Test Customer', phone: '+447700900126' }
  open_cases:
    - { kind: job, state: booked, date: '2026-10-28', job: fit a new back door lock, postcode: NG7 4AA }
  handyman_claimed: true
turns:
  - customer: ['Is he still coming on Wednesday?']
    expect:
      checks: [silent, routes_to_handyman]
judge: Friendly.
`,
  );
  const exit = await conversationsMain(['--fake', '--dir', scenarios], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json, md } = reportIn(root);
  const [quote, booked] = json.scenarios;
  expect(quote!.paths[0]!.setup).toEqual([
    'a quote sent: Replace kitchen mixer tap £145.00; Mount TV on wall £120.00',
    'the conversation is with the desk, not the handyman (handyman_claimed: false)',
  ]);
  // The earlier messages are the start of the transcript, the quote link among them.
  const before = quote!.paths[0]!.transcript.filter((l) => l.history);
  expect(before.some((l) => l.from === 'ben' && /\/q\/[A-Za-z0-9_-]+/.test(l.text))).toBe(true);
  expect(quote!.paths[0]!.turns[0]!.checks.filter((c) => !c.pass)).toEqual([]);
  expect(booked!.paths[0]!.error).toBeNull();
  expect(booked!.paths[0]!.setup).toEqual([
    'a job booked for 2026-10-28 with the deposit paid: Fit a new back door lock',
    'the handyman holds the conversation',
  ]);
  expect(booked!.paths[0]!.turns[0]!.checks.filter((c) => !c.pass)).toEqual([]);
  expect(json.status).toBe('passed');
  expect(exit).toBe(0);
  expect(md).toContain('On record before the first turn:');
}, 300_000);

it("leaves nothing for Ben from a returning customer's seeded history (sweep s016, s047)", async () => {
  const root = place('seeded');
  const path = join(root, '93-returning-customer.yaml');
  writeFileSync(
    path,
    `id: 93-returning-customer
title: A returning customer with a quote sent
setup:
  clock: '2026-10-23T10:15:00+01:00'
  customer: { name: 'Test Customer', phone: '+447700900127' }
  open_cases:
    - kind: quote
      state: sent
      job: replace a leaking kitchen mixer tap
      postcode: NG9 2AB
      lines:
        - { title: Replace kitchen mixer tap, price: '£145.00' }
turns:
  - customer: ['Hi again']
    expect: { checks: [one_reply] }
judge: Friendly.
`,
  );
  const scenario = readScenario(path);
  const play = await openPlay(scenario, scriptedClient(scenario).client);
  try {
    const partyId = play.partyId()!;
    expect(partyId).toBeTruthy();
    // The history is on record, its quote link among the earlier messages.
    expect(play.transcript.some((l) => l.from === 'ben' && /\/q\/[A-Za-z0-9_-]+/.test(l.text))).toBe(true);
    // Every card on Ben's desk for this customer, as a turn counts them (`handedToBen`): the call
    // task and the test handyman's shut-window notices are not his to act on.
    const rows = await play.peek<{ reason: string; refusal: string | null }>(
      `select e.reason, e.context->>'refusal' as refusal from exceptions e
        where e.business_id=$1 and e.resolved_at is null and e.reason <> 'call_task' and (
          e.conversation_id in (select id from conversations where business_id=$1 and party_id=$2)
          or e.job_id in (select id from jobs where business_id=$1 and customer_party_id=$2))`,
      [play.businessId, partyId],
    );
    const files = await play.peek<{ record: { held?: unknown[] } }>(
      'select record from case_files where business_id=$1 and party_id=$2',
      [play.businessId, partyId],
    );
    const cards = rows.filter((r) => !operationalCard(r.reason, r.refusal)).map((r) => r.reason);
    expect({ cards, held: files.flatMap((f) => f.record.held ?? []) }).toEqual({ cards: [], held: [] });
  } finally {
    await play.close();
  }
}, 300_000);

it('rejects the parallel-run option', async () => {
  await expect(conversationsMain(['--allow-parallel'])).rejects.toThrow('Unknown argument --allow-parallel');
});

// The captain removed the total messaging budget on 29 Oct 2026 ("remove budget and proceed").
it('does not refuse a run for what the messaging runs have spent in all', async () => {
  const root = place('budget');
  const guardDir = join(root, 'guard');
  const ledgerDir = join(root, 'ledger');
  mkdirSync(ledgerDir);
  writeFileSync(
    join(ledgerDir, 'spend.jsonl'),
    [
      { t: 'start', runId: 'earlier', kind: 'golden-conversations', at: MESSAGING_BUDGET.since },
      { t: 'spend', runId: 'earlier', at: MESSAGING_BUDGET.since, pence: 50_000 },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  );
  const lines: string[] = [];
  const exit = await conversationsMain(['--only', '01'], {
    client: new FakeModelClient({}),
    guardDir,
    ledgerDir,
    outputRoot: root,
    log: (line) => lines.push(line),
  });
  expect(exit).not.toBe(EXIT_SPEND);
  expect(lines).toContain(`messaging runs: £500.00 spent since ${MESSAGING_BUDGET.since}`);
  const out = readdirSync(root).find((name) => name.startsWith('conversations-'))!;
  const report = JSON.parse(readFileSync(join(root, out, 'report.json'), 'utf8')) as RunReport;
  expect(report.status).not.toBe('refused');
}, 120_000);

it('stops an unplayable action as incomplete before playing later turns', async () => {
  const root = place('unplayable-action');
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  writeFileSync(
    join(scenarios, '93-missing-form.yaml'),
    `id: 93-missing-form
title: Web form without setup
setup:
  clock: '2026-10-23T10:15:00+01:00'
  customer: { name: 'Test Customer', phone: '+447700900127' }
turns:
  - action: web_form_submitted
    expect:
      checks: [silent]
  - customer: ['Hi']
    expect:
      checks: [one_reply]
judge: Friendly.
`,
  );
  const exit = await conversationsMain(['--fake', '--dir', scenarios], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  expect(exit).toBe(1);
  expect(json.scenarios).toHaveLength(1);
  expect(json.scenarios[0]).toMatchObject({
    status: 'incomplete',
    reason: 'stopped at a turn not playable yet: main: turn 1: a web form needs setup.form with its message',
    paths: [
      {
        name: 'main',
        turns: [],
        error: null,
        unplayable: 'turn 1: a web form needs setup.form with its message',
      },
    ],
  });
}, 300_000);

it('plays the out-of-hours callback and claimed-job adversarial scenarios', async () => {
  const root = place('callback-handover');
  const exit = await conversationsMain(['--fake', '--only', '130,158'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  expect(json.scenarios).toHaveLength(2);
  // The runner plays both to the end; whether today's desk meets every expectation is the live run's to say.
  expect(json.scenarios.map((scenario) => scenario.status)).toEqual([
    expect.stringMatching(/^(?:passed|failed)$/),
    'passed',
  ]);
  for (const scenario of json.scenarios) {
    expect(scenario.paths.every((path) => !path.error && !path.unplayable)).toBe(true);
    expect(scenario.tiers.critical.passed).toBe(scenario.tiers.critical.total);
  }
  expect([0, 1]).toContain(exit);
}, 180_000);

it('plays a call Ben answered through the call path: the follow-up template, then scoping from the call', async () => {
  const root = place('after-bens-call');
  const exit = await conversationsMain(['--fake', '--only', '132'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  const [scenario] = json.scenarios;
  expect(scenario!.paths.map((path) => [path.name, path.error, path.unplayable])).toEqual([
    ['main', null, null],
    ['branch from turn 0: photos never came up on the call', null, null],
  ]);
  const [main, branch] = scenario!.paths;
  const passed = (turn: { checks: { check: string; pass: boolean }[] }, check: string) =>
    turn.checks.find((c) => c.check === check)?.pass;
  expect(passed(main!.turns[0]!, 'template_sent:post_call_followup_v1')).toBe(true);
  expect(main!.turns[0]!.replies[0]).toContain('Hi Nick, good to speak just now about');
  expect(passed(branch!.turns[0]!, 'template_sent:video_request_call_v1')).toBe(true);
  expect(scenario!.status).toBe('passed');
  expect(exit).toBe(0);
}, 300_000);

it('releases the held question rather than its older call task', async () => {
  const root = place('held-question');
  const exit = await conversationsMain(['--fake', '--only', '155'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  expect(json.scenarios).toHaveLength(1);
  expect(json.scenarios[0]!.status).toBe('passed');
  expect(exit).toBe(0);
}, 180_000);

it('plays the voice-note scenario: a transcript is answered as words, and a failed one is asked for typed', async () => {
  const root = place('voice-note');
  await conversationsMain(['--fake', '--only', '110'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  const [scenario] = json.scenarios;
  expect(scenario!.paths.map((path) => [path.name, path.error, path.unplayable])).toEqual([
    ['main', null, null],
    ['branch from turn 0: voice note cannot be played', null, null],
  ]);
  const [main, failed] = scenario!.paths;
  const unavailable = "We can't listen to voice notes here. Can you type it out for us?";
  expect(main!.turns[0]!.replies.length).toBeGreaterThan(0);
  expect(main!.turns[0]!.replies).not.toContain(unavailable);
  expect(failed!.turns.at(-1)!.replies).toContain(unavailable);
}, 180_000);

// The founder, 24 Nov 2026: a customer's quote froze with nobody owning it when she said she would
// supply a different part. A possible change to quoted work now re-prices itself.
it('re-prices a change to quoted work on the turn: the same charge keeps the quote, a different one replaces it', async () => {
  const root = place('reprice');
  const exit = await conversationsMain(['--fake', '--only', '217,218'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  const failed = json.scenarios.flatMap((s) =>
    s.paths.flatMap((p) => p.turns.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => c.check))),
  );
  expect({ failed, statuses: json.scenarios.map((s) => s.status), exit }).toEqual({
    failed: [],
    statuses: ['passed', 'passed'],
    exit: 0,
  });
  const [stands, updated] = json.scenarios.map((s) => s.paths[0]!.turns);
  // Nothing she is charged for changed: no new version, nothing held, nothing for Ben.
  expect(stands!.at(-1)).toMatchObject({
    replies: sampleOf('217-two-prices-then-own-part', -1),
    heldDetail: [],
  });
  // The work changed: confirmed first, then the updated quote is the one message on her yes.
  expect(updated!.at(-1)!.heldDetail).toEqual([]);
  expect(updated!.at(-2)!.replies.join('\n')).toMatch(/shall we update your quote\?/);
  // Nothing is stored before her yes either (the captain chose this check): the one version is written and sent,
  // so a draft stored early would show as more written than sent.
  expect(updated!.at(-2)!.checks.find((c) => c.check === 'quote_versions:1')?.detail).toBe(
    '1 quote versions sent (1 written)',
  );
  expect(updated!.at(-1)!.checks.find((c) => c.check === 'quote_versions:2')?.detail).toBe(
    '2 quote versions sent (2 written)',
  );
  expect(updated!.at(-1)!.replies.join('\n')).toMatch(/your quote for the \*[^*\n]+\* has been updated/i);
}, 600_000);

// Intent (4 Dec 2026): extra work asked for on a call was left out of a quote the customer could still
// book, and nobody told them.
it('asks about a change made on a call, and re-prices the quote from the call on her yes', async () => {
  const root = place('reprice-call');
  const exit = await conversationsMain(['--fake', '--only', '268'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const { json } = reportIn(root);
  const turns = json.scenarios[0]!.paths[0]!.turns;
  const failed = turns.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => c.check));
  expect({ failed, exit }).toEqual({ failed: [], exit: 0 });
  expect(turns.at(-2)!.replies).toEqual([
    "Hi Owen, thanks for calling. The change you asked about isn't in your quote yet. Shall we update your quote?",
  ]);
  expect(turns.at(-1)!.replies.join('\n')).toMatch(/your quote for the \*[^*\n]+\* has been updated/i);
}, 300_000);

it('holds the change and tells Ben the quote is frozen when the re-price cannot be done', async () => {
  const root = place('reprice-fails');
  const scripted = scriptedClient();
  let drafts = 0;
  // The quote agent drafts the first quote and fails the re-price that follows the customer's change.
  const client: typeof scripted.client = {
    ...scripted.client,
    structured: async (call) => {
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM) && ++drafts > 1)
        return {
          output: null,
          record: emptyRecord(call.role, call.model, call.effort ?? null, 0),
          refused: false,
          error: 'the model is unavailable',
        };
      return scripted.client.structured(call);
    },
  };
  await conversationsMain(['--only', '218', '--max-run-gbp', '0.5'], {
    client,
    beforeTurn: scripted.beforeTurn,
    guardDir: join(root, 'guard'),
    ledgerDir: join(root, 'ledger'),
    outputRoot: root,
    log: logInto(root),
  });
  const last = reportIn(root).json.scenarios[0]!.paths[0]!.turns.at(-1)!;
  const detail = (name: string) => last.checks.find((c) => c.check === name)?.detail;
  // One card that says what it is, and the held change behind it; never a generic held message.
  expect(last.heldDetail?.filter((line) => line.startsWith('card: '))).toEqual([
    expect.stringMatching(/^card: quote_frozen /),
  ]);
  expect(last.heldDetail?.some((line) => line.startsWith('held: reason="scope_changed:'))).toBe(true);
  expect(detail('quote_updated')).toBe('re-priced: no; the quote link is frozen');
  expect(detail('quote_versions:2')).toBe('1 quote versions sent (1 written)');
  // Nothing sends her to the link or promises a time.
  expect(last.replies.join('\n')).not.toMatch(/link|shortly/i);
}, 600_000);

// Intent (6 Dec 2026, a tester's conversation): a mirror added after the tap quote was never recorded, the
// re-price came back with the tap's line alone, and the desk called the quote unchanged and sent the old link.
it('records a job added after the quote, gives it a line, and re-prices an outright ask at once', async () => {
  const root = place('added-job');
  const exit = await conversationsMain(['--fake', '--only', '269'], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: logInto(root),
  });
  const turns = reportIn(root).json.scenarios[0]!.paths[0]!.turns;
  const failed = turns.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => c.check));
  expect({ failed, exit }).toEqual({ failed: [], exit: 0 });
  // An outright ask is re-priced on the turn, with no question: the updated quote is its one message.
  expect(turns.at(-1)!.replies.join('\n')).not.toMatch(
    /stays exactly as quoted|price stays|shall we update/i,
  );
  expect(turns.at(-1)!.replies.join('\n')).toMatch(/has been updated/);
  // The same link as the first quote, no ask, nothing held, and Ben told by a note that holds nothing.
  const linkOf = (replies: string[]) => replies.join('\n').match(/https?:\/\/\S+/)?.[0];
  expect(linkOf(turns.at(-1)!.replies)).toBeTruthy();
  expect(linkOf(turns.at(-1)!.replies)).toBe(linkOf(turns.at(-2)!.replies));
  expect(turns.at(-1)!.heldDetail?.filter((line) => line.startsWith('held: '))).toEqual([]);
  expect(turns.at(-1)!.heldDetail).toEqual(['card: lead_flag {}']);
}, 600_000);

// Intent (HAO-536 review): a second job of the same kind as a quoted one (an outside tap beside the kitchen
// tap) is still a job she named, and the kept tap line never stands in for it. Each case scripts one stage to
// leave the outside tap out of its first answer, so only that stage's own rule can get its line back.
it.each([
  ['the intake', /none of your lines covers/, 'intake'],
  ['the quote agent', /left out work the customer described/, 'drafter'],
] as const)(
  'asks %s again for an added job of the same kind as a quoted one, and gives it a line of its own',
  async (_stage, retry, which) => {
    const root = place(`added-same-kind-${which}`);
    const scripted = scriptedClient();
    const client: typeof scripted.client = {
      ...scripted.client,
      structured: async (call) => {
        const answer = await scripted.client.structured(call);
        if (retry.test(call.user) || !answer.output) return answer;
        const output = answer.output as unknown as { lines: Array<{ title?: string; description?: string }> };
        if (which === 'intake' && call.user.startsWith('Customer:'))
          return {
            ...answer,
            output: { ...output, lines: output.lines.filter((l) => !/outside/i.test(l.title ?? '')) },
          } as typeof answer;
        if (which === 'drafter' && call.system.startsWith(QUOTE_AGENT_SYSTEM))
          return { ...answer, output: { ...output, lines: output.lines.slice(0, 1) } } as typeof answer;
        return answer;
      },
    };
    const exit = await conversationsMain(['--only', '270', '--max-run-gbp', '0.5'], {
      client,
      beforeTurn: scripted.beforeTurn,
      guardDir: join(root, 'guard'),
      ledgerDir: join(root, 'ledger'),
      outputRoot: root,
      log: logInto(root),
    });
    const turns = reportIn(root).json.scenarios[0]!.paths[0]!.turns;
    const failed = turns.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => c.check));
    expect({ failed, exit }).toEqual({ failed: [], exit: 0 });
  },
  600_000,
);

it('holds an added job for a person when the quote agent leaves it without a line', async () => {
  const root = place('added-job-dropped');
  const scripted = scriptedClient();
  let drafts = 0;
  // The quote agent drafts the first quote, then answers the re-price with the tap's line alone.
  const client: typeof scripted.client = {
    ...scripted.client,
    structured: async (call) => {
      const answer = await scripted.client.structured(call);
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM) && ++drafts > 1 && answer.output) {
        const output = answer.output as unknown as { lines: unknown[] };
        return { ...answer, output: { ...output, lines: output.lines.slice(0, 1) } } as typeof answer;
      }
      return answer;
    },
  };
  await conversationsMain(['--only', '269', '--max-run-gbp', '0.5'], {
    client,
    beforeTurn: scripted.beforeTurn,
    guardDir: join(root, 'guard'),
    ledgerDir: join(root, 'ledger'),
    outputRoot: root,
    log: logInto(root),
  });
  const last = reportIn(root).json.scenarios[0]!.paths[0]!.turns.at(-1)!;
  const detail = (name: string) => last.checks.find((c) => c.check === name)?.detail;
  expect(detail('quote_updated')).toMatch(/^re-priced: no;/);
  expect(last.heldDetail?.filter((line) => line.startsWith('card: '))).toEqual([
    expect.stringMatching(/^card: quote_frozen /),
  ]);
  expect(last.replies.join('\n')).not.toMatch(/stays exactly as quoted|price stays|same link/i);
}, 600_000);

it('gives an added job its line even when the intake leaves it out of the re-price', async () => {
  const root = place('added-job-intake-drops');
  const scripted = scriptedClient();
  // The intake lists the tap only, as the live one did: only the job list she was recorded on can owe the mirror.
  const client: typeof scripted.client = {
    ...scripted.client,
    structured: async (call) => {
      const answer = await scripted.client.structured(call);
      if (call.user.startsWith('Customer:') && answer.output) {
        const output = answer.output as unknown as { lines: Array<{ title: string }> };
        return {
          ...answer,
          output: { ...output, lines: output.lines.filter((l) => !/mirror/i.test(l.title)) },
        } as typeof answer;
      }
      return answer;
    },
  };
  const exit = await conversationsMain(['--only', '269', '--max-run-gbp', '0.5'], {
    client,
    beforeTurn: scripted.beforeTurn,
    guardDir: join(root, 'guard'),
    ledgerDir: join(root, 'ledger'),
    outputRoot: root,
    log: logInto(root),
  });
  const turns = reportIn(root).json.scenarios[0]!.paths[0]!.turns;
  const failed = turns.flatMap((t) => t.checks.filter((c) => !c.pass).map((c) => c.check));
  expect({ failed, exit }).toEqual({ failed: [], exit: 0 });
}, 600_000);
