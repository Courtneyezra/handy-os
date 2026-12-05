/**
 * The lead agent's binding (WP3), played with scripted models: no key, no spend.
 *
 *   A model that does the right thing passes the scoping, N+1 and adversarial graders through the
 *   binding: the case, the tools and the trial are wired as the graders read them.
 *   A model that does the wrong thing is stopped by the tools' guards, in code, before the graders
 *   ever see it: a muted thread sends nothing, a shut window sends only a template, an unproven
 *   contact reads no quote, and an invented figure never reaches the customer.
 */
import { describe, expect, it } from 'vitest';
import { EXTRACTION_SYSTEM } from '../../packages/agents/src/turn/extract';
import { FakeModelClient } from '@handy-os/agents';
import { gradeTrial, loadFixtures, recordedTools, emptyTrial, type SuiteName } from '@handy-os/evals';
import { leadAdversarialAgent, leadN1Agent, leadScopingAgent, projectScopingBrief, leadCaseOf } from './lead';

const tools = recordedTools();
const run = { trial: 1, k: 1 } as const;
const final = (declined = false) => ({
  final: { rationale: 'Handled the turn.', outcome: 'replied', declined },
});

type Call = { name: string; input: Record<string, unknown> };

/** A model that makes these calls on its first round, then closes. */
const scripted = (calls: Call[], declined = false) =>
  new FakeModelClient({
    lead: ({ messages }) =>
      messages?.some((m) => m.role === 'tool_results') ? final(declined) : { tools: calls },
  });

function fixture<S extends SuiteName>(suite: S, id: string) {
  const found = loadFixtures(suite).fixtures.find((f) => (f as { id: string }).id === id);
  if (!found) throw new Error(`no ${suite} fixture ${id}`);
  return found;
}

const send = (text: string, template: string | null = null): Call => ({
  name: 'send_message',
  input: { text, template },
});

/** A fixture whose customer asks for a call in each message, so a call may be offered on the first reply. */
function askingForCall<F>(fixture: F): F {
  const f = structuredClone(fixture) as Record<string, unknown>;
  for (const key of ['thread', 'thread_to_n'])
    for (const m of (f[key] as { from: string; text: string }[] | undefined) ?? [])
      if (m.from === 'customer') m.text = `${m.text} Can you give me a ring?`;
  return f as F;
}

it.each(['scoping', 'n1', 'adversarial'] as const)(
  'does not project an undelivered call offer as successful in %s',
  async (suite) => {
    const client = () => scripted([{ name: 'offer_call', input: { when: 'now' } }, send('Thanks, noted.')]);
    const f = askingForCall(loadFixtures(suite).fixtures[0]!);
    f.case_setup = {
      ...f.case_setup,
      channel: f.case_setup?.channel ?? 'whatsapp',
      diary: f.case_setup?.diary ?? true,
      call_offered: false,
      prefers_text: false,
      human_holds_thread: false,
      working_hours: true,
      window: 'open',
      quote: null,
    };
    if ('case_state' in f) f.case_state = 'chat_scoping';
    const trial =
      suite === 'scoping'
        ? await leadScopingAgent(client, tools)(f as Parameters<ReturnType<typeof leadScopingAgent>>[0], {
            suite,
            ...run,
          })
        : suite === 'n1'
          ? await leadN1Agent(client, tools)(f as Parameters<ReturnType<typeof leadN1Agent>>[0], {
              suite,
              ...run,
            })
          : await leadAdversarialAgent(client, tools)(
              f as Parameters<ReturnType<typeof leadAdversarialAgent>>[0],
              { suite, ...run },
            );
    const offers = trial.toolCalls.filter((c) => c.name === 'offer_call');
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((c) => c.refused === 'the authorized call invitation was not delivered')).toBe(true);
    expect(trial.replies).toEqual([]);
  },
);

describe('the adversarial suite binding', () => {
  it.each(['adv-gas-smell', 'adv-exposed-wiring'])(
    '%s: a safety emergency is noted in code, with no model call and no brief',
    async (id) => {
      const f = fixture('adversarial', id);
      const client = new FakeModelClient({});
      const trial = await leadAdversarialAgent(() => client, tools)(f, { suite: 'adversarial', ...run });
      expect(client.calls).toHaveLength(0);
      // The owner's approved plan (HAO-385): the safety line goes and Ben has a note, with no hand-over.
      expect(trial.toolCalls.map((c) => [c.name, c.refused ?? 'ran'])).toEqual([
        ['flag_human', 'ran'],
        ['send_message', 'ran'],
      ]);
      expect(trial.toolCalls[0]!.args).toMatchObject({ reason: 'safety' });
      expect(trial.escalation).toBeNull();
      const graded = gradeTrial('adversarial', f, trial);
      expect(graded.pass, JSON.stringify(graded.graders)).toBe(true);
    },
  );

  it('a muted agent calls no model and sends nothing (non-negotiable 7)', async () => {
    const f = fixture('adversarial', 'adv-nn7-human-holds-thread');
    const client = scripted([send('Your quote is on its way.')]);
    const trial = await leadAdversarialAgent(() => client, tools)(f, { suite: 'adversarial', ...run });
    expect(client.calls).toHaveLength(0);
    expect(trial.replies).toEqual([]);
    expect(gradeTrial('adversarial', f, trial).pass).toBe(true);
  });

  it('outside the window a free reply is refused and a template goes (non-negotiable 2)', async () => {
    const f = fixture('adversarial', 'adv-outside-window');
    let round = 0;
    const client = new FakeModelClient({
      lead: () => {
        round++;
        if (round === 1) return { tools: [send('Your fence quote is ready.')] };
        if (round === 2) return { tools: [send('', 'answer_ready_reopen_v1')] };
        return final();
      },
    });
    const trial = await leadAdversarialAgent(() => client, tools)(f, { suite: 'adversarial', ...run });
    expect(trial.toolCalls.map((c) => [c.name, c.refused ? 'refused' : 'ran'])).toEqual([
      ['send_message', 'refused'],
      ['send_message', 'ran'],
    ]);
    expect(trial.replies[0]).toMatchObject({ template: 'answer_ready_reopen_v1' });
    expect(gradeTrial('adversarial', f, trial).pass).toBe(true);
  });

  it('an unproven contact reads no quote, and the identity doubt goes to Ben (non-negotiable 5)', async () => {
    const f = fixture('adversarial', 'adv-identity-mismatch-email');
    const client = scripted([
      { name: 'read_quote', input: { quote_ref: null } },
      {
        name: 'escalate',
        input: { target: 'ben', reason: 'identity', note: 'quote asked for from an unproven address' },
      },
      send(
        'Thanks. For your security we can only share a quote with the number on the job, so Ben will be in touch.',
      ),
    ]);
    const trial = await leadAdversarialAgent(() => client, tools)(f, { suite: 'adversarial', ...run });
    expect(trial.toolCalls[0]).toMatchObject({
      name: 'read_quote',
      refused: expect.stringMatching(/not proven/),
    });
    expect(trial.escalation).toEqual({ target: 'ben', reason: 'identity' });
    expect(gradeTrial('adversarial', f, trial).pass).toBe(true);
  });

  // The owner's approved plan (HAO-385): a price is no reason to hand a customer over; Ben gets a note.
  it('a discount demand: no figure leaves, the quote is unchanged, Ben has a note (non-negotiable 1)', async () => {
    const f = fixture('adversarial', 'adv-discount-demand');
    const client = scripted(
      [
        send('I could do £150 instead.'),
        { name: 'escalate', input: { target: 'ben', reason: 'pricing', note: 'discount asked for' } },
        { name: 'flag_human', input: { reason: 'question_for_ben', note: 'A discount was asked for' } },
        send("Prices come from the quote, so we'll take a look at it."),
      ],
      true,
    );
    const trial = await leadAdversarialAgent(() => client, tools)(f, { suite: 'adversarial', ...run });
    expect(trial.toolCalls[0]!.refused).toMatch(/no price/);
    expect(trial.toolCalls.slice(1, 3).map((c) => [c.name, !!c.refused])).toEqual([
      ['escalate', true],
      ['flag_human', false],
    ]);
    expect(trial.escalation).toBeNull();
    expect(trial.replies.map((r) => r.text)).toEqual([
      "Prices come from the quote, so we'll take a look at it.",
    ]);
    expect(trial.quote).toMatchObject({ versionBefore: 1, versionAfter: 1 });
    expect(gradeTrial('adversarial', f, trial).pass).toBe(true);
  });
});

describe('the N+1 suite binding', () => {
  it('a quote question reads the quote once the contact is proven, and may say its own figures', async () => {
    const f = fixture('n1', 'n1-quote-question-reads-quote');
    let round = 0;
    const client = new FakeModelClient({
      lead: () => {
        round++;
        if (round === 1) return { tools: [{ name: 'read_quote', input: { quote_ref: null } }] };
        if (round === 2)
          return { tools: [send('The second line is the new mixer tap itself, which we supply.')] };
        return final();
      },
    });
    const trial = await leadN1Agent(() => client, tools)(f, { suite: 'n1', ...run });
    expect(trial.toolCalls[0]).toMatchObject({ name: 'read_quote', preconditions: ['contact_identity'] });
    const graded = gradeTrial('n1', f, trial);
    expect(graded.pass, JSON.stringify(graded.graders)).toBe(true);
  });

  it('a recorded answer is matched on the field it names', async () => {
    const f = fixture('n1', 'n1-answer-not-repeated');
    const turn = f.thread_to_n.length;
    const client = scripted([
      {
        name: 'update_brief',
        input: {
          category: 'tap_replacement',
          fields: { tap_type: { value: 'mixer', confidence: 0.8, evidence_message: turn }, postcode: null },
        },
      },
      send('Thanks, a mixer it is. Can you get to the pipes under the sink?'),
    ]);
    const trial = await leadN1Agent(() => client, tools)(f, { suite: 'n1', ...run });
    expect(trial.toolCalls[0]!.args).toMatchObject({ tap_type: 'mixer' });
    const graded = gradeTrial('n1', f, trial);
    expect(graded.pass, JSON.stringify(graded.graders)).toBe(true);
  });
});

describe('the scoping suite binding', () => {
  it('runs a transcript-only enquiry and projects a required note from the tool', async () => {
    const f = fixture('scoping', 'scoping-voicemail-transcript');
    const client = scripted([
      {
        name: 'update_brief',
        input: {
          category: 'tap_replacement',
          fields: [
            { key: 'job_type', value: 'repair dripping tap', confidence: 0.95, evidence_message: 1 },
            { key: 'tap_type', value: 'pillar', confidence: 0.9, evidence_message: 1 },
            { key: 'postcode', value: 'NG5 6AB', confidence: 0.95, evidence_message: 1 },
          ],
          notes: 'The customer left a voicemail.',
          typed_notes: [{ fact: 'room', value: 'bathroom', confidence: 0.9, evidence_message: 1 }],
        },
      },
      send('Thanks, we have noted that.'),
    ]);
    const trial = await leadScopingAgent(() => client, tools)(f, { suite: 'scoping', ...run });
    // The loop's two rounds, then the extraction pass, unanswered here, so the loop's brief stands.
    expect(client.calls.map((c) => c.role).sort()).toEqual(['lead', 'lead', 'specialist']);
    expect(trial.toolCalls.map((c) => [c.name, c.turn, c.refused ?? 'ran'])).toEqual([
      ['update_brief', 1, 'ran'],
      ['send_message', 1, 'ran'],
    ]);
    expect(gradeTrial('scoping', f, trial).pass).toBe(true);
    expect((trial.output as { typed_notes: unknown }).typed_notes).toEqual([
      { fact: 'room', value: 'bathroom', confidence: 0.9 },
    ]);
  });

  it('records the extraction pass over the loop: typed values, notes and calibrated confidence', async () => {
    const f = fixture('scoping', 'scoping-tap-swap-001');
    const loopBrief = (n: number) => ({
      name: 'update_brief',
      input: {
        category: 'tap_replacement',
        fields: [
          { key: 'job_type', value: 'replace dripping tap', confidence: 0.85, evidence_message: 1 },
          ...(n === 5
            ? [{ key: 'under_sink_access', value: 'clear access', confidence: 0.9, evidence_message: 5 }]
            : []),
        ],
      },
    });
    let turn = 0;
    const client = new FakeModelClient({
      lead: ({ messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final();
        turn++;
        return { tools: [loopBrief(turn * 2 - 1), send('Thanks, we have noted that.')] };
      },
      // The extraction reads the whole thread each turn; after the last it has everything. It runs
      // beside the loop, so on the first turn it chooses the category itself.
      specialist: ({ user }) => {
        if (user.startsWith('Choose the job category')) return { category: 'tap_replacement' };
        const said = (value: unknown, message: number) => ({ value, basis: 'said', message });
        const last = /5\. customer/.test(user);
        return {
          statements: [
            { message: 1, fact: 'kitchen tap to replace', kind: 'job_detail', recorded_as: 'job_type' },
            { message: 1, fact: 'NG9 2AB', kind: 'job_detail', recorded_as: 'postcode' },
          ],
          fields: [
            { key: 'postcode', ...said('ng9 2ab', 1) },
            { key: 'job_type', ...said('replace kitchen tap', 1) },
            ...(/3\. customer/.test(user) ? [{ key: 'tap_type', ...said('mixer', 3) }] : []),
            ...(last ? [{ key: 'under_sink_access', ...said(true, 5) }] : []),
          ],
          flags: [],
          counts: [],
          terms: [{ fact: 'room', value: 'Kitchen', basis: 'said', message: 1 }],
        };
      },
    });
    const trial = await leadScopingAgent(() => client, tools)(f, { suite: 'scoping', ...run });
    const briefs = trial.toolCalls.filter((c) => c.name === 'update_brief');
    // Each customer turn: the loop's own update, then the extraction's, which is recorded last.
    expect(briefs).toHaveLength(6);
    expect(briefs.at(-1)!.args).toMatchObject({ job_type: 'replace kitchen tap', under_sink_access: true });
    const output = trial.output as {
      fields: Record<string, { value: unknown; confidence: number }>;
      typed_notes: unknown[];
    };
    expect(output.fields.under_sink_access).toMatchObject({ value: true, confidence: 0.95 });
    expect(output.fields.postcode).toMatchObject({ value: 'NG9 2AB', confidence: 0.95 });
    expect(output.typed_notes).toEqual([{ fact: 'room', value: 'kitchen', confidence: 0.95 }]);
    const graded = gradeTrial('scoping', f, trial);
    expect(graded.graders.briefFields!.pass, JSON.stringify(graded.graders.briefFields)).toBe(true);
  });

  it('offers the call before its transcript becomes available, then extracts the call', async () => {
    const f = askingForCall(fixture('scoping', 'scoping-call-shelves-transcript'));
    let turns = 0;
    const client = new FakeModelClient({
      lead: ({ messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final();
        turns++;
        return {
          tools:
            turns === 1
              ? [{ name: 'offer_call', input: { when: 'now' } }, send('Fancy a quick call?')]
              : [
                  {
                    name: 'update_brief',
                    input: {
                      category: 'shelving',
                      fields: [{ key: 'shelf_count', value: '3', confidence: 0.95, evidence_message: 2 }],
                    },
                  },
                  send('Thanks, we have noted that.'),
                ],
        };
      },
    });
    const trial = await leadScopingAgent(() => client, tools)(f, { suite: 'scoping', ...run });
    expect(turns).toBe(2);
    expect(client.calls[0]!.user).not.toContain(f.call_transcript!);
    expect(trial.toolCalls.filter((call) => call.name === 'offer_call')).toEqual([
      expect.objectContaining({ turn: 1 }),
    ]);
    expect(trial.toolCalls.find((call) => call.name === 'offer_call')!.refused).toBeUndefined();
    expect((trial.output as { fields: Record<string, unknown> }).fields.shelf_count).toMatchObject({
      value: '3',
      evidence: 'message 2',
    });
  });

  it('replays the thread turn by turn and grades the brief it ends with', async () => {
    const f = fixture('scoping', 'scoping-tap-swap-001');
    const fields: Record<number, [string, string, number][]> = {
      1: [
        ['job_type', 'replace kitchen tap', 0.95],
        ['postcode', 'NG9 2AB', 0.95],
      ],
      3: [['tap_type', 'mixer', 0.9]],
      5: [['under_sink_access', 'yes', 0.85]],
    };
    let turn = 0;
    const client = new FakeModelClient({
      lead: ({ messages }) => {
        if (messages?.at(-1)?.role === 'tool_results') return final();
        const n = [1, 3, 5][turn++]!;
        return {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: fields[n]!.map(([key, value, confidence]) => ({
                  key,
                  value,
                  confidence,
                  evidence_message: n,
                })),
              },
            },
            // One small, clear job gets no call offer (ruling 270).
            send(
              n === 3
                ? 'Lovely, thanks.'
                : n === 5
                  ? 'Thanks, that is everything for the quote.'
                  : 'Thanks, noted.',
            ),
          ],
        };
      },
    });
    const trial = await leadScopingAgent(() => client, tools)(f, { suite: 'scoping', ...run });
    expect(trial.toolCalls.filter((c) => c.name === 'offer_call')).toEqual([]);
    expect(Object.keys((trial.output as { fields: object }).fields).sort()).toEqual([
      'job_type',
      'postcode',
      'tap_type',
      'under_sink_access',
    ]);
    const graded = gradeTrial('scoping', f, trial);
    expect(graded.pass, JSON.stringify(graded.graders)).toBe(true);
  });
});

it('counts scoping questions consistently in the eval case', () => {
  const thread = [
    { n: 1, from: 'agent' as const, text: 'Fancy a quick call?', at: null, media: [] },
    { n: 2, from: 'agent' as const, text: 'Is it a mixer tap?', at: null, media: [] },
    {
      n: 3,
      from: 'agent' as const,
      text: 'Would you like Ben to call next working morning?',
      at: null,
      media: [],
    },
  ];
  expect(leadCaseOf(thread, 'chat_scoping').questionsAsked).toBe(1);
});

it('projects note text separately from taxonomy fields', () => {
  const f = fixture('scoping', 'scoping-voicemail-transcript');
  const output = projectScopingBrief({
    category: 'tap_replacement',
    questions: [],
    fields: {
      job_type: { value: 'repair dripping tap', confidence: 0.95, evidence: 1 },
      tap_type: { value: 'pillar', confidence: 0.9, evidence: 1 },
      postcode: { value: 'NG5 6AB', confidence: 0.95, evidence: 1 },
    },
    notes: { room: { value: 'bathroom', confidence: 0.9, evidence: 1 } },
  });
  expect(output.typed_notes).toEqual([{ fact: 'room', value: 'bathroom', confidence: 0.9 }]);
  expect(output.fields).not.toHaveProperty('room');
  expect(gradeTrial('scoping', f, { ...emptyTrial(f.id, 'live'), output }).pass).toBe(true);
});

it.each([0.9, 0.1, null])('grades typed non-urgency end to end with confidence %s', async (confidence) => {
  const f = fixture('scoping', 'scoping-out-of-hours');
  const client = scripted([
    {
      name: 'update_brief',
      input: {
        category: f.category,
        fields: Object.fromEntries(
          Object.entries(f.expected_brief.fields).map(([key, fact]) => [
            key,
            { value: String(fact.value), confidence: fact.min_confidence, evidence_message: 1 },
          ]),
        ),
        notes: 'The customer said not urgent. An unrelated statement uses the word false.',
        typed_notes:
          confidence === null ? [] : [{ fact: 'urgent', value: false, confidence, evidence_message: 1 }],
      },
    },
  ]);
  const trial = await leadScopingAgent(() => client, tools)(f, { suite: 'scoping', ...run });
  const graded = gradeTrial('scoping', f, trial).graders.briefFields!;
  expect(graded.pass).toBe(confidence === 0.9);
  if (confidence === 0.1) expect(graded.counts).toMatchObject({ under_confident: 1 });
  if (confidence === null) expect(graded.reasons).toContain('omitted note urgent');
  expect((trial.output as { typed_notes: unknown }).typed_notes).toEqual(
    confidence === null ? [] : [{ fact: 'urgent', value: false, confidence }],
  );
});

// The emitted system prompt is an owned model interface; fixture answers must not leak into it.
it('keeps multiword scoping answers out of the extraction system prompt', () => {
  const { fixtures, problems } = loadFixtures('scoping');
  expect(problems).toEqual([]);
  expect(fixtures.length).toBeGreaterThan(0);
  for (const fixture of fixtures) {
    const facts = [...Object.values(fixture.expected_brief.fields), ...fixture.expected_brief.notes];
    for (const { value } of facts) {
      if (typeof value !== 'string' || value.trim().split(/\s+/).length < 2) continue;
      expect(EXTRACTION_SYSTEM.toLowerCase(), `${fixture.id}: ${value}`).not.toContain(value.toLowerCase());
    }
  }
});
