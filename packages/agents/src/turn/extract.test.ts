import { jobFieldKey } from '@handy-os/domain';
/**
 * The brief's extraction pass, with scripted models: no key, no spend. The live scoping suite
 * measures what a real model extracts; these prove what the code holds whatever the model says.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { configFor, leadCase, thread } from '../tools/lead/test-case';
import type { LeadCase } from '../tools/lead/types';
import {
  BASIS_CONFIDENCE,
  briefArgs,
  contextArgs,
  extractBrief,
  extractionDue,
  extractionFields,
  extractionFieldRules,
  extractionSchema,
  renderExtraction,
  unrecorded,
  type BriefExtraction,
} from './extract';
import { runLeadTurn } from './loop';

const context = { caseId: '00000000-0000-4000-8000-0000000000c1', turnId: null, runId: 'test' };
const said = <T>(value: T, message: number) => ({ value, basis: 'said' as const, message });

function extraction(
  over: Omit<Partial<BriefExtraction>, 'fields'> & {
    fields?: Record<string, Omit<BriefExtraction['fields'][number], 'key'> | null>;
  } = {},
): BriefExtraction {
  return {
    statements: [],
    flags: [],
    counts: [],
    terms: [],
    ...over,
    fields: Object.entries(over.fields ?? {}).flatMap(([key, fact]) => (fact ? [{ key, ...fact }] : [])),
  };
}

const tapCase = (over: Partial<LeadCase> = {}) =>
  leadCase({
    thread: thread(
      ['customer', 'Kitchen tap dripping at the base, not urgent. NG9 2AB'],
      ['agent', 'Is it a mixer tap? Can you get under the sink?'],
      ['customer', 'Mixer, and yes the cupboard is empty'],
    ),
    brief: { category: 'tap_replacement', fields: {}, questions: [] },
    ...over,
  });

describe('the extraction schema', () => {
  it("reads each listed job's own fields on a list, so they are recorded where the gate looks", () => {
    expect(extractionFields('odd_jobs', 'fit door; fit curtain pole; paint room').map((f) => f.key)).toEqual(
      expect.arrayContaining([
        'job_type',
        'customer_supplies_materials',
        jobFieldKey('door_type', 'fit door'),
        jobFieldKey('existing_frames', 'fit door'),
        jobFieldKey('wall_type', 'fit curtain pole'),
        jobFieldKey('paint_surfaces', 'paint room'),
        jobFieldKey('room_size', 'paint room'),
      ]),
    );
    expect(extractionFieldRules('odd_jobs', 'fit door').map((f) => f.storedKey)).toContain(
      jobFieldKey('door_type', 'fit door'),
    );
    // A list that names no job of a kind of its own needs its jobs' details.
    expect(['postcode', ...extractionFieldRules('odd_jobs').map((f) => f.key)]).toEqual([
      'postcode',
      'job_type',
      'customer_supplies_materials',
      'job_details',
    ]);
  });

  it('extracts optional counts for both listed kinds and preserves duplicate job identities', () => {
    const jobs = 'fit door; fit curtain pole; hang picture; hang picture';
    const c = tapCase({
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: jobs, confidence: 1, evidence: 1 } },
        questions: [],
      },
    });
    const schema = extractionSchema('odd_jobs', jobs);
    const fields = {
      door_count__1: said(3, 1),
      pole_count__2: said(2, 1),
      job_details__3: said('small frame', 1),
      job_details__4: said('large frame', 1),
    };
    const out = schema.parse(extraction({ fields }));
    const { args, left } = briefArgs(out as BriefExtraction, 'odd_jobs', c);
    expect(left).toEqual([]);
    expect(args.fields).toEqual([
      expect.objectContaining({ key: jobFieldKey('door_count', 'fit door'), value: 3 }),
      expect.objectContaining({ key: jobFieldKey('pole_count', 'fit curtain pole'), value: 2 }),
      expect.objectContaining({ key: jobFieldKey('job_details', 'hang picture'), value: 'small frame' }),
      expect.objectContaining({ key: jobFieldKey('job_details', 'hang picture', 2), value: 'large frame' }),
    ]);
  });

  it('checks field types and listed terms before recording provider values', () => {
    const check = (key: string, value: string | number | boolean, category = 'tap_replacement') =>
      briefArgs(extraction({ fields: { [key]: said(value, 3) } }), category, tapCase());
    expect(check('under_sink_access', 'clear access').args.fields).toEqual([]);
    expect(check('under_sink_access', true).args.fields).toEqual([
      expect.objectContaining({ key: 'under_sink_access', value: true }),
    ]);
    expect(check('tap_type', 'two taps').args.fields).toEqual([]);
    expect(check('shelf_count', '3', 'shelving').args.fields).toEqual([]);
    expect(check('shelf_count', 3, 'shelving').args.fields).toEqual([
      expect.objectContaining({ key: 'shelf_count', value: 3 }),
    ]);
  });

  it('keeps a note typed by the array it is in: a flag is boolean, a count a number', () => {
    const schema = extractionSchema('tap_replacement');
    const fields: BriefExtraction['fields'] = [];
    const base = { statements: [], fields, counts: [], terms: [] };
    expect(schema.safeParse({ ...base, flags: [{ fact: 'urgent', ...said('no', 1) }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, flags: [{ fact: 'urgent', ...said(false, 1) }] }).success).toBe(true);
  });

  it('hands the model the category fields, the note conventions, the brief and the numbered thread', () => {
    const c = tapCase({
      brief: {
        category: 'tap_replacement',
        fields: { job_type: { value: 'replace tap', confidence: 0.8, evidence: 1 } },
        questions: [],
      },
    });
    const user = renderExtraction(c, 'tap_replacement', new Map());
    expect(user).toMatch(/under_sink_access: Clear access under the sink; true or false/);
    expect(user).toMatch(
      /tap_type: Mixer, pillar, monobloc or bib \(outside\) tap; one of the listed values \(mixer, pillar, monobloc, bib, other, not_known\)/,
    );
    expect(user).toMatch(/- urgent \(flag\)/);
    // job_type follows the system prompt's rule, not the tap category's "Which tap" label.
    expect(user).toMatch(/- job_type: the job, written by the job_type rule; words/);
    expect(user).not.toMatch(/Which tap/);
    expect(user).toMatch(/- field job_type: "replace tap"/);
    expect(user).toMatch(/2\. desk: "Is it a mixer tap/);
    expect(user).toMatch(/3\. customer: "Mixer, and yes the cupboard is empty"/);
  });
});

describe("the extraction as update_brief's arguments", () => {
  it('sets each confidence from its basis, not from the model', () => {
    const { args, left } = briefArgs(
      extraction({
        fields: {
          job_type: said('repair leaking tap', 1),
          tap_type: { value: 'mixer', basis: 'hedged', message: 3 },
          postcode: said('ng9  2ab', 1),
        },
        flags: [{ fact: 'urgent', ...said(false, 1) }],
      }),
      'tap_replacement',
      tapCase(),
    );
    expect(left).toEqual([]);
    expect(args.fields).toEqual([
      {
        key: 'job_type',
        value: 'repair leaking tap',
        confidence: BASIS_CONFIDENCE.said,
        evidence_message: 1,
      },
      { key: 'tap_type', value: 'mixer', confidence: BASIS_CONFIDENCE.hedged, evidence_message: 3 },
      { key: 'postcode', value: 'NG9 2AB', confidence: BASIS_CONFIDENCE.said, evidence_message: 1 },
    ]);
    expect(args.typed_notes).toEqual([
      { fact: 'urgent', value: false, confidence: BASIS_CONFIDENCE.said, evidence_message: 1 },
    ]);
  });

  it('leaves out what the guard would refuse the whole call for, and says why', () => {
    const photo = tapCase({
      thread: [
        ...tapCase().thread,
        {
          n: 4,
          from: 'customer',
          text: 'Photo',
          at: null,
          media: [{ id: 'm1', kind: 'image', description: null }],
        },
      ],
    });
    const { args, left } = briefArgs(
      extraction({
        fields: {
          job_type: said('Replace kitchen tap.', 1),
          // The desk asked it; the desk is not evidence.
          tap_type: said('mixer', 2),
          // A town is not a postcode.
          postcode: said('Beeston', 1),
          under_sink_access: { value: true, basis: 'photo', message: 3 },
        },
        terms: [
          { fact: 'Budget', ...said('about fifty quid', 1) },
          { fact: 'contact', ...said('07700 900123', 1) },
          { fact: 'tap_type', ...said('mixer', 3) },
          { fact: 'detail', ...said('anything', 3) },
          { fact: 'Leak Location', ...said('base', 1) },
          { fact: 'leak_location', ...said('spout', 1) },
          { fact: 'tap_finish', value: 'chrome', basis: 'photo', message: 4 },
        ],
      }),
      'tap_replacement',
      photo,
    );
    expect(args.fields).toEqual([
      { key: 'job_type', value: 'replace kitchen tap', confidence: 0.95, evidence_message: 1 },
    ]);
    expect(args.typed_notes).toEqual([
      { fact: 'leak_location', value: 'base', confidence: 0.95, evidence_message: 1 },
      { fact: 'tap_finish', value: 'chrome', confidence: BASIS_CONFIDENCE.photo, evidence_message: 4 },
    ]);
    expect(left).toEqual([
      'tap_type: message 2 is not evidence for it',
      'postcode: not a full UK postcode',
      'under_sink_access: message 3 is not evidence for it',
      'budget: a brief never holds a price or a contact detail',
      'contact: a brief never holds a price or a contact detail',
      'tap_type: not a note name',
      'detail: not a note name',
    ]);
  });
});

describe('the self-check', () => {
  it('finds a stated job detail that was not recorded where the statement says', () => {
    const out = extraction({
      statements: [
        { message: 1, fact: 'not urgent', kind: 'job_detail', recorded_as: 'urgent' },
        { message: 1, fact: 'leaking at the base', kind: 'job_detail', recorded_as: 'note leak_location' },
        { message: 1, fact: 'a mate said fifty quid', kind: 'price_talk', recorded_as: '' },
        { message: 3, fact: 'mixer', kind: 'job_detail', recorded_as: 'field tap_type' },
      ],
      fields: { tap_type: said('mixer', 3) },
      terms: [{ fact: 'leak_location', ...said('base', 1) }],
    });
    expect(unrecorded(out).map((s) => s.fact)).toEqual(['not urgent']);
  });

  it('puts the unrecorded fact back to the model once and records its corrected answer', async () => {
    const first = extraction({
      statements: [{ message: 1, fact: 'not urgent', kind: 'job_detail', recorded_as: 'urgent' }],
      fields: {
        postcode: said('NG9 2AB', 1),
        job_type: said('repair leaking tap', 1),
        tap_type: null,
        under_sink_access: null,
      },
    });
    const users: string[] = [];
    const client = new FakeModelClient({
      specialist: ({ user, n }) => {
        users.push(user);
        return n === 1 ? first : { ...first, flags: [{ fact: 'urgent', ...said(false, 1) }] };
      },
    });
    const result = await extractBrief({
      leadCase: tapCase(),
      client,
      ports: { knowledge: () => [] },
      context,
    });
    expect(result.error).toBeNull();
    expect(result.calls).toHaveLength(2);
    expect(users[1]).toMatch(/Self-check: .*\n- message 1: "not urgent" \(recorded_as urgent\)/);
    expect(result.gaps).toEqual([]);
    expect(result.args?.typed_notes).toEqual([
      { fact: 'urgent', value: false, confidence: 0.95, evidence_message: 1 },
    ]);
  });

  it('records what it has when the repair still leaves a gap, and names the gap', async () => {
    const out = extraction({
      statements: [{ message: 1, fact: 'not urgent', kind: 'job_detail', recorded_as: 'urgent' }],
      fields: { postcode: said('NG9 2AB', 1), job_type: null, tap_type: null, under_sink_access: null },
    });
    const client = new FakeModelClient({ specialist: () => out });
    const result = await extractBrief({
      leadCase: tapCase(),
      client,
      ports: { knowledge: () => [] },
      context,
    });
    expect(result.calls).toHaveLength(2);
    expect(result.args?.fields.map((f) => f.key)).toEqual(['postcode']);
    expect(result.gaps).toEqual(['message 1: "not urgent" is not recorded as urgent']);
  });
});

describe('reading the thread', () => {
  it('extracts customer preferences when no job category fits', async () => {
    const picture = [
      {
        dimension: 'detail' as const,
        value: 'concise',
        quote: 'keep it short',
        basis: 'said' as const,
        polarity: 'asserted' as const,
        speaker: 'customer' as const,
        message: 1,
      },
    ];
    const client = new FakeModelClient({
      specialist: ({ user }) =>
        user.startsWith('Choose the job category') ? { category: null, picture } : extraction({ picture }),
    });
    const result = await extractBrief({
      leadCase: tapCase({
        brief: { category: null, fields: {}, questions: [] },
        thread: thread(['customer', 'Please keep it short.']),
      }),
      client,
      ports: { knowledge: () => [] },
      context,
    });
    expect(result.error).toBeNull();
    expect(result.picture).toEqual(picture);
    expect(result.calls).toHaveLength(1);
  });

  it('chooses the category first when the brief has none, then types the fields by it', async () => {
    const client = new FakeModelClient({
      specialist: ({ n }) =>
        n === 1
          ? { category: 'tap_replacement' }
          : extraction({
              fields: {
                postcode: said('NG9 2AB', 1),
                job_type: said('repair leaking tap', 1),
                tap_type: null,
                under_sink_access: null,
              },
            }),
    });
    const c = tapCase({ brief: { category: null, fields: {}, questions: [] } });
    const result = await extractBrief({ leadCase: c, client, ports: { knowledge: () => [] }, context });
    expect(result.args?.category).toBe('tap_replacement');
    expect(client.calls.map((call) => call.effort)).toEqual(['low', 'medium']);
  });

  it('reads a photo from the description the thread carries, and one with none as not described', async () => {
    let seen = '';
    const client = new FakeModelClient({
      specialist: ({ user }) => {
        seen = user;
        return extraction({
          fields: {
            postcode: null,
            job_type: null,
            tap_type: { value: 'mixer', basis: 'photo', message: 1 },
            under_sink_access: null,
          },
        });
      },
    });
    const c = tapCase({
      thread: [
        {
          n: 1,
          from: 'customer',
          text: 'This tap',
          at: null,
          media: [
            { id: 'media:tap', kind: 'image', description: 'A single-lever mixer tap' },
            { id: 'media:sink', kind: 'image', description: null },
          ],
        },
      ],
    });
    const result = await extractBrief({ leadCase: c, client, ports: { knowledge: () => [] }, context });
    expect(seen).toMatch(/image media:tap: A single-lever mixer tap; image media:sink: not described/);
    expect(result.args?.fields).toEqual([
      { key: 'tap_type', value: 'mixer', confidence: BASIS_CONFIDENCE.photo, evidence_message: 1 },
    ]);
  });

  it('records nothing and says why when the model fails', async () => {
    const client = new FakeModelClient({ specialist: () => ({ error: 'overloaded' }) });
    const result = await extractBrief({
      leadCase: tapCase(),
      client,
      ports: { knowledge: () => [] },
      context,
    });
    expect(result).toMatchObject({ args: null, error: 'overloaded' });
    expect(result.calls).toHaveLength(1);
  });
});

describe('when the extraction runs', () => {
  const mounted = configFor('chat_scoping').tools;

  it('runs on an inbound scoping turn whose last message is evidence', () => {
    expect(extractionDue(tapCase(), mounted, 'inbound', false)).toBe(true);
    expect(extractionDue(tapCase(), configFor('ready').tools, 'inbound', false)).toBe(true);
  });

  it('never on a nudge, an escalated turn, a state without update_brief, or after the desk spoke last', () => {
    expect(extractionDue(tapCase(), mounted, 'nudge', false)).toBe(false);
    expect(extractionDue(tapCase(), mounted, 'inbound', true)).toBe(false);
    expect(extractionDue(tapCase(), configFor('quoted').tools, 'inbound', false)).toBe(false);
    const deskLast = tapCase({ thread: thread(['customer', 'Tap drips'], ['agent', 'Thanks']) });
    expect(extractionDue(deskLast, mounted, 'inbound', false)).toBe(false);
  });
});

describe('the extraction in the turn', () => {
  const finalAnswer = { final: { rationale: 'Asked about access.', outcome: 'replied', declined: false } };

  it.each([
    [2, 'budget'],
    [3, 'answered'],
  ] as const)('records the brief after the loop with budget %s', async (toolBudget, exit) => {
    const c = tapCase();
    const client = new FakeModelClient({
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? finalAnswer
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'tap_replacement',
                    fields: [
                      {
                        key: 'under_sink_access',
                        value: 'clear access',
                        confidence: 0.8,
                        evidence_message: 3,
                      },
                    ],
                  },
                },
                { name: 'send_message', input: { text: 'Thanks, that helps.', template: null } },
              ],
            },
      specialist: () =>
        extraction({
          fields: {
            postcode: said('NG9 2AB', 1),
            job_type: said('repair leaking tap', 1),
            tap_type: said('mixer', 3),
            under_sink_access: said(true, 3),
          },
          flags: [{ fact: 'urgent', ...said(false, 1) }],
        }),
    });
    const result = await runLeadTurn({
      leadCase: c,
      config: { ...configFor('chat_scoping'), toolBudget },
      trigger: 'inbound',
      ports: { knowledge: () => [] },
      client,
      context,
      now: new Date('2026-10-20T10:00:00Z'),
    });
    expect(result.exit).toBe(exit);
    expect(result.toolCalls.map((call) => [call.name, call.refused ?? 'ran'])).toEqual([
      ['update_brief', 'ran'],
      ['send_message', 'ran'],
      ['update_brief', 'ran'],
    ]);
    expect(result.calls.map((call) => call.role)).toEqual(['lead', 'lead', 'specialist']);
    expect(c.brief.fields.under_sink_access).toEqual({ value: true, confidence: 0.95, evidence: 3 });
    expect(c.brief.notes?.urgent).toEqual({ value: false, confidence: 0.95, evidence: 1 });
    expect(result.decisions.map((d) => d.action)).toEqual([
      'update_brief',
      'send_message',
      'update_brief',
      'turn.replied',
    ]);
  });

  it.each(['hedged', 'said'] as const)('rechecks staged readiness after a %s extraction', async (basis) => {
    const c = leadCase({
      thread: thread(['customer', 'Put up about three shelves. NG9 2AB']),
      brief: { category: 'shelving', fields: {}, questions: [] },
    });
    const client = new FakeModelClient({
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? finalAnswer
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'shelving',
                    fields: [
                      { key: 'job_type', value: 'put up shelves', confidence: 0.95, evidence_message: 1 },
                      { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                      { key: 'shelf_count', value: 3, confidence: 0.9, evidence_message: 1 },
                    ],
                  },
                },
                { name: 'transition', input: { to_stage: 'ready' } },
              ],
            },
      specialist: () =>
        extraction({
          fields: {
            postcode: null,
            job_type: null,
            shelf_count: { value: 3, basis, message: 1 },
            wall_type: null,
            customer_supplies_shelves: null,
          },
        }),
    });
    const result = await runLeadTurn({
      leadCase: c,
      config: configFor('chat_scoping'),
      trigger: 'inbound',
      ports: {
        knowledge: () => [],
        gate: (brief) => ({
          pass: (brief.fields.shelf_count?.confidence ?? 0) >= 0.8,
          missing: (brief.fields.shelf_count?.confidence ?? 0) >= 0.8 ? [] : ['shelf_count'],
        }),
      },
      client,
      context,
      now: new Date('2026-10-20T10:00:00Z'),
    });
    expect(result.exit).toBe('answered');
    const transition = result.toolCalls.find((call) => call.name === 'transition');
    expect(transition).toBeDefined();
    if (basis === 'hedged') {
      expect(transition?.refused).toContain('shelf_count');
      expect(transition?.result).toBeNull();
      expect(result.effects.some((effect) => effect.kind === 'transition')).toBe(false);
      expect(result.decisions.some((decision) => decision.action === 'transition.ready')).toBe(false);
    } else {
      expect(transition?.refused).toBeUndefined();
      expect(result.effects).toContainEqual({ kind: 'transition', to: 'ready', autonomy: 'auto' });
      expect(result.decisions.some((decision) => decision.action === 'transition.ready')).toBe(true);
    }
  });

  // The sweep rerun (26 Oct 2026): the pass read the customer's guess back over the loop's
  // not_known, took back the move to ready, and the reply promised a quote that never came.
  it("keeps a field the loop recorded as not known over the pass's reading of their guess", async () => {
    const c = leadCase({
      thread: thread([
        'customer',
        'Three shelves please, the wall is plasterboard I reckon, not sure. NG9 2AB',
      ]),
      brief: { category: 'shelving', fields: {}, questions: [] },
    });
    const client = new FakeModelClient({
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? finalAnswer
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'shelving',
                    fields: [
                      { key: 'job_type', value: 'put up shelves', confidence: 0.95, evidence_message: 1 },
                      { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                      { key: 'wall_type', value: 'not_known', confidence: 0.9, evidence_message: 1 },
                    ],
                  },
                },
                { name: 'transition', input: { to_stage: 'ready' } },
              ],
            },
      specialist: () =>
        extraction({
          fields: {
            postcode: null,
            job_type: null,
            shelf_count: null,
            wall_type: { value: 'plasterboard', basis: 'hedged', message: 1 },
            customer_supplies_shelves: null,
          },
        }),
    });
    const result = await runLeadTurn({
      leadCase: c,
      config: configFor('chat_scoping'),
      trigger: 'inbound',
      ports: {
        knowledge: () => [],
        gate: (brief) => ({
          pass: brief.fields.wall_type?.value === 'not_known',
          missing: brief.fields.wall_type?.value === 'not_known' ? [] : ['wall_type'],
        }),
      },
      client,
      context,
      now: new Date('2026-10-20T10:00:00Z'),
    });
    expect(result.toolCalls.find((call) => call.name === 'transition')?.refused).toBeUndefined();
    expect(result.effects).toContainEqual({ kind: 'transition', to: 'ready', autonomy: 'auto' });
  });

  it('records nothing on a turn that escalated: the extraction read before the loop is set aside', async () => {
    const c = tapCase({ thread: thread(['customer', 'I want to complain about the unfinished work']) });
    const client = new FakeModelClient({
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? finalAnswer
          : {
              tools: [
                {
                  name: 'escalate',
                  input: { target: 'ben', reason: 'complaint', note: 'unfinished work complaint' },
                },
                {
                  name: 'send_message',
                  input: { text: 'Ben will review your complaint.', template: null },
                },
              ],
            },
      specialist: () => extraction(),
    });
    const result = await runLeadTurn({
      leadCase: c,
      config: configFor('chat_scoping'),
      trigger: 'inbound',
      ports: { knowledge: () => [], escalate: async () => ({ ok: true }) },
      client,
      context,
      now: new Date('2026-10-20T10:00:00Z'),
    });
    expect(result.toolCalls.map((call) => call.name)).toEqual(['escalate', 'send_message']);
    expect(result.effects.map((effect) => effect.kind)).toEqual(['escalate', 'reply']);
    // The pass ran before the loop, and its call is on the turn's record for its cost.
    expect(result.calls.map((call) => call.role)).toEqual(['lead', 'lead', 'specialist']);
  });
});

describe("the customer's situation, for the case's customer context", () => {
  const landlordCase = () =>
    leadCase({
      thread: thread(
        ['customer', 'Hi, my tenant says the bathroom fan has stopped working. NG7 1AA'],
        ['agent', 'Could you send a quick video of it?'],
        ['customer', "I'm not there, I'll get her to send one"],
      ),
      brief: { category: 'odd_jobs', fields: {}, questions: [] },
    });

  it('is read beside the brief, and an answer scripted without it still parses', () => {
    const schema = extractionSchema('odd_jobs');
    expect(schema.parse(extraction()).context).toEqual([]);
    const out = schema.parse(
      extraction({
        context: [{ kind: 'says_lets_property', quote: 'my tenant says', basis: 'said', message: 1 }],
      }),
    );
    expect(out.context).toHaveLength(1);
    expect(
      schema.safeParse(
        extraction({ context: [{ kind: 'age', quote: '82', basis: 'said', message: 1 }] as never }),
      ).success,
    ).toBe(false);
  });

  it("keeps the customer's words with the confidence of their basis, and nothing the desk or a photo said", () => {
    const { context, left } = contextArgs(
      extraction({
        context: [
          { kind: 'says_lets_property', quote: 'my tenant says', basis: 'said', message: 1 },
          {
            kind: 'says_tenant_will_give_access',
            quote: "I'll get her to send one",
            basis: 'hedged',
            message: 3,
          },
          { kind: 'says_wont_be_there', quote: 'send a quick video', basis: 'said', message: 2 },
          { kind: 'says_wont_be_there', quote: "I'm not there", basis: 'photo', message: 3 },
        ],
      }),
      landlordCase(),
    );
    expect(context).toEqual([
      {
        kind: 'says_lets_property',
        quote: 'my tenant says',
        confidence: BASIS_CONFIDENCE.said,
        evidence_message: 1,
      },
      {
        kind: 'says_tenant_will_give_access',
        quote: "I'll get her to send one",
        confidence: BASIS_CONFIDENCE.hedged,
        evidence_message: 3,
      },
    ]);
    expect(left).toHaveLength(2);
  });

  it.each([true, false])(
    'hands on the context read even with no new brief (signals: %s)',
    async (hasSignals) => {
      const c = landlordCase();
      const client = new FakeModelClient({
        lead: ({ messages }) =>
          messages?.at(-1)?.role === 'tool_results'
            ? { final: { rationale: 'Thanked them.', outcome: 'replied', declined: false } }
            : { tools: [{ name: 'send_message', input: { text: 'Thanks, that helps.', template: null } }] },
        specialist: () =>
          extraction({
            context: hasSignals
              ? [{ kind: 'says_lets_property', quote: 'my tenant says', basis: 'said', message: 1 }]
              : [],
          }),
      });
      const read = await extractBrief({ leadCase: c, client, ports: { knowledge: () => [] }, context });
      expect(read.args).toBeNull();
      expect(read.context).toEqual(
        hasSignals
          ? [{ kind: 'says_lets_property', quote: 'my tenant says', confidence: 0.95, evidence_message: 1 }]
          : [],
      );
      const result = await runLeadTurn({
        leadCase: c,
        config: configFor('chat_scoping'),
        trigger: 'inbound',
        ports: { knowledge: () => [] },
        client,
        context,
        now: new Date('2026-10-20T10:00:00Z'),
      });
      expect(result.effects).toContainEqual({
        kind: 'context',
        signals: hasSignals
          ? [{ kind: 'says_lets_property', quote: 'my tenant says', confidence: 0.95, evidence_message: 1 }]
          : [],
      });
    },
  );
});

it.each(['chat_scoping', 'quoted', 'booked', 'category_free'] as const)(
  'validates presentation before the %s reply writer without a second inference pass',
  async (scenario) => {
    const state = scenario === 'category_free' ? 'chat_scoping' : scenario;
    const { PresentationDirectives } = await import('@handy-os/contracts');
    let extracted = 0;
    let validated = false;
    let writerRounds = 0;
    const directives = PresentationDirectives.parse({
      version: 1,
      pictureVersion: 2,
      leadWith: 'scope_certainty',
      detail: 'concise',
      tone: 'plain',
      channel: 'current',
      showProof: [],
      concernAnswers: [],
      payerNote: 'none',
      evidenceIds: ['e-1'],
    });
    const client = new FakeModelClient({
      specialist: () => {
        extracted++;
        const output = extraction({
          picture: [
            {
              dimension: 'detail',
              value: 'concise',
              quote: 'keep it short',
              basis: 'said',
              polarity: 'asserted',
              speaker: 'customer',
              message: 1,
            },
          ],
        });
        return scenario === 'category_free' ? { category: null, picture: output.picture } : output;
      },
      lead: ({ messages }) => {
        expect(validated).toBe(true);
        writerRounds++;
        if (writerRounds > 1)
          return { final: { rationale: 'Asked about the tap.', outcome: 'replied', declined: false } };
        expect(messages?.[0]).toMatchObject({
          role: 'user',
          text: expect.stringContaining('"detail":"concise"'),
        });
        return { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] };
      },
    });
    const c = tapCase({
      state,
      ...(scenario === 'category_free' ? { brief: { category: null, fields: {}, questions: [] } } : {}),
      thread: thread([
        'customer',
        scenario === 'category_free'
          ? 'Please keep it short.'
          : 'Please keep it short. Kitchen tap is dripping.',
      ]),
    });
    const result = await runLeadTurn({
      leadCase: c,
      config: configFor(state),
      trigger: 'inbound',
      ports: {
        knowledge: () => [],
        readPresentation: ({ picture }) => {
          expect(picture).toHaveLength(1);
          validated = true;
          return directives;
        },
      },
      client,
      context,
      now: new Date('2026-11-04T10:00:00Z'),
    });
    expect(result.exit).toBe('answered');
    expect(extracted).toBe(1);
    if (state !== 'chat_scoping')
      expect(result.toolCalls.some((call) => call.name === 'update_brief')).toBe(false);
    expect(result.reply?.text).toBe('Is it a mixer tap?');
  },
);
