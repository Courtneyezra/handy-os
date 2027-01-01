import { describe, expect, it } from 'vitest';
import type { ScopingAssessment } from '@handy-os/contracts';
import {
  appendTurn,
  ask,
  open,
  recordFact,
  recordedScope,
  scopeFactIds,
  scopedReady,
  type CaseFile,
} from '@handy-os/desk';
import { scope } from './scoping-specialist';
import { assessScope } from './scoping-tools';
import { quote } from './quoting-specialist';
import {
  boundedScope,
  FakeModelClient,
  scopingReading,
  routerReading,
  composerWrites,
  RecordingGate,
} from './testing';
import { Desk } from './desk';

const assessment: ScopingAssessment = {
  ...boundedScope,
  lines: [
    {
      ...boundedScope.lines[0]!,
      task: 'Replace one kitchen mixer tap',
      assumptions: ['Existing isolation valve works'],
    },
  ],
};
const unclear: ScopingAssessment = {
  ...assessment,
  decision: 'ask_one_question',
  reasons: ['The requested repair depends on what is happening'],
  unknowns: [
    { key: 'tap-symptom', detail: 'what happens when the tap is shut', affects: ['duration', 'price'] },
    { key: 'tap-parts', detail: 'whether a replacement is supplied', affects: ['price'] },
  ],
};

function fixture(body = 'Replace one kitchen mixer tap, NG9 2AB'): CaseFile {
  const opened = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: { at: '2026-10-09T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body, media: [] },
  });
  if (!opened.ok) throw new Error(opened.reason);
  const file = opened.value;
  for (const [key, value] of [
    ['job_type', 'Replace one kitchen mixer tap'],
    ['location', 'NG9 2AB'],
  ])
    recordFact(file, {
      key: key!,
      value: value!,
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
  return file;
}
function later(file: CaseFile, body: string) {
  const appended = appendTurn(file, {
    at: new Date(Date.parse(file.turns.at(-1)!.at) + 60000).toISOString(),
    channel: 'whatsapp',
    direction: 'inbound',
    partyId: 'p1',
    kind: 'text',
    body,
    media: [],
    runId: null,
    approver: null,
  });
  if (!appended.ok) throw new Error(appended.reason);
  return appended.value;
}
function reading(value: ScopingAssessment) {
  return new FakeModelClient({ specialist: () => scopingReading({ assessment: value }) });
}

describe('reasoning-led scoping readiness', () => {
  it('a clear described photo job needs no question and records its category, time basis and assumptions', async () => {
    const file = fixture();
    file.turns[0]!.media.push({
      id: 'photo',
      kind: 'image',
      mime: 'image/jpeg',
      path: 'stored/photo',
      url: null,
      description: {
        kind: 'image',
        description: 'A single mixer tap; replacement supplied beside it',
        confidence: 'high',
        model: 'scripted-vision',
        at: file.turns[0]!.at,
      },
    });
    const result = await scope(file, file.turns[0]!, file.parties[0]!, reading(assessment));
    expect(result.proposal).toMatchObject({
      ready: true,
      nextQuestion: null,
      mentionPhotos: false,
      holds: [],
    });
    expect(recordedScope(file)?.assessment.lines).toEqual(assessment.lines);
    expect(scopedReady(file)).toBe(true);
  });

  it('a vague job asks the single most valuable question, then becomes ready after the evidence supports a range', async () => {
    const file = fixture();
    const first = await scope(file, file.turns[0]!, file.parties[0]!, reading(unclear));
    expect(first.proposal).toMatchObject({
      ready: false,
      nextQuestion: { subject: 'job', key: 'tap-symptom', unknowns: ['what happens when the tap is shut'] },
      mentionPhotos: true,
    });
    const reply = later(file, 'It drips when shut; I have supplied the replacement mixer tap.');
    const next = await scope(file, reply, file.parties[0]!, reading(assessment));
    expect(next.proposal.ready).toBe(true);
    expect(next.proposal.nextQuestion?.subject).not.toBe('job');
    expect(next.proposal.holds).toEqual([]);
  });

  it('hands a circular material question to Ben with the supported evidence, rather than rephrasing it', async () => {
    const file = fixture();
    await scope(file, file.turns[0]!, file.parties[0]!, reading(unclear));
    ask(file, 'scope:tap-symptom');
    const reply = later(file, 'Can you just give me a price?');
    const result = await scope(file, reply, file.parties[0]!, reading(unclear));
    expect(result.proposal).toMatchObject({ ready: false, nextQuestion: null });
    expect(result.proposal.holds).toEqual([
      expect.objectContaining({
        reason: 'no_source',
        match: expect.stringContaining('what happens when the tap is shut'),
      }),
    ]);
    expect(recordedScope(file)?.assessment.decision).toBe('needs_ben');
  });

  it.each([false, true])(
    'replayed details only permit a follow-up with new evidence: %s',
    async (newEvidence) => {
      const file = fixture();
      const details = ['Kitchen mixer tap', 'Drips with the handle partly closed'];
      const model = (values: string[]) =>
        new FakeModelClient({
          specialist: () =>
            scopingReading({
              facts: values.map((value) => ({ key: 'job_detail', value })),
              assessment: unclear,
              answeredSubjects: ['job'],
            }),
        });
      await scope(file, file.turns[0]!, file.parties[0]!, model(details));
      const before = scopeFactIds(file);
      ask(file, 'job');
      ask(file, 'scope:tap-symptom');
      const reply = later(
        file,
        newEvidence ? 'The isolation valve is seized' : 'I already told you about the tap',
      );
      const result = await scope(
        file,
        reply,
        file.parties[0]!,
        model([...details, ...(newEvidence ? ['Isolation valve is seized'] : [])]),
      );
      const facts = file.facts.filter((fact) => fact.key === 'job_detail');
      expect(facts.map((fact) => fact.value)).toEqual([
        ...details,
        ...(newEvidence ? ['Isolation valve is seized'] : []),
      ]);
      if (newEvidence) {
        expect(scopeFactIds(file)).toHaveLength(before.length + 1);
        expect(result.proposal.nextQuestion?.key).toBe('tap-symptom');
        expect(result.proposal.holds).toEqual([]);
        expect(recordedScope(file)?.assessment.decision).toBe('ask_one_question');
      } else {
        expect(scopeFactIds(file)).toEqual(before);
        expect(result.proposal.nextQuestion).toBeNull();
        expect(result.proposal.holds).toEqual([expect.objectContaining({ reason: 'no_source' })]);
        expect(recordedScope(file)?.assessment.decision).toBe('needs_ben');
      }
    },
  );

  it('continues past three useful clarifications when each concerns new material evidence', async () => {
    const file = fixture();
    for (const key of ['quantity', 'dimensions', 'material', 'condition', 'finish']) {
      const turn = later(file, `New evidence about ${key}`);
      const result = await scope(
        file,
        turn,
        file.parties[0]!,
        reading({
          ...assessment,
          decision: 'ask_one_question',
          unknowns: [{ key, detail: key, affects: ['duration'] }],
        }),
      );
      expect(result.proposal.nextQuestion?.key).toBe(key);
      expect(result.proposal.holds).toEqual([]);
      ask(file, `scope:${key}`);
    }
  });

  it('allows a useful follow-up on a partially answered material issue when new evidence was recorded', async () => {
    const file = fixture();
    await scope(file, file.turns[0]!, file.parties[0]!, reading(unclear));
    ask(file, 'scope:tap-symptom');
    const reply = later(file, 'The drip happens only when the handle is partly closed');
    const model = new FakeModelClient({
      specialist: () =>
        scopingReading({
          facts: [{ key: 'job_detail', value: 'Only drips with the handle partly closed' }],
          assessment: {
            ...unclear,
            unknowns: [{ ...unclear.unknowns[0]!, detail: 'whether it stops when fully closed' }],
          },
          answeredSubjects: ['job'],
        }),
    });
    const result = await scope(file, reply, file.parties[0]!, model);
    expect(result.proposal.holds).toEqual([]);
    expect(result.proposal.nextQuestion?.unknowns).toEqual(['whether it stops when fully closed']);
  });

  it('detects repeated unanswered location questions without an overall conversation question cap', () => {
    const file = fixture();
    file.job.location = null;
    ask(file, 'postcode');
    later(file, 'Hello?');
    expect(assessScope(file, assessment).decision).toBe('ask_one_question');
    later(file, 'Can you give me a price?');
    expect(assessScope(file, assessment).decision).toBe('needs_ben');
  });

  it.each([null, 0, -5])('never drafts an unbounded or invalid time estimate (%s)', async (minutesHigh) => {
    const file = fixture();
    const result = await scope(
      file,
      file.turns[0]!,
      file.parties[0]!,
      reading({ ...assessment, lines: [{ ...assessment.lines[0]!, minutesHigh }] }),
    );
    expect(result.proposal.ready).toBe(false);
    expect(result.proposal.holds.some((hold) => hold.reason === 'no_source')).toBe(true);
  });

  it('fails closed before any quoting model or price writer call when an assessment is absent or stale', async () => {
    const file = fixture();
    const model = new FakeModelClient({});
    let drafts = 0;
    const run = () =>
      quote(
        file,
        file.turns.at(-1)!,
        file.parties[0]!,
        { intent: 'quote_request', turnKind: 'answer', asks: [] },
        model,
        {
          lane: {
            jobIdOf: () => 'job',
            draft: {
              draft: async () => {
                drafts++;
                throw new Error('must not draft');
              },
            },
          },
        },
      );
    expect((await run()).proposal.ready).toBe(false);
    await scope(file, file.turns[0]!, file.parties[0]!, reading(assessment));
    const turn = later(file, 'Actually there are five taps to replace');
    recordFact(file, {
      key: 'job_detail',
      value: 'Five taps',
      source: { kind: 'thread', turnId: turn.id },
      by: 'scoping',
    });
    expect((await run()).proposal.ready).toBe(false);
    expect(drafts).toBe(0);
    expect(model.calls).toEqual([]);
    expect(scopeFactIds(file)).not.toEqual(recordedScope(file)?.scopeFactIds);
  });

  it('revokes an earlier ready verdict when a new assessment is refused by the fact path', async () => {
    const file = fixture();
    await scope(file, file.turns[0]!, file.parties[0]!, reading(assessment));
    expect(scopedReady(file)).toBe(true);
    const reply = later(file, 'Any update?');
    const result = await scope(
      file,
      reply,
      file.parties[0]!,
      reading({
        ...assessment,
        lines: [{ ...assessment.lines[0]!, basis: 'Invented price £100' }],
      }),
    );
    expect(result.error).toContain('scoping assessment not recorded');
    expect(scopedReady(file)).toBe(false);
    expect(recordedScope(file)?.assessment.decision).toBe('needs_ben');
  });

  // HAO-1988 part quote-readiness: the per-line minima sit behind `quoteReadiness`, off by default.
  it('holds a plumbing line wider than its category minimum only when quote readiness is on', async () => {
    const wide: ScopingAssessment = {
      ...assessment,
      lines: [{ ...assessment.lines[0]!, minutesLow: 20, minutesHigh: 90 }],
    };
    const attempt = async (quoteReadiness: boolean) => {
      const file = fixture();
      await scope(file, file.turns[0]!, file.parties[0]!, reading(wide));
      const result = await quote(
        file,
        file.turns.at(-1)!,
        file.parties[0]!,
        { intent: 'quote_request', turnKind: 'answer', asks: [] },
        new FakeModelClient({}),
        {
          ...(quoteReadiness ? { quoteReadiness } : {}),
          lane: {
            jobIdOf: () => 'job',
            draft: {
              draft: async () => {
                throw new Error('stop after the entry check');
              },
            },
          },
        },
      );
      return { note: result.note };
    };
    expect((await attempt(true)).note).toContain('gap line:1:range');
    expect((await attempt(false)).note).not.toContain('not ready to draft');
  });

  it('reassesses every pre-draft customer turn even when the router selected another lane', async () => {
    const file = fixture();
    await scope(file, file.turns[0]!, file.parties[0]!, reading(assessment));
    file.stage = 'ready';
    const turn = later(file, 'Are you insured? Also a wall needs repairing but I cannot explain the damage.');
    const model = new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'general_question',
          asks: [{ intent: 'general_question', words: 'Are you insured?' }],
          turnKind: 'question',
        }),
      specialist: () =>
        scopingReading({
          assessment: {
            ...assessment,
            decision: 'needs_ben',
            reasons: ['The added wall work cannot be bounded'],
            lines: [],
          },
        }),
      composer: () => composerWrites('Thanks for the details.'),
    });
    let drafts = 0;
    const desk = new Desk({
      client: model,
      gate: new RecordingGate(),
      quoting: {
        jobIdOf: () => 'job',
        draft: {
          draft: async () => {
            drafts++;
            throw new Error('must not draft');
          },
        },
      },
    });
    await desk.handleTurn(file, turn);
    expect(
      model.calls.some((call) => call.role === 'specialist' && call.user.includes('wall needs repairing')),
    ).toBe(true);
    expect(recordedScope(file)?.assessment.decision).toBe('needs_ben');
    expect(file.stage).toBe('scoping');
    expect(drafts).toBe(0);
  });

  it('keeps old call facts and photo descriptions in the emitted model input beyond the last sixteen messages', async () => {
    const file = fixture('Confirmed call: one mixer tap, existing isolation valve works.');
    for (let i = 0; i < 20; i++) later(file, `Additional message ${i}`);
    const model = reading(assessment);
    await scope(file, file.turns.at(-1)!, file.parties[0]!, model);
    expect(model.calls[0]?.user).toContain('existing isolation valve works');
    expect(model.calls[0]?.user).toContain('Additional message 0');
  });
});
