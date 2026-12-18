import { GATE_TAXONOMY } from '@handy-os/contracts';
import { briefArgs, extractionSchema, type BriefExtraction } from './extract';
import { gate, jobFieldKey } from '@handy-os/domain';
import { expect, it } from 'vitest';
import {
  appendTurn,
  customerVisibleFacts,
  recordFact,
  recordWritingStyle,
  reopenAnswers,
  reopenCaseGate,
} from '@handy-os/desk';
import { customerSays, openConversation } from '@handy-os/desk/testing';
import { questionAfterPostcode, runLeadTool } from '../tools/lead';
import { NOT_KNOWN } from '../tools/lead/tools';
import { leadCase, toolContext } from '../tools/lead/test-case';
import {
  assumedFieldAssumptions,
  assumedFieldsOf,
  fromDescriptionAssumptions,
  leadBriefOf,
  leadCaseOf,
  leadThreadOf,
  recordLeadBrief,
} from './desk-case';

it('persists field and note values, confidence and source through the case record', () => {
  const { file, turn } = openConversation({ text: 'Two shelves in the study, NG9 2AB' });
  const { messages, byTurn } = leadThreadOf(file);
  expect(
    recordLeadBrief(
      file,
      {
        category: 'shelving',
        fields: {
          shelf_count: { value: '2', confidence: 0.85, evidence: 1 },
          postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
        },
        notes: { room: { value: 'study', confidence: 0.9, evidence: 1 } },
      },
      messages,
      () => turn.id,
      {},
    ),
  ).toEqual([]);
  const brief = leadBriefOf(file, byTurn);
  expect(brief.fields).toEqual({
    shelf_count: { value: '2', confidence: 0.85, evidence: 1 },
    postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
  });
  expect(brief.notes).toEqual({ room: { value: 'study', confidence: 0.9, evidence: 1 } });
  expect(brief.category).toBe('shelving');
});

it('keeps a recorded locality as a note rather than inventing a postcode', () => {
  const { file, turn } = openConversation({ text: 'I am in Gedling' });
  recordFact(file, {
    key: 'location',
    value: 'Gedling',
    source: { kind: 'thread', turnId: turn.id },
    by: 'agent:lead',
    confidence: 0.9,
  });
  const brief = leadBriefOf(file, leadThreadOf(file).byTurn);
  expect(brief.fields).not.toHaveProperty('postcode');
  expect(brief.notes?.location).toMatchObject({ value: 'Gedling', evidence: 1 });
});

it('keeps structured address and timeframe contracts through a mixed brief update', async () => {
  const { file, turn } = openConversation({
    text: 'Replace my mixer at 24 Fiction Lane, Nottingham NG1 1AA, next couple of weeks',
  });
  const { messages, byTurn } = leadThreadOf(file);
  const ctx = toolContext(leadCase({ thread: messages }));
  const fact = (value: unknown) => ({ value, confidence: 0.9, evidence_message: 1 });
  const address = JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' });
  const timeframe = JSON.stringify({
    urgency: 'next_two_weeks',
    byDate: null,
    label: 'Next couple of weeks',
  });
  const result = await runLeadTool(
    'update_brief',
    {
      category: 'tap_replacement',
      fields: { postcode: fact('NG1 1AA'), tap_type: fact('mixer'), unsupported: null },
      service_address: fact(JSON.parse(address)),
      customer_timeframe: fact(JSON.parse(timeframe)),
      notes: 'Customer supplies the tap',
    },
    ctx.config.tools,
    ctx,
  );
  expect(result.refused).toBeUndefined();
  expect(result.result).toMatchObject({ dropped_count: 0 });
  for (const effect of ctx.effects) {
    if (effect.kind === 'brief')
      expect(recordLeadBrief(file, effect, messages, () => turn.id, {})).toEqual([]);
  }
  const facts = customerVisibleFacts(file);
  expect(facts.findLast((f) => f.key === 'service_address')?.value).toBe(address);
  expect(facts.findLast((f) => f.key === 'customer_timeframe')?.value).toBe(timeframe);
  expect(
    facts.some((f) => f.key === 'brief_note:service_address' || f.key === 'brief_note:customer_timeframe'),
  ).toBe(false);
  const read = leadBriefOf(file, byTurn);
  expect(read.fields.postcode?.value).toBe('NG1 1AA');
  expect(read.fields.tap_type?.value).toBe('mixer');
  expect(read.fields).not.toHaveProperty('service_address');
  expect(read.notes?.service_address?.value).toBe(address);
  expect(read.notes?.customer_timeframe?.value).toBe(timeframe);
});

it.each(['service_address', 'customer_timeframe'])('refuses malformed %s at persistence', (key) => {
  const { file, turn } = openConversation({ text: 'Details for the job' });
  const { messages } = leadThreadOf(file);
  const result = recordLeadBrief(
    file,
    {
      category: null,
      fields: {},
      notes: {
        [key]: { value: 'unstructured words', confidence: 0.9, evidence: 1 },
      },
    },
    messages,
    () => turn.id,
    {},
  );
  expect(result).toEqual([`${key}: invalid structured fact`]);
  expect(customerVisibleFacts(file).some((f) => f.key === key)).toBe(false);
});

it('preserves typed boolean and numeric note values and confidence through persistence', async () => {
  const { file, turn } = openConversation({ text: 'Not urgent; one door' });
  const { messages, byTurn } = leadThreadOf(file);
  const ctx = toolContext(leadCase({ thread: messages }));
  expect(
    (
      await runLeadTool(
        'update_brief',
        {
          category: 'door_repair',
          fields: {},
          typed_notes: [
            { fact: 'urgent', value: false, confidence: 0.85, evidence_message: 1 },
            { fact: 'door_count', value: 1, confidence: 0.75, evidence_message: 1 },
          ],
        },
        ctx.config.tools,
        ctx,
      )
    ).refused,
  ).toBeUndefined();
  for (const effect of ctx.effects)
    if (effect.kind === 'brief')
      expect(recordLeadBrief(file, effect, messages, () => turn.id, {})).toEqual([]);
  const brief = leadBriefOf(file, byTurn);
  expect(brief.notes?.urgent).toEqual({ value: false, confidence: 0.85, evidence: 1 });
  expect(brief.notes?.door_count).toEqual({ value: 1, confidence: 0.75, evidence: 1 });
});

it.each([
  ['location', 'NG9 2AB', 'postcode', true],
  ['brief_note:postcode', 'NG9 2AB', 'postcode', true],
  ['postcode', 'NG9 2AB', 'postcode', true],
  ['brief_note:isolation_valve', 'yes', 'isolation_valve', true],
  ['location', 'Gedling', 'postcode', false],
] as const)('extracts reopened %s answers as the brief reads them', (key, value, field, matches) => {
  const { file, turn } = openConversation({ text: 'Please quote for the job' });
  expect(
    reopenCaseGate(file, {
      versionId: 'held-draft',
      fields: [{ key: field, label: 'Please confirm the detail', evidence: 'answer', minConfidence: 0.7 }],
    }).ok,
  ).toBe(true);
  const answer = { ...turn, id: 'fresh-answer', body: value };
  expect(appendTurn(file, answer).ok).toBe(true);
  expect(
    recordFact(file, {
      key,
      value,
      source: { kind: 'thread', turnId: answer.id },
      by: 'agent:lead',
      confidence: 0.9,
    }).ok,
  ).toBe(true);
  const brief = leadBriefOf(file, leadThreadOf(file).byTurn);
  expect(brief.fields[field]?.value === value).toBe(matches);
  expect(reopenAnswers(file)).toEqual(
    matches ? [{ question: 'Please confirm the detail', answer: value }] : [],
  );
});

// The captain's bench, 23 Oct 2026: on a list each job is scoped from its own kind of work, so its
// fields are read back as fields on the next turn, where the gate looks for them.
it("reads a list's per-job fields back as fields, and a value the taxonomy does not list as a note", () => {
  const { file, turn } = openConversation({ text: '3 internal doors to fit and a room to paint, NG7 4DU' });
  const { messages, byTurn } = leadThreadOf(file);
  recordLeadBrief(
    file,
    {
      category: 'odd_jobs',
      fields: {
        job_type: { value: 'fit door; paint room', confidence: 0.95, evidence: 1 },
        [jobFieldKey('door_type', 'fit door')]: { value: 'internal', confidence: 0.9, evidence: 1 },
        [jobFieldKey('door_count', 'fit door')]: { value: 3, confidence: 0.9, evidence: 1 },
      },
      notes: { wall_type: { value: 'wallpaper', confidence: 0.9, evidence: 1 } },
    },
    messages,
    () => turn.id,
    {},
  );
  const brief = leadBriefOf(file, byTurn);
  expect(brief.fields[jobFieldKey('door_type', 'fit door')]).toMatchObject({ value: 'internal' });
  expect(brief.fields[jobFieldKey('door_count', 'fit door')]).toMatchObject({ value: '3' });
  expect(brief.fields).not.toHaveProperty('wall_type');
  expect(brief.notes?.wall_type).toMatchObject({ value: 'wallpaper' });
});

it('does not revive ambiguous required or optional evidence after list edits are persisted', () => {
  const { file, turn } = openConversation({ text: 'Keep only the second set of shelves' });
  const { messages, byTurn } = leadThreadOf(file);
  const fact = (value: string | number | boolean) => ({ value, confidence: 1, evidence: 1 });
  const since = file.facts.length;
  const write = (fields: Record<string, ReturnType<typeof fact>>) => {
    expect(
      recordLeadBrief(file, { category: 'odd_jobs', fields }, messages, () => turn.id, {}, since),
    ).toEqual([]);
    return leadBriefOf(file, byTurn);
  };
  const wall = jobFieldKey('wall_type', 'fit shelves');
  const count = jobFieldKey('shelf_count', 'fit shelves');
  write({ job_type: fact('fit shelves; fit shelves'), [wall]: fact('brick'), [count]: fact(3) });
  const reduced = write({ job_type: fact('fit shelves') });
  expect(reduced.fields[wall]).toBeUndefined();
  expect(reduced.fields[count]).toBeUndefined();
  expect(reduced.notes?.[wall]).toBeUndefined();
  const restored = write({ job_type: fact('fit shelves; fit shelves') });
  expect(restored.fields[wall]).toBeUndefined();
  expect(restored.fields[count]).toBeUndefined();
  const refreshed = write({ [wall]: fact('plasterboard'), job_type: fact('fit shelves'), [count]: fact(2) });
  expect(refreshed.fields[wall]?.value).toBe('plasterboard');
  expect(refreshed.fields[count]?.value).toBe('2');
});

it('requires both same-category TVs through recording, extraction, read-back and readiness', async () => {
  const { file, turn } = openConversation({
    text: 'Mount two TVs, one brick wall and one plasterboard wall',
  });
  const { messages, byTurn } = leadThreadOf(file);
  expect(
    recordLeadBrief(
      file,
      {
        category: 'tv_mounting',
        fields: {
          job_type: { value: 'mount tv', confidence: 1, evidence: 1 },
          tv_size_in: { value: 55, confidence: 1, evidence: 1 },
          wall_type: { value: 'brick', confidence: 1, evidence: 1 },
          bracket_supplied: { value: true, confidence: 1, evidence: 1 },
          cable_concealment: { value: false, confidence: 1, evidence: 1 },
        },
      },
      messages,
      () => turn.id,
      {},
    ),
  ).toEqual([]);
  const c = leadCase({ thread: messages, brief: leadBriefOf(file, byTurn) });
  const ctx = toolContext(c, {
    ports: {
      knowledge: () => [],
      gate: (brief, lc) => {
        const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: lc.questionsAsked });
        return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
      },
    },
  });
  const fact = (key: string, value: string | number | boolean, job = 0) => ({
    key,
    value,
    job,
    confidence: 1,
    evidence_message: 1,
  });
  const jobs = 'mount tv; mount tv';
  const first = await runLeadTool(
    'update_brief',
    {
      category: 'tv_mounting',
      fields: [
        fact('job_type', jobs),
        fact('customer_supplies_materials', true),
        fact('postcode', 'NG9 2AB'),
        fact('tv_size_in', 55, 1),
        fact('wall_type', 'brick', 1),
        fact('bracket_supplied', true, 1),
        fact('cable_concealment', false, 1),
      ],
    },
    ctx.config.tools,
    ctx,
  );
  expect(first.refused).toBeUndefined();
  expect(first.result).toMatchObject({
    dropped: expect.arrayContaining(['tv_size_in', 'wall_type', 'bracket_supplied', 'cable_concealment']),
  });
  const persist = () => {
    for (const effect of ctx.effects.splice(0))
      if (effect.kind === 'brief')
        expect(recordLeadBrief(file, effect, messages, () => turn.id, {})).toEqual([]);
    return leadBriefOf(file, byTurn);
  };
  const saved = persist();
  expect(c.brief.fields.wall_type).toBeUndefined();
  expect(saved.notes?.wall_type).toBeUndefined();
  expect(saved.fields[jobFieldKey('bracket_supplied', 'mount tv')]?.value).toBe(true);
  expect(gate(GATE_TAXONOMY, { ...saved, questionsAsked: 0 }).missing.map((f) => f.key)).toEqual([
    jobFieldKey('tv_size_in', 'mount tv', 2),
    jobFieldKey('wall_type', 'mount tv', 2),
  ]);
  expect((await runLeadTool('transition', { to_stage: 'ready' }, ctx.config.tools, ctx)).refused).toMatch(
    /gate does not pass/,
  );
  const schema = extractionSchema('tv_mounting', jobs);
  const extracted = schema.parse({
    statements: [],
    flags: [],
    counts: [],
    terms: [],
    fields: [
      { key: 'tv_size_in__2', value: 32, basis: 'said', message: 1 },
      { key: 'wall_type__2', value: 'plasterboard', basis: 'said', message: 1 },
      { key: 'bracket_supplied__2', value: true, basis: 'said', message: 1 },
    ],
  });
  const { args, left } = briefArgs(extracted as BriefExtraction, 'tv_mounting', c);
  expect(left).toEqual([]);
  expect(
    (await runLeadTool('update_brief', args as unknown as Record<string, unknown>, ctx.config.tools, ctx))
      .refused,
  ).toBeUndefined();
  const complete = persist();
  expect(complete.fields[jobFieldKey('wall_type', 'mount tv')]?.value).toBe('solid wall');
  expect(complete.fields[jobFieldKey('wall_type', 'mount tv', 2)]?.value).toBe('plasterboard');
  expect(gate(GATE_TAXONOMY, { ...complete, questionsAsked: 0 }).verdict).toBe('pass');
  expect(
    (await runLeadTool('transition', { to_stage: 'ready' }, ctx.config.tools, ctx)).refused,
  ).toBeUndefined();
});

it('persists the first complete brief boundary through corrected evidence and projection', () => {
  const { file, turn } = openConversation({
    text: 'Hang one internal door in the existing frame. I supply it. NG11 8DR',
  });
  let projected = leadThreadOf(file);
  const values = {
    job_type: 'hang door',
    door_count: 1,
    door_type: 'internal',
    existing_frames: true,
    customer_supplies_doors: true,
    postcode: 'NG11 8DR',
  };
  const fields = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { value, confidence: 0.95, evidence: 1 }]),
  );
  expect(
    recordLeadBrief(file, { category: 'door_fitting', fields }, projected.messages, () => turn.id, {}),
  ).toEqual([]);
  expect(file.briefCompletedAt).toBe(turn.id);
  appendTurn(file, {
    ...turn,
    id: 'completion-question',
    direction: 'outbound',
    body: 'Is it a fire door?',
    approver: 'agent:desk',
    runId: 'completion-question',
  });
  const corrected = appendTurn(file, {
    ...turn,
    id: 'completion-correction',
    body: 'No. Actually two doors.',
  });
  if (!corrected.ok) throw new Error(corrected.reason);
  projected = leadThreadOf(file);
  expect(
    recordLeadBrief(
      file,
      { category: null, fields: { door_count: { value: 2, confidence: 0.95, evidence: 3 } } },
      projected.messages,
      (n) => file.turns[n - 1]?.id ?? null,
      {},
    ),
  ).toEqual([]);
  const brief = leadBriefOf(file, projected.byTurn);
  expect(brief.fields.door_count?.evidence).toBe(3);
  expect(brief.completedAt).toBe(1);
  expect(questionAfterPostcode({ brief, thread: projected.messages, settledQuestions: [] })).toEqual({
    message: 2,
    answered: true,
  });
});

// The local messaging bench (25 Oct 2026): a fence panel case asked once for a photo of the posts
// and none came. The quote is drafted from the description, and its lines say what that assumes.
it('states each photo field taken from the description as an assumption once the photo ask is spent', () => {
  const { file, turn } = openConversation({ text: 'One of my 5ft fence panels blew down, I have a new one' });
  const fact = (key: string, value: string, turnId: string) =>
    expect(
      recordFact(file, { key, value, source: { kind: 'thread', turnId }, by: 'agent:lead', confidence: 0.95 })
        .ok,
    ).toBe(true);
  fact('category', 'fence_repair', turn.id);
  fact('job_type', 'replace fence panel', turn.id);
  fact('panel_count', '1', turn.id);
  fact('panel_height_ft', '5', turn.id);
  fact('customer_supplies_panels', 'true', turn.id);
  const ask = appendTurn(file, {
    at: new Date(Date.parse(turn.at) + 60_000).toISOString(),
    channel: 'whatsapp',
    direction: 'outbound',
    partyId: turn.partyId,
    kind: 'text',
    body: 'If you can send a quick photo of the posts either side of the gap, that helps me price it.',
    media: [],
    runId: 'run_1',
    approver: 'agent:lead',
  });
  expect(ask.ok).toBe(true);
  expect(fromDescriptionAssumptions(file)).toEqual([]);
  const reply = customerSays(file, 'Its just a standard install, there is a side gate');
  fact('side_access', 'true', reply.id);
  expect(fromDescriptionAssumptions(file)).toEqual([
    {
      task: null,
      category: null,
      assumption:
        'Quoted from your description, without a photo: whether the posts are sound. The handyman checks this on arrival.',
    },
  ]);
});

// The captain, 5 Nov 2026: "curtains pole windows are mainly solid brick as they are on exterior
// walls so the question wasnt needed". The wall above a window is assumed, and the quote says so.
it('states the solid wall a curtain pole quote assumes, until the customer says what the wall is', () => {
  const { file, turn } = openConversation({ text: 'I have 3 large windows I want curtain poles fitting on' });
  const fact = (key: string, value: string) =>
    expect(
      recordFact(file, {
        key,
        value,
        source: { kind: 'thread', turnId: turn.id },
        by: 'agent:lead',
        confidence: 0.95,
      }).ok,
    ).toBe(true);
  fact('category', 'curtain_poles');
  fact('job_type', 'fit curtain poles');
  fact('pole_count', '3');
  fact('customer_supplies_poles', 'true');
  expect(assumedFieldAssumptions(file)).toEqual([
    { task: null, category: null, assumption: 'Assumes solid brick or block wall' },
  ]);
  expect(assumedFieldsOf(file)).toEqual([
    expect.objectContaining({ key: 'wall_type', jobCategory: 'curtain_blinds' }),
  ]);
  // They could not say: the assumption stands, for the handyman to check.
  fact('wall_type', 'not_known');
  expect(assumedFieldAssumptions(file).map((a) => a.assumption)).toEqual([
    'Assumes solid brick or block wall',
  ]);
  fact('wall_type', 'plasterboard');
  expect(assumedFieldAssumptions(file)).toEqual([]);
  expect(assumedFieldsOf(file)).toEqual([]);
});

it('puts the assumed wall on the curtain pole’s own line when it is one job of several', () => {
  const { file, turn } = openConversation({ text: 'Can you fit a door and put up a curtain pole?' });
  for (const [key, value] of [
    ['category', 'odd_jobs'],
    ['job_type', 'fit door; fit curtain pole'],
  ])
    expect(
      recordFact(file, {
        key: key!,
        value: value!,
        source: { kind: 'thread', turnId: turn.id },
        by: 'agent:lead',
        confidence: 0.95,
      }).ok,
    ).toBe(true);
  expect(assumedFieldAssumptions(file)).toEqual([
    { task: 'fit curtain pole', category: 'curtain_blinds', assumption: 'Assumes solid brick or block wall' },
  ]);
  expect(assumedFieldsOf(file)).toEqual([
    expect.objectContaining({
      key: jobFieldKey('wall_type', 'fit curtain pole'),
      jobCategory: 'curtain_blinds',
    }),
  ]);
});

// HAO-651: the after-call message is the call bridge's, which the thread reads as Ben's; the case
// must say the chat began with a call and was already greeted, and carry the name as the party holds it.
it('reads a chat that began with a call and its follow-up, and the customer name', () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const { file } = openConversation({
    text: 'Caller says the back door catches on the carpet',
    kind: 'call_transcript',
    at: now.toISOString(),
  });
  const party = file.parties[0]!;
  expect(party.name).toBeNull();
  const afterCall = appendTurn(file, {
    partyId: party.personId,
    direction: 'outbound',
    channel: 'whatsapp',
    kind: 'text',
    body: 'Hi there, thanks for the call just now. Could you send a quick video?',
    at: new Date(now.getTime() + 60_000).toISOString(),
    media: [],
    runId: 'post-call:b1',
    approver: 'system:call_bridge',
  });
  if (!afterCall.ok) throw new Error(afterCall.reason);
  const reply = customerSays(file, 'Here it is', { at: new Date(now.getTime() + 120_000).toISOString() });
  const opts = { now, jobId: null };
  const c = leadCaseOf(file, reply, party, opts);
  expect(c).toMatchObject({
    callBegan: true,
    callMessage: 1,
    followedUp: true,
    followUpMessage: 2,
    customerName: null,
  });

  party.name = 'Karen Doyle';
  expect(leadCaseOf(file, reply, party, opts).customerName).toBe('Karen Doyle');

  // A missed-call or call-change notice sent mid-chat is not the follow-up.
  const noticed = openConversation({
    text: 'Caller wants the door fixed',
    kind: 'call_transcript',
    at: now.toISOString(),
  });
  const notice = appendTurn(noticed.file, {
    partyId: noticed.file.parties[0]!.personId,
    direction: 'outbound',
    channel: 'whatsapp',
    kind: 'text',
    body: 'Sorry we missed you.',
    at: new Date(now.getTime() + 60_000).toISOString(),
    media: [],
    runId: 'call-change:c1',
    approver: 'system:call_bridge',
  });
  if (!notice.ok) throw new Error(notice.reason);
  expect(leadCaseOf(noticed.file, noticed.turn, noticed.file.parties[0]!, opts).followedUp).toBeUndefined();

  const plain = openConversation({ text: 'My tap drips' });
  const asked = leadCaseOf(plain.file, plain.turn, plain.file.parties[0]!, opts);
  expect(asked.callBegan).toBeUndefined();
  expect(asked.followedUp).toBeUndefined();
});

// HAO-651 review: a call offered mid-chat is not the start of the chat, but the follow-up after it
// still greeted the customer, and the case points at the call's own message.
it('names the call before a follow-up without saying the chat began with it', () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const { file } = openConversation({ text: 'My back door catches on the carpet', at: now.toISOString() });
  const party = file.parties[0]!;
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  for (const turn of [
    {
      direction: 'inbound',
      kind: 'call_transcript',
      body: 'Caller says it catches at the bottom',
      at: at(1),
      runId: null,
      approver: null,
    },
    {
      direction: 'outbound',
      kind: 'text',
      body: 'Thanks for the call, could you send a video?',
      at: at(2),
      runId: 'post-call:b2',
      approver: 'system:call_bridge',
    },
  ] as const) {
    const added = appendTurn(file, { partyId: party.personId, channel: 'whatsapp', media: [], ...turn });
    if (!added.ok) throw new Error(added.reason);
  }
  const reply = customerSays(file, 'Here it is', { at: at(3) });
  const c = leadCaseOf(file, reply, party, { now, jobId: null });
  expect(c.callBegan).toBeUndefined();
  expect(c).toMatchObject({ callMessage: 2, followedUp: true, followUpMessage: 3 });
});

// HAO-846 (the captain): the 5 questions belong to scoping before the first quote; work added after it
// gets 2 per added job. Niro's gate thread had spent all 5 before the signs arrived.
it('counts questions by stage: the 5 before the quote do not count against the added work', () => {
  const T = (min: number) => new Date(Date.parse('2026-12-05T10:00:00Z') + min * 60_000).toISOString();
  const { file } = openConversation({ text: 'Please fit a gate latch', at: T(0) });
  const party = file.parties[0]!;
  const say = (direction: 'inbound' | 'outbound', body: string, min: number) => {
    const r = appendTurn(file, {
      partyId: party.personId,
      direction,
      channel: 'whatsapp',
      kind: 'text',
      body,
      at: T(min),
      media: [],
      runId: direction === 'outbound' ? `run-${min}` : null,
      approver: direction === 'outbound' ? 'agent:lead' : null,
    });
    if (!r.ok) throw new Error(r.reason);
  };
  for (const [i, ask] of [
    'What needs doing to the gate?',
    'Is it one gate or both?',
    'Is there access at the side?',
    'Who supplies the hinges?',
    'Is it one panel?',
  ].entries())
    say('outbound', ask, 10 + i);
  file.stageHistory.push({ from: 'ready', to: 'quoted', at: T(100), why: 'quote sent' } as never);
  const opts = { now: new Date(T(300)), jobId: null };
  const latest = (min: number) => {
    const turn = customerSays(file, 'Two signs please', { at: T(min) });
    return leadCaseOf(file, turn, party, opts);
  };
  // No work added yet: the case's own count stands.
  const before = latest(120);
  expect(before).toMatchObject({ questionsAsked: 5 });
  expect(before.addedWork).toBeUndefined();

  // Work added after the quote: its own count starts at zero, and the update question never counts.
  recordFact(
    file,
    {
      key: 'job_type',
      value: 'two signs',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    },
    { now: () => new Date(T(150)) },
  );
  say('outbound', 'Shall we add them to your quote?', 160);
  say('outbound', 'How wide is the grass area?', 161);
  expect(latest(200)).toMatchObject({ questionsAsked: 1, addedWork: { jobs: 1 } });
});

it('reads back the stored writing style on every later turn, neutral before one is read', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  const { file, turn } = openConversation({
    text: 'Good morning, could you quote for a new bath tap',
    at: now.toISOString(),
  });
  const party = file.parties[0]!;
  const opts = { now, jobId: null };
  expect(leadCaseOf(file, turn, party, opts).writingStyle).toBe('neutral');
  recordWritingStyle(file, { style: 'formal', turnId: turn.id }, { now: () => now });
  expect(file.context?.writingStyle).toEqual({ style: 'formal', turnId: turn.id, at: now.toISOString() });
  const later = customerSays(file, 'Yes please', { at: new Date(now.getTime() + 60_000).toISOString() });
  expect(leadCaseOf(file, later, party, opts).writingStyle).toBe('formal');
});

// HAO-1434: a retry rebuilt Zaid's brief from the record and filed "not known" for a listed field as a
// note, so the gate asked for tap_type again. `update_brief` takes "not known" for any listed field.
it('keeps "not known" on a listed field when the brief is rebuilt from the record', () => {
  const { file, turn } = openConversation({ text: 'A tap to replace, NG5 6FT' });
  const { messages, byTurn } = leadThreadOf(file);
  const fields = {
    tap_type: { value: NOT_KNOWN, confidence: 0.9, evidence: 1 },
    postcode: { value: 'NG5 6FT', confidence: 0.95, evidence: 1 },
  };
  expect(recordLeadBrief(file, { category: 'tap_replacement', fields }, messages, () => turn.id, {})).toEqual(
    [],
  );
  const brief = leadBriefOf(file, byTurn);
  expect(brief.fields.tap_type).toEqual(fields.tap_type);
  expect(brief.notes?.tap_type).toBeUndefined();
});
