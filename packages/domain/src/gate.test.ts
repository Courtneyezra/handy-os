import { describe, expect, it } from 'vitest';
import {
  assumedFields,
  gate,
  gateFieldSlug,
  hiddenDetails,
  listedJobs,
  jobFieldKey,
  questionAbout,
  questionBudgetOf,
  reopenGate,
  requiredFields,
  type GateBriefInput,
  type GateRules,
} from './gate';

const RULES: GateRules = {
  version: 7,
  questionBudget: 5,
  reopenImpacts: ['high'],
  reopenMinConfidence: 0.7,
  categories: [
    {
      id: 'tap_replacement',
      fields: [
        { key: 'job_type', label: 'Which tap', evidence: 'answer', minConfidence: 0.8 },
        { key: 'tap_type', label: 'Mixer or pillar', evidence: 'photo', minConfidence: 0.7 },
        { key: 'under_sink_access', label: 'Access under the sink', evidence: 'answer', minConfidence: 0.7 },
      ],
    },
  ],
};

const tapBrief = (over: Partial<GateBriefInput> = {}): GateBriefInput => ({
  category: 'tap_replacement',
  fields: {
    job_type: { value: 'replace kitchen tap', confidence: 0.9, revision: 1 },
    tap_type: { value: 'mixer', confidence: 0.85, revision: 2 },
    under_sink_access: { value: true, confidence: 0.8, revision: 2 },
  },
  questionsAsked: 2,
  ...over,
});

describe('the gate', () => {
  it('passes when every required field meets its threshold, and names the rules it used', () => {
    expect(gate(RULES, tapBrief())).toEqual({
      verdict: 'pass',
      reason: 'fields_met',
      next: 'quote',
      category: 'tap_replacement',
      taxonomyVersion: 7,
      missing: [],
      questionsRemaining: 3,
      reopened: false,
    });
  });

  // The local messaging bench (23 Oct 2026): "Its just a normal door" was recorded as an internal
  // door at 0.75, which cleared door_type's 0.7 although the taxonomy settles it by a photo.
  it('meets a photo field from words alone only with an explicit answer; a photo meets its threshold', () => {
    const tap = (confidence: number, wordsOnly?: boolean) =>
      gate(
        RULES,
        tapBrief({
          fields: {
            ...tapBrief().fields,
            tap_type: { value: 'mixer', confidence, ...(wordsOnly === undefined ? {} : { wordsOnly }) },
          },
        }),
      );
    expect(tap(0.75, true)).toMatchObject({
      verdict: 'fail',
      missing: [{ key: 'tap_type', evidence: 'photo', minConfidence: 0.7, confidence: 0.75 }],
    });
    expect(tap(0.89, true).verdict).toBe('fail');
    expect(tap(0.9, true).verdict).toBe('pass');
    expect(tap(0.75, false).verdict).toBe('pass');
    // A caller that cannot say how the field was evidenced keeps the threshold as it stands.
    expect(tap(0.75).verdict).toBe('pass');
    // A field settled by an answer is met at its own threshold from words.
    const answered = tapBrief({
      fields: {
        ...tapBrief().fields,
        under_sink_access: { value: true, confidence: 0.75, wordsOnly: true },
      },
    });
    expect(gate(RULES, answered).verdict).toBe('pass');
  });

  // The sweep of 5 Nov 2026 (s013): "think its chipboard", said when we asked, did not meet a photo
  // field's bar for words, so the question was asked again and the case went to Ben with no quote.
  it('takes a photo field the customer answered in words when asked from that answer, however unsure', () => {
    const hedged = (answered?: boolean) =>
      gate(
        RULES,
        tapBrief({
          fields: {
            ...tapBrief().fields,
            tap_type: { value: 'mixer', confidence: 0.6, wordsOnly: true, ...(answered ? { answered } : {}) },
          },
        }),
      );
    expect(hedged().verdict).toBe('fail');
    expect(hedged(true)).toMatchObject({
      verdict: 'pass',
      reason: 'fields_met',
      missing: [],
      fromDescription: [{ key: 'tap_type', evidence: 'photo', minConfidence: 0.7, confidence: 0.6 }],
    });
    // Only a photo field: one settled by an answer keeps its own threshold.
    const access = tapBrief({
      fields: {
        ...tapBrief().fields,
        under_sink_access: { value: true, confidence: 0.5, wordsOnly: true, answered: true },
      },
    });
    expect(gate(RULES, access)).toMatchObject({ verdict: 'fail', missing: [{ key: 'under_sink_access' }] });
    // A reopen asks for fresh evidence, so the earlier answer does not close it.
    const rule = RULES.categories[0]!.fields.find((f) => f.key === 'tap_type')!;
    const reopened = tapBrief({
      fields: {
        ...tapBrief().fields,
        tap_type: { value: 'mixer', confidence: 0.6, wordsOnly: true, answered: true, revision: 1 },
      },
      reopened: { fields: [rule], atRevision: 2 },
    });
    expect(gate(RULES, reopened).verdict).toBe('fail');
  });

  // The local messaging bench (25 Oct 2026): a fence panel case asked once for a photo of the posts,
  // none came, and the case sat unquoted with the photo field the only one missing.
  it('takes a photo field from the description once the photo ask is spent, and names it', () => {
    const fields = { ...tapBrief().fields };
    delete fields.tap_type;
    const tapType = {
      key: 'tap_type',
      label: 'Mixer or pillar',
      evidence: 'photo',
      minConfidence: 0.7,
      confidence: null,
    };
    expect(gate(RULES, tapBrief({ fields })).verdict).toBe('fail');
    expect(gate(RULES, tapBrief({ fields, photoAskSpent: true }))).toMatchObject({
      verdict: 'pass',
      reason: 'fields_met',
      next: 'quote',
      missing: [],
      fromDescription: [tapType],
    });
    // A word-only reading below an explicit answer is taken as described too.
    const read = { ...fields, tap_type: { value: 'mixer', confidence: 0.75, wordsOnly: true } };
    expect(gate(RULES, tapBrief({ fields: read, photoAskSpent: true }))).toMatchObject({
      verdict: 'pass',
      fromDescription: [{ ...tapType, confidence: 0.75 }],
    });
    // A field settled by an answer still has to be asked.
    const unasked = { job_type: fields.job_type! };
    expect(gate(RULES, tapBrief({ fields: unasked, photoAskSpent: true }))).toMatchObject({
      verdict: 'fail',
      next: 'ask',
      missing: [{ key: 'under_sink_access' }],
      fromDescription: [tapType],
    });
    // A photo field already met is not an assumption.
    expect(gate(RULES, tapBrief({ photoAskSpent: true })).fromDescription).toBeUndefined();
  });

  it('fails on a field below its threshold or absent, naming each with the evidence that settles it', () => {
    const result = gate(
      RULES,
      tapBrief({
        fields: {
          job_type: { value: 'replace kitchen tap', confidence: 0.9 },
          tap_type: { value: 'mixer', confidence: 0.4 },
        },
      }),
    );
    expect(result.verdict).toBe('fail');
    expect(result.reason).toBe('fields_missing');
    expect(result.next).toBe('ask');
    expect(result.missing).toEqual([
      { key: 'tap_type', label: 'Mixer or pillar', evidence: 'photo', minConfidence: 0.7, confidence: 0.4 },
      {
        key: 'under_sink_access',
        label: 'Access under the sink',
        evidence: 'answer',
        minConfidence: 0.7,
        confidence: null,
      },
    ]);
  });

  it('treats an empty value as absent, whatever its confidence', () => {
    const brief = tapBrief();
    const result = gate(RULES, {
      ...brief,
      fields: { ...brief.fields, tap_type: { value: '', confidence: 0.99 } },
    });
    expect(result.missing.map((m) => m.key)).toEqual(['tap_type']);
  });

  it('passes on Ben marking the case scoped, whatever the fields (PRD requirement 12)', () => {
    const result = gate(RULES, tapBrief({ fields: {}, benMarkedScoped: true }));
    expect(result).toMatchObject({ verdict: 'pass', reason: 'ben_marked_scoped', next: 'quote' });
  });

  it('starts the question budget at five, and offers a call or a visit once it is spent', () => {
    const incomplete = tapBrief({ fields: {} });
    expect(gate(RULES, { ...incomplete, questionsAsked: 4 })).toMatchObject({
      next: 'ask',
      questionsRemaining: 1,
    });
    for (const asked of [5, 7])
      expect(gate(RULES, { ...incomplete, questionsAsked: asked })).toMatchObject({
        verdict: 'fail',
        reason: 'budget_exhausted',
        next: 'offer_call_or_visit',
        questionsRemaining: 0,
      });
    // A complete brief passes even with the budget spent.
    expect(gate(RULES, tapBrief({ questionsAsked: 5 })).verdict).toBe('pass');
  });

  it('sends a category it does not know to Ben', () => {
    for (const category of ['loft_conversion', null])
      expect(gate(RULES, tapBrief({ category }))).toMatchObject({
        verdict: 'fail',
        reason: 'unknown_category',
        next: 'ben',
      });
  });
});

describe('the gate reopened on the quoter questions', () => {
  const questions = [
    {
      id: 'q1',
      question: 'Is there an isolation valve under the sink?',
      impact: 'high',
      field: 'isolation_valve',
    },
    { id: 'q2', question: 'Mixer or pillar?', impact: 'high', field: 'tap_type' },
    { id: 'q3', question: 'Any preference on finish?', impact: 'low', field: null },
  ];

  it('reopens on high-impact questions only, with only those fields remaining', () => {
    const { brief, reopened, ignored } = reopenGate(RULES, tapBrief(), questions, { revision: 3 });
    expect(reopened.map((r) => r.key)).toEqual(['isolation_valve', 'tap_type']);
    expect(ignored.map((q) => q.id)).toEqual(['q3']);
    // A field the category names keeps its own rule; one it does not becomes an answer.
    expect(reopened[0]).toEqual({
      key: 'isolation_valve',
      label: 'Is there an isolation valve under the sink?',
      evidence: 'answer',
      minConfidence: 0.7,
    });
    expect(reopened[1]).toEqual(RULES.categories[0]!.fields[1]);

    const result = gate(RULES, brief);
    expect(result).toMatchObject({ verdict: 'fail', reason: 'fields_missing', next: 'ask', reopened: true });
    // tap_type was on the brief at confidence, but before the reopen: it must be asked again.
    expect(result.missing.map((m) => [m.key, m.confidence])).toEqual([
      ['isolation_valve', null],
      ['tap_type', null],
    ]);
  });

  // The sweep rerun (26 Oct 2026): a field the customer said they could not tell is the quote's
  // assumption, confirmed on arrival; asking it again promised a quote that was never drafted.
  it('never reopens a field the customer could not answer in our terms', () => {
    for (const value of ['not_known', 'other']) {
      const brief = tapBrief({
        fields: { ...tapBrief().fields, tap_type: { value, confidence: 0.9, revision: 2 } },
      });
      const { reopened, ignored } = reopenGate(RULES, brief, questions, { revision: 3 });
      expect(
        reopened.map((r) => r.key),
        value,
      ).toEqual(['isolation_valve']);
      expect(
        ignored.map((q) => q.id),
        value,
      ).toEqual(['q3', 'q2']);
    }
  });

  it('passes again once the reopened fields are answered after the reopen, and asks for nothing else', () => {
    const { brief } = reopenGate(RULES, tapBrief(), questions, { revision: 3 });
    const answered: GateBriefInput = {
      ...brief,
      fields: {
        ...brief.fields,
        isolation_valve: { value: true, confidence: 0.9, revision: 4 },
        tap_type: { value: 'pillar', confidence: 0.9, revision: 4 },
        // A category field the reopen did not name may drop without failing the gate.
        under_sink_access: { value: true, confidence: 0.1, revision: 4 },
      },
      questionsAsked: brief.questionsAsked + 1,
    };
    expect(gate(RULES, answered)).toMatchObject({ verdict: 'pass', reason: 'fields_met', reopened: true });
  });

  it('asks a reopened photo field afresh, whatever photo ask came before', () => {
    const { brief } = reopenGate(RULES, tapBrief(), questions, { revision: 3 });
    const result = gate(RULES, { ...brief, photoAskSpent: true });
    expect(result.missing.map((m) => m.key)).toEqual(['isolation_valve', 'tap_type']);
    expect(result.fromDescription).toBeUndefined();
  });

  it('keeps the remaining case budget across repeated reopens', () => {
    const { brief } = reopenGate(RULES, tapBrief({ questionsAsked: 5 }), questions, { revision: 3 });
    expect(gate(RULES, brief)).toMatchObject({ next: 'offer_call_or_visit', questionsRemaining: 0 });
    const again = reopenGate(RULES, brief, questions, { revision: 4 }).brief;
    expect(gate(RULES, again)).toMatchObject({ next: 'offer_call_or_visit', questionsRemaining: 0 });
    const remaining = reopenGate(RULES, tapBrief({ questionsAsked: 2 }), questions, { revision: 3 }).brief;
    expect(gate(RULES, remaining)).toMatchObject({ next: 'ask', questionsRemaining: 3 });
    expect(gate(RULES, { ...brief, questionsAsked: 10 })).toMatchObject({
      reason: 'budget_exhausted',
      next: 'offer_call_or_visit',
    });
  });

  it('clears Ben’s mark, and changes nothing when no question reaches the reopen impact', () => {
    const marked = tapBrief({ benMarkedScoped: true });
    const { brief } = reopenGate(RULES, marked, questions, { revision: 3 });
    expect(brief.benMarkedScoped).toBe(false);
    expect(gate(RULES, brief).verdict).toBe('fail');

    const low = reopenGate(RULES, marked, [questions[2]!], { revision: 3 });
    expect(low.brief).toBe(marked);
    expect(low.reopened).toEqual([]);
  });

  it('keys a field named in words as a slug, and a field the category names by its own rule', () => {
    // The captain's bench, 23 Oct 2026: the quote agent named a line where a field belongs.
    const { reopened } = reopenGate(
      RULES,
      tapBrief(),
      [
        { id: 'q1', question: 'Are the doors pre-hung?', impact: 'high', field: 'Fit three internal doors' },
        { id: 'q2', question: 'Mixer or pillar?', impact: 'high', field: ' Tap Type ' },
        { id: 'q3', question: 'How many?', impact: 'high', field: '3 doors' },
        { id: 'q4', question: 'Which wall?', impact: 'high', field: '  ' },
      ],
      { revision: 3 },
    );
    expect(reopened.map((r) => r.key)).toEqual([
      'fit_three_internal_doors',
      'tap_type',
      'open_question_q3',
      'open_question_q4',
    ]);
    expect(reopened[1]).toEqual(RULES.categories[0]!.fields[1]);
    expect(gateFieldSlug('Fit three internal doors, each with a handle and a lock fitted')).toBe(
      'fit_three_internal_doors_each_with_a_han',
    );
  });

  it("never reopens a question under the name of the brief's own notes", () => {
    // The sweep, 27 Oct 2026 (s036): a reopened `detail` refused every later free-form note.
    const { reopened } = reopenGate(
      RULES,
      tapBrief(),
      [
        { id: 'q1', question: 'Is the alcove wall plasterboard?', impact: 'high', field: 'detail' },
        { id: 'q2', question: 'Which address?', impact: 'high', field: 'Service address' },
      ],
      { revision: 3 },
    );
    expect(reopened.map((r) => r.key)).toEqual(['open_question_q1', 'open_question_q2']);
  });

  it.each([false, true])('keeps colliding questions distinct with an earlier reopen: %s', (earlier) => {
    const bedroom = {
      id: 'q1',
      question: 'What size are the bedroom doors?',
      impact: 'high',
      field: 'Fit customer supplied internal doors in bedroom',
    };
    const bathroom = {
      id: 'q2',
      question: 'What size are the bathroom doors?',
      impact: 'high',
      field: 'Fit customer supplied internal doors in bathroom',
    };
    const initial = earlier ? reopenGate(RULES, tapBrief(), [bedroom], { revision: 3 }).brief : tapBrief();
    const { brief } = reopenGate(RULES, initial, earlier ? [bathroom] : [bedroom, bathroom], { revision: 4 });
    const fields = brief.reopened!.fields;
    expect(fields.map((f) => f.label)).toEqual([bedroom.question, bathroom.question]);
    expect(new Set(fields.map((f) => f.key)).size).toBe(2);
    expect(fields[1]!.key.endsWith('_q2')).toBe(true);
    for (const field of fields) expect(field.key.length).toBeLessThanOrEqual(40);
    expect(gate(RULES, brief).missing).toHaveLength(2);
    for (const answered of fields) {
      const partial = {
        ...brief,
        fields: {
          ...brief.fields,
          [answered.key]: { value: 'Standard size', confidence: 0.9, revision: 5 },
        },
      };
      expect(gate(RULES, partial)).toMatchObject({ verdict: 'fail' });
      expect(gate(RULES, partial).missing.map((f) => f.key)).toEqual(
        fields.filter((f) => f.key !== answered.key).map((f) => f.key),
      );
    }
    expect(
      gate(RULES, {
        ...brief,
        fields: {
          ...brief.fields,
          ...Object.fromEntries(
            fields.map((f) => [f.key, { value: 'Standard size', confidence: 0.9, revision: 5 }]),
          ),
        },
      }),
    ).toMatchObject({ verdict: 'pass' });
  });

  it('keys a question that names no field by its id, and keeps an unmet field from an earlier reopen', () => {
    const first = reopenGate(RULES, tapBrief(), [questions[0]!], { revision: 3 });
    const second = reopenGate(
      RULES,
      first.brief,
      [{ id: 'Wall-Fixing', question: 'Is the tap wall-mounted?', impact: 'high' }],
      { revision: 5 },
    );
    expect(second.reopened.map((r) => r.key)).toEqual(['open_question_wall_fixing']);
    expect(second.brief.reopened?.fields.map((f) => f.key)).toEqual([
      'isolation_valve',
      'open_question_wall_fixing',
    ]);
  });
});

// The captain's bench, 23 Oct 2026: three doors, two curtain poles and a room to paint on one odd_jobs
// list gated on the list's own two fields, so nothing about the jobs was asked before the postcode.
describe('the gate on a list of jobs', () => {
  const field = (key: string, evidence: 'answer' | 'photo' = 'answer') => ({
    key,
    label: key,
    evidence,
    minConfidence: 0.7,
  });
  const LIST: GateRules = {
    ...RULES,
    categories: [
      {
        id: 'door_fitting',
        jobMatch: '\\bdoors?\\b',
        listFields: ['door_type', 'existing_frames'],
        fields: [field('job_type'), field('door_type', 'photo'), field('existing_frames'), field('supply')],
      },
      {
        id: 'painting',
        jobMatch: '\\bpaint',
        listFields: ['paint_surfaces'],
        fields: [field('job_type'), field('paint_surfaces')],
      },
      {
        id: 'curtain_poles',
        jobMatch: '\\b(?:curtains?|poles?)\\b',
        listFields: ['wall_type'],
        fields: [field('job_type'), field('wall_type', 'photo')],
      },
      {
        id: 'odd_jobs',
        scopeEachJob: true,
        otherJobFields: ['job_details'],
        fields: [field('job_type'), field('customer_supplies_materials'), field('job_details')],
      },
    ],
  };
  const listed = (fields: GateBriefInput['fields']): GateBriefInput => ({
    category: 'odd_jobs',
    fields: {
      job_type: { value: 'fit door; fit curtain pole; paint room; hang picture', confidence: 0.95 },
      customer_supplies_materials: { value: true, confidence: 0.95 },
      ...fields,
    },
    questionsAsked: 2,
  });

  it('names each job with its own kind of work, in the order listed', () => {
    expect(
      listedJobs(LIST, 'odd_jobs', 'fit door; fit curtain pole; paint room; hang picture').map((j) => [
        j.job,
        j.category?.id ?? null,
      ]),
    ).toEqual([
      ['fit door', 'door_fitting'],
      ['fit curtain pole', 'curtain_poles'],
      ['paint room', 'painting'],
      ['hang picture', null],
    ]);
    expect(listedJobs(LIST, 'door_fitting', 'fit door; paint room').map((j) => j.category?.id)).toEqual([
      'door_fitting',
      'painting',
    ]);
    expect(listedJobs(LIST, 'door_fitting', 'fit door')).toEqual([]);
  });

  it('holds a list until every job has what its own kind of work needs', () => {
    const result = gate(LIST, listed({}));
    expect(result.reason).toBe('fields_missing');
    expect(result.missing.map((m) => m.key)).toEqual([
      jobFieldKey('door_type', 'fit door'),
      jobFieldKey('existing_frames', 'fit door'),
      jobFieldKey('wall_type', 'fit curtain pole'),
      jobFieldKey('paint_surfaces', 'paint room'),
      jobFieldKey('job_details', 'hang picture'),
    ]);
    expect(requiredFields(LIST, listed({})).map((f) => f.key)).not.toContain('supply');
    const scoped = listed({
      [jobFieldKey('door_type', 'fit door')]: { value: 'internal pine', confidence: 0.9 },
      [jobFieldKey('existing_frames', 'fit door')]: { value: true, confidence: 0.9 },
      [jobFieldKey('wall_type', 'fit curtain pole')]: { value: 'brick', confidence: 0.8 },
      [jobFieldKey('paint_surfaces', 'paint room')]: { value: 'walls and ceiling', confidence: 0.9 },
    });
    // The picture has no kind of its own, so the list needs its details (the captain, 23 Oct 2026).
    expect(gate(LIST, scoped).missing.map((m) => m.key)).toEqual([
      jobFieldKey('job_details', 'hang picture'),
    ]);
    const detailed = {
      ...scoped,
      fields: {
        ...scoped.fields,
        [jobFieldKey('job_details', 'hang picture')]: { value: 'one small frame', confidence: 0.9 },
      },
    };
    expect(gate(LIST, detailed)).toMatchObject({ verdict: 'pass', reason: 'fields_met' });
    // Every job of a kind of its own: no details asked beside each kind's fields.
    const kinds = {
      ...scoped,
      fields: {
        ...scoped.fields,
        job_type: { value: 'fit door; fit curtain pole; paint room', confidence: 0.95 },
      },
    };
    expect(gate(LIST, kinds)).toMatchObject({ verdict: 'pass', reason: 'fields_met' });
    // A job of no kind of its own needs the list's fields and its details.
    const picture = {
      ...listed({}),
      fields: { ...listed({}).fields, job_type: { value: 'hang picture', confidence: 0.95 } },
    };
    expect(gate(LIST, picture).missing.map((m) => m.key)).toEqual([
      jobFieldKey('job_details', 'hang picture'),
    ]);
  });

  it.each(['other', 'not_known'])('keeps a per-job open field (%s) out of the reopen', (value) => {
    const rules = {
      ...LIST,
      categories: [
        ...LIST.categories,
        { id: 'shelves', jobMatch: 'shelves', listFields: ['wall_type'], fields: [field('wall_type')] },
        { id: 'door', jobMatch: 'door', listFields: ['door_type'], fields: [field('door_type')] },
      ],
    };
    const key = jobFieldKey('wall_type', 'fit shelves');
    const brief = listed({
      job_type: { value: 'fit shelves; fit door', confidence: 1 },
      [key]: { value, confidence: 1 },
    });
    const question = { id: 'wall', field: 'wall_type', question: 'What is the wall type?', impact: 'high' };
    const open = reopenGate(rules, brief, [question], { revision: 2 });
    expect(open.reopened).toEqual([]);
    expect(open.ignored).toEqual([question]);
    const confirmed = reopenGate(
      rules,
      { ...brief, fields: { ...brief.fields, [key]: { value: 'brick', confidence: 1 } } },
      [question],
      { revision: 2 },
    );
    expect(confirmed.reopened.map((rule) => rule.key)).toEqual(['wall_type']);
    const mixed = reopenGate(
      rules,
      {
        ...brief,
        fields: {
          ...brief.fields,
          [jobFieldKey('wall_type', 'fit more shelves')]: { value: 'brick', confidence: 1 },
        },
      },
      [question],
      { revision: 2 },
    );
    expect(mixed.reopened).toHaveLength(1);
  });

  it('keeps evidence separate for jobs sharing a field, including jobs added later', () => {
    const rules = {
      ...LIST,
      categories: [
        ...LIST.categories,
        {
          id: 'shelves',
          jobMatch: 'shelves',
          listFields: ['wall_type'],
          fields: [field('wall_type')],
        },
      ],
    };
    const brief = listed({});
    brief.fields = {
      job_type: { value: 'fit shelves; fit curtain pole', confidence: 1 },
      customer_supplies_materials: { value: true, confidence: 1 },
      [jobFieldKey('wall_type', 'fit shelves')]: { value: 'brick', confidence: 1 },
    };
    expect(gate(rules, brief).missing.map((f) => f.key)).toEqual([
      jobFieldKey('wall_type', 'fit curtain pole'),
    ]);
    brief.fields = {
      ...brief.fields,
      [jobFieldKey('wall_type', 'fit curtain pole')]: { value: 'brick', confidence: 1 },
    };
    expect(gate(rules, brief).verdict).toBe('pass');
    brief.fields = {
      ...brief.fields,
      job_type: { value: 'fit shelves; fit curtain pole; fit more shelves', confidence: 1 },
    };
    expect(gate(rules, brief).missing.map((f) => f.key)).toEqual([
      jobFieldKey('wall_type', 'fit more shelves'),
    ]);
  });

  it('requires separate evidence for repeated identical jobs', () => {
    const brief = listed({
      job_type: { value: 'hang picture; hang picture', confidence: 1 },
      [jobFieldKey('job_details', 'hang picture')]: { value: 'small frame', confidence: 1 },
    });
    expect(gate(LIST, brief).missing.map((f) => f.key)).toEqual([
      jobFieldKey('job_details', 'hang picture', 2),
    ]);
    brief.fields = {
      ...brief.fields,
      [jobFieldKey('job_details', 'hang picture', 2)]: { value: 'large frame', confidence: 1 },
    };
    expect(gate(LIST, brief).verdict).toBe('pass');
  });

  it('gives a list one more question for each job scoped against its own kind of work', () => {
    expect(questionBudgetOf(LIST, listed({}))).toBe(8);
    expect(gate(LIST, listed({})).questionsRemaining).toBe(6);
    expect(questionBudgetOf(RULES, tapBrief())).toBe(5);
  });
});

// The captain, 30 Oct 2026 ("for 4 are these hard coded questions?"): the hidden detail a job's price
// turns on is the taxonomy's optional field, tracked like any other and never holding the quote.
describe('a hidden price detail', () => {
  const valve = {
    key: 'isolation_valve',
    label: 'A working isolation valve',
    evidence: 'answer' as const,
    minConfidence: 0.7,
    optional: true,
    askMatch: '\\bvalve\\b',
  };
  const rules: GateRules = {
    ...RULES,
    categories: [
      {
        ...RULES.categories[0]!,
        jobMatch: '\\btaps?\\b',
        listFields: ['tap_type'],
        fields: [...RULES.categories[0]!.fields, valve],
      },
      {
        id: 'odd_jobs',
        scopeEachJob: true,
        otherJobFields: ['job_details'],
        fields: [
          { key: 'job_type', label: 'The jobs', evidence: 'answer', minConfidence: 0.8 },
          { key: 'job_details', label: 'What each involves', evidence: 'answer', minConfidence: 0.7 },
          { ...valve, whenJob: '\\btoilet\\b' },
        ],
      },
    ],
  };

  it('never holds the gate, and is no required field', () => {
    expect(gate(rules, tapBrief())).toMatchObject({ verdict: 'pass', missing: [] });
    expect(requiredFields(rules, tapBrief()).map((f) => f.key)).not.toContain('isolation_valve');
  });

  it("names each job's own, keyed as the brief records it, and only for the jobs it applies to", () => {
    expect(hiddenDetails(rules, tapBrief())).toEqual([
      { job: 'replace kitchen tap', position: null, fields: [valve] },
    ]);
    const list = {
      category: 'odd_jobs',
      fields: { job_type: { value: 'replace tap; fix toilet flush; hang picture', confidence: 0.9 } },
    };
    expect(
      hiddenDetails(rules, list).map(({ position, fields }) => [position, fields.map((f) => f.key)]),
    ).toEqual([
      [1, [jobFieldKey('isolation_valve', 'replace tap')]],
      [2, [jobFieldKey('isolation_valve', 'fix toilet flush')]],
    ]);
    expect(requiredFields(rules, list).map((f) => f.key)).not.toContain(
      jobFieldKey('isolation_valve', 'fix toilet flush'),
    );
  });
});

// The local messaging bench, 5 Nov 2026 (the captain: "curtains pole windows are mainly solid brick
// as they are on exterior walls so the question wasnt needed", and "why was 2x quotes created?"): a
// curtain pole case passed the gate, the quoter's draft asked what the wall above the windows was,
// the gate reopened on it, the customer was asked, and a second version was drafted from the answer.
describe('a detail the quote assumes', () => {
  const wall = {
    key: 'wall_type',
    label: 'Plasterboard, brick or block above the window',
    evidence: 'answer' as const,
    minConfidence: 0.7,
    optional: true,
    askMatch: '\\bwalls?\\b|\\bplasterboard\\b|\\bbrick\\b',
    assume: 'Assumes solid brick or block wall',
    askWhenSaid: '\\bplasterboard\\b|\\bpartition\\b|\\bstud\\b',
  };
  const rules: GateRules = {
    ...RULES,
    version: 8,
    categories: [
      {
        id: 'curtain_poles',
        jobMatch: '\\bpoles?\\b',
        listFields: [],
        fields: [
          { key: 'job_type', label: 'What is being put up', evidence: 'answer', minConfidence: 0.8 },
          { key: 'pole_count', label: 'How many', evidence: 'answer', minConfidence: 0.8 },
          wall,
        ],
      },
      {
        id: 'odd_jobs',
        scopeEachJob: true,
        fields: [{ key: 'job_type', label: 'The jobs', evidence: 'answer', minConfidence: 0.8 }],
      },
    ],
  };
  const poles = (fields: GateBriefInput['fields'] = {}): GateBriefInput => ({
    category: 'curtain_poles',
    fields: {
      job_type: { value: 'fit curtain poles', confidence: 0.95, revision: 1 },
      pole_count: { value: 3, confidence: 0.95, revision: 1 },
      ...fields,
    },
    questionsAsked: 2,
  });
  // The quoter filed the wall question under `assumptions`, not `wall_type`.
  const asked = [
    {
      id: 'q1',
      question: 'What are the walls above the windows made of?',
      impact: 'high',
      field: 'assumptions',
    },
  ];

  it('passes the gate without the wall, which is never a required field', () => {
    expect(gate(rules, poles())).toMatchObject({ verdict: 'pass', reason: 'fields_met', missing: [] });
    expect(requiredFields(rules, poles()).map((f) => f.key)).toEqual(['job_type', 'pole_count']);
  });

  it('is assumed while the brief does not say, or says not known, and no longer once the customer has said', () => {
    expect(assumedFields(rules, poles())).toEqual([wall]);
    for (const value of ['not_known', 'not known'])
      expect(assumedFields(rules, poles({ wall_type: { value, confidence: 0.9 } }))).toEqual([wall]);
    expect(assumedFields(rules, poles({ wall_type: { value: 'plasterboard', confidence: 0.9 } }))).toEqual(
      [],
    );
    const list = {
      category: 'odd_jobs',
      fields: { job_type: { value: 'fit door; fit curtain pole', confidence: 0.9 } },
    };
    expect(assumedFields(rules, list).map((f) => f.key)).toEqual([
      jobFieldKey('wall_type', 'fit curtain pole'),
    ]);
    expect(requiredFields(rules, list).map((f) => f.key)).toEqual(['job_type']);
  });

  it('knows a quoter’s question about it by the field it names or by its words', () => {
    const fields = assumedFields(rules, poles());
    expect(questionAbout(asked[0]!, fields)).toBe(true);
    expect(questionAbout({ question: 'Solid or hollow?', field: 'wall_type' }, fields)).toBe(true);
    expect(
      questionAbout({ question: 'Do the poles come with brackets?', field: 'assumptions' }, fields),
    ).toBe(false);
  });

  it('preserves a specific unrelated field despite words matching an assumed detail', () => {
    const brief = poles();
    const fields = assumedFields(rules, brief);
    const question = {
      id: 'position',
      question: 'Are the curtain poles being mounted on the wall or ceiling?',
      field: 'mounting_position',
      impact: 'high',
    };
    expect(questionAbout(question, fields)).toBe(false);
    expect(reopenGate(rules, brief, [question], { revision: 3 }).reopened).toHaveLength(1);
    expect(questionAbout({ question: 'Solid or hollow?', field: 'wall_type' }, fields)).toBe(true);
    for (const field of [null, 'assumption', 'assumptions']) {
      const material = { ...question, question: 'What are the walls above the windows made of?', field };
      expect(questionAbout(material, fields)).toBe(true);
      expect(reopenGate(rules, brief, [material], { revision: 3 }).reopened).toEqual([]);
    }
  });

  it('keeps another job’s wall question open on a list', () => {
    const brief = {
      ...poles(),
      category: 'odd_jobs',
      fields: {
        job_type: { value: 'mount TV; fit curtain pole', confidence: 0.95 },
      },
    };
    for (const field of [jobFieldKey('wall_type', 'mount TV'), 'assumptions', 'wall_type']) {
      const question = { id: 'tv', question: 'Is the TV wall plasterboard?', impact: 'high', field };
      expect(questionAbout(question, assumedFields(rules, brief))).toBe(false);
      expect(reopenGate(rules, brief, [question], { revision: 3 }).reopened).toHaveLength(1);
    }
    expect(
      questionAbout(
        { question: 'Is the curtain pole wall brick?', field: 'assumptions' },
        assumedFields(rules, brief),
      ),
    ).toBe(true);
  });

  it.each([
    ['fit curtain poles', 'pole'],
    ['fit curtain pole', 'poles'],
    ['fit blinds', 'blind'],
  ])('attributes singular and plural questions to %s', (job, word) => {
    const matchingRules = {
      ...rules,
      categories: rules.categories.map((c) =>
        c.id === 'curtain_poles' ? { ...c, jobMatch: '\\b(?:poles?|blinds?)\\b' } : c,
      ),
    };
    const brief = {
      ...poles(),
      category: 'odd_jobs',
      fields: { job_type: { value: `${job}; mount TV`, confidence: 0.95 } },
    };
    const question = {
      id: 'wall',
      question: `Is the ${word} wall plasterboard?`,
      field: 'assumptions',
      impact: 'high',
    };
    expect(questionAbout(question, assumedFields(matchingRules, brief))).toBe(true);
    expect(reopenGate(matchingRules, brief, [question], { revision: 3 }).reopened).toEqual([]);
  });

  it('never reopens the gate on a quoter’s question about it, so the first draft stands', () => {
    const { brief, reopened, ignored } = reopenGate(rules, poles(), asked, { revision: 3 });
    expect(reopened).toEqual([]);
    expect(ignored).toEqual(asked);
    expect(brief.reopened ?? null).toBeNull();
  });

  it('still reopens on a question about anything else, and on the wall once the customer has named it', () => {
    const brackets = [{ id: 'q2', question: 'Is the ceiling a vaulted one?', impact: 'high', field: null }];
    expect(reopenGate(rules, poles(), brackets, { revision: 3 }).reopened).toHaveLength(1);
    const named = poles({ wall_type: { value: 'plasterboard', confidence: 0.9, revision: 2 } });
    expect(reopenGate(rules, named, asked, { revision: 3 }).reopened).toHaveLength(1);
  });
});
