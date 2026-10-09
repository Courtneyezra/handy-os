import { boundedScope } from './testing';
/**
 * `§escalation` "Tools before holds", the two rows the shared read server answers, driven through
 * the Scoping lane: a question with no source, and "What's the job?" to a returning person.
 *
 * X15 moved the knowledge read off Scoping's shelf onto the shared read server, "reachable by every
 * lane", and the build had left Service as its only reader; Scoping now reads it too, where Service
 * is not answering the turn. Answer 148 has the first reply to a returning person start from what
 * we hold on their number, which any lane reads from the same server.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/scoping-shared-reads.test.ts`, which drove
 * the same cases through the old desk and its gateway. Here each is driven at the lane itself: what
 * Scoping returns, and the brief the composer is given from it. The Service and Scheduling lanes
 * are not built, so the turn Service answers is the pass told Service is answering it, and the turn
 * routed to Scheduling alone is another lane's connection reading the same shared server.
 */
import { describe, expect, it } from 'vitest';
import {
  BEN,
  ask,
  holdItem,
  open,
  recordFact,
  runGuards,
  startFromPerson,
  type CaseFile,
  type SpecialistReturn,
  type Turn,
} from '@handy-os/desk';
import { buildComposerUser, type ComposeInput } from './composer';
import { FakeModelClient } from './models/clients';
import { returningPersonNote, scope, type ScopeOptions } from './scoping-specialist';
import { ToolConnection } from './tools/connection';
import { emptyKb, type KbReader } from './tools/knowledge';
import { laneSharedContext } from './tools/shared-server';

const PAYMENT =
  'You can pay by card or bank transfer once the job is done, and the invoice has the details on it.';
const AREAS = 'We cover Nottingham and the surrounding areas, Beeston and West Bridgford included.';

const kb: KbReader = {
  async list() {
    return [
      { id: 'kb-payment', topic: 'How do I pay? Do you take card payments?', approvedWords: PAYMENT },
      {
        id: 'kb-areas',
        topic: 'Which areas do you cover? Do you come out to Beeston?',
        approvedWords: AREAS,
      },
    ];
  },
};

const noVision = async () => ({ ok: false as const, reason: 'no vision in tests' });

function conversation(text: string): { file: CaseFile; turn: Turn } {
  const r = open({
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
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: text, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return { file: r.value, turn: r.value.turns[0]! };
}

/** One Scoping pass over the conversation's newest turn, with a scripted model. */
async function pass(
  text: string,
  handlers: ConstructorParameters<typeof FakeModelClient>[0],
  reader: KbReader,
  opts: ScopeOptions = { knowledgeBase: true },
  before: (file: CaseFile) => void = () => undefined,
) {
  const { file, turn } = conversation(text);
  before(file);
  const client = new FakeModelClient(handlers);
  const out = await scope(file, turn, file.parties[0]!, client, { kb: reader, describe: noVision }, opts);
  return { file, turn, client, out };
}

/** The brief the composer is given for the turn, from what the lane returned. */
function brief(
  file: CaseFile,
  turn: Turn,
  specialists: SpecialistReturn[],
  over: Partial<ComposeInput> = {},
): string {
  return buildComposerUser({
    file,
    party: file.parties[0]!,
    turn,
    route: { turnKind: 'enquiry', subjects: ['scoping'], exceptions: [] },
    specialists,
    fixedLines: [],
    ...over,
  });
}

const heldEarlierQuote = (file: CaseFile) => {
  startFromPerson(file, {
    personId: 'p1',
    viaKey: 'phone:+447700900942',
    viaChannel: 'whatsapp',
    items: [
      {
        kind: 'quote',
        ref: 'abc123',
        label: 'Hang a bedroom door',
        status: 'sent',
        at: '2026-08-01T10:00:00.000Z',
      },
    ],
  });
};

describe('a knowledge question asked inside a scoping turn (X15, `§escalation` "A question with no source")', () => {
  it('is answered from a reviewed row read on the shared server, with no Service pass', async () => {
    const { file, turn, client, out } = await pass(
      'Can you fix a leaking kitchen tap? Do you take card payments?',
      {
        specialist: ({ system, user }) =>
          system.includes('Scoping specialist')
            ? {
                facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
                assessment: boundedScope,
                jobUnknowns: [],
                answeredSubjects: ['job'],
                knowledgeQuestion: 'do you take card payments?',
              }
            : (expect(user).toContain('id kb-payment'), { id: 'kb-payment' }),
      },
      kb,
    );
    expect(out.error).toBeNull();
    expect(out.notes).toContainEqual(
      expect.objectContaining({ kind: 'kb_answer', kbId: 'kb-payment', words: PAYMENT }),
    );
    expect(out.proposal.holds).toEqual([]);
    // Scoping's pass and its confirmation of the row: Service never ran, so nothing was answered twice.
    expect(client.calls.filter((c) => c.role === 'specialist')).toHaveLength(2);
    expect(client.calls.filter((c) => c.role === 'specialist' && c.system.includes('Service'))).toEqual([]);
    expect(file.facts.find((f) => f.key === 'kb:kb-payment')?.value).toBe(PAYMENT);
    expect(out.note).toContain('kb kb-payment');
    expect(out.toolCalls).toContainEqual({ server: 'shared', tool: 'kb_lookup', outcome: 'answered' });
    const user = brief(file, turn, [out]);
    expect(user).toContain(PAYMENT);
    expect(user).toContain('cite knowledge-base id kb-payment');
  });

  it('with no reviewed row the part is held for Ben and the reply says nothing about it', async () => {
    const { file, turn, client, out } = await pass(
      'Can you fix a leaking kitchen tap? Do you work weekends?',
      {
        specialist: () => ({
          facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
          assessment: boundedScope,
          jobUnknowns: [],
          answeredSubjects: ['job'],
          knowledgeQuestion: 'do you work weekends?',
        }),
      },
      emptyKb,
    );
    expect(out.proposal.holds).toEqual([{ reason: 'no_source', match: 'do you work weekends?' }]);
    expect(out.notes ?? []).toEqual([]);
    expect(out.note).toContain('no reviewed row for "do you work weekends?"');
    expect(client.calls.filter((c) => c.role === 'specialist')).toHaveLength(1);
    // The desk holds that part as its own item, and the composer is then told part of the thread is held.
    const held = holdItem(file, {
      approver: BEN,
      asked: 'do you work weekends?',
      reason: 'no_source: do you work weekends?',
      missing: { kind: 'row', name: 'do you work weekends?' },
      exception: 'no_source',
      turnId: turn.id,
    });
    expect(held.ok).toBe(true);
    expect(brief(file, turn, [out], { held: true })).toContain('Part of this thread is held');
  });

  it("a question in none of the row's words still reaches the pick, and the row the pick confirms is the answer (R2.9)", async () => {
    const { file, turn, client, out } = await pass(
      'My gutter is leaking. Is it cash on the day?',
      {
        specialist: ({ system, user }) =>
          system.includes('Scoping specialist')
            ? {
                facts: [{ key: 'job_type', value: 'leaking gutter' }],
                assessment: boundedScope,
                jobUnknowns: [],
                answeredSubjects: ['job'],
                knowledgeQuestion: 'is it cash on the day?',
              }
            : (expect(user).toContain('id kb-payment'), { id: 'kb-payment' }),
      },
      kb,
    );
    expect(client.calls.filter((c) => c.role === 'specialist')).toHaveLength(2);
    expect(out.notes).toContainEqual(expect.objectContaining({ kind: 'kb_answer', kbId: 'kb-payment' }));
    expect(out.proposal.holds).toEqual([]);
    expect(brief(file, turn, [out])).toContain(PAYMENT);
  });

  it('a row that only shares a word with the question is never sent: the part is held with the question recorded', async () => {
    const { file, turn, client, out } = await pass(
      'Can you fix a leaking kitchen tap? Is your guarantee void on card payments?',
      {
        specialist: ({ system }) =>
          system.includes('Scoping specialist')
            ? {
                facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
                assessment: boundedScope,
                jobUnknowns: [],
                answeredSubjects: ['job'],
                knowledgeQuestion: 'is your guarantee void on card payments?',
              }
            : { id: null },
      },
      kb,
    );
    expect(client.calls.filter((c) => c.role === 'specialist')).toHaveLength(2);
    expect(out.notes ?? []).toEqual([]);
    expect(file.facts.some((f) => f.key.startsWith('kb:'))).toBe(false);
    expect(out.proposal.holds).toEqual([
      { reason: 'no_source', match: 'is your guarantee void on card payments?' },
    ]);
    expect(brief(file, turn, [out])).not.toContain(PAYMENT);
  });

  it('is left to Service where Service is answering this turn, so it is never answered twice', async () => {
    const { file, client, out } = await pass(
      'Can you fix a leaking kitchen tap? Do you come out to Beeston?',
      {
        specialist: () => ({
          facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
          assessment: boundedScope,
          jobUnknowns: [],
          answeredSubjects: ['job'],
          knowledgeQuestion: 'do you come out to Beeston?',
        }),
      },
      kb,
      // What the desk tells the pass when the route carries Service too.
      { knowledgeBase: false },
    );
    // Scoping's own pass only: it asked the shared server for no row, wrote no fact for one and held nothing.
    expect(client.calls.filter((c) => c.role === 'specialist')).toHaveLength(1);
    expect((out.toolCalls ?? []).filter((c) => c.tool === 'kb_lookup')).toEqual([]);
    expect(file.facts.filter((f) => f.key.startsWith('kb:'))).toEqual([]);
    expect(out.proposal.holds).toEqual([]);
    expect(out.note ?? null).toBeNull();
  });
});

describe('"What\'s the job?" to a returning person (`§escalation`; answer 148)', () => {
  const unknownJob = {
    specialist: () => ({
      facts: [],
      assessment: boundedScope,
      jobUnknowns: ['which job'],
      answeredSubjects: [],
    }),
  };

  it('Scoping reads what we hold on the number and briefs the composer to name it', async () => {
    const { file, turn, out } = await pass(
      "Hi, it's me again",
      unknownJob,
      emptyKb,
      { knowledgeBase: true },
      heldEarlierQuote,
    );
    expect(file.facts.some((f) => f.source.kind === 'person_context')).toBe(true);
    expect(out.notes).toContainEqual(expect.objectContaining({ kind: 'earlier_job', askedAlready: false }));
    expect(out.toolCalls).toContainEqual({ server: 'shared', tool: 'person_context', outcome: 'answered' });
    const user = brief(file, turn, [out]);
    expect(user).toContain('We already hold this on their number');
    expect(user).toContain('Hang a bedroom door');
    expect(user).toContain('Never ask what the job is as if they were new');
  });

  it('a lane other than Scoping is briefed the same way: any lane names the earlier job', async () => {
    const { file, turn } = conversation('Hi, when could you come round?');
    heldEarlierQuote(file);
    // Another lane's connection: its own server, and the same shared read server every lane reaches.
    const conn = await ToolConnection.open('diary', { shared: laneSharedContext(() => file) });
    try {
      const note = await returningPersonNote(conn, file);
      expect(note).toMatchObject({ kind: 'earlier_job', askedAlready: false });
      expect(conn.calls).toEqual([{ server: 'shared', tool: 'person_context', outcome: 'answered' }]);
      const lane: SpecialistReturn = {
        specialist: 'scheduling',
        factIds: [],
        proposal: {
          nextQuestion: null,
          offerCall: false,
          mentionPhotos: false,
          thankForMedia: false,
          ready: false,
          holds: [],
        },
        calls: [],
        error: null,
        notes: note ? [note] : [],
      };
      const user = brief(file, turn, [lane], {
        route: { turnKind: 'enquiry', subjects: ['scheduling'], exceptions: [] },
      });
      expect(user).toContain('We already hold this on their number');
      expect(user).toContain('Hang a bedroom door');
      expect(user).toContain('Never ask what the job is as if they were new');
    } finally {
      await conn.close();
    }
  });

  it('once the job question is asked and unanswered, the earlier job is named without asking it again', async () => {
    const { file, turn, out } = await pass('Hi', unknownJob, emptyKb, { knowledgeBase: true }, (f) => {
      heldEarlierQuote(f);
      // The first reply asked whether this is about the job we hold, and they have not answered it.
      expect(ask(f, 'job').ok).toBe(true);
    });
    expect(file.ledger.find((l) => l.subject === 'job')?.askedAt).toBeTruthy();
    expect(out.notes).toContainEqual(expect.objectContaining({ kind: 'earlier_job', askedAlready: true }));
    const user = brief(file, turn, [out]);
    expect(user).toContain('Hang a bedroom door');
    expect(user).toContain('do not ask about the job again');
    expect(user).not.toContain('ask whether this is about that');
    const reply = 'Hi Sam, happy to help.';
    const guards = runGuards({
      file,
      party: file.parties[0]!,
      turn,
      reply,
      composed: reply,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: out.proposal.nextQuestion?.subject ?? null,
      liveQuoteRefs: new Set<string>(),
    });
    expect(guards.guards.ask_ledger.result).toBe('pass');
  });

  it('with nothing on the number the composer is briefed with none of it', async () => {
    const { file, turn, out } = await pass('Hi', unknownJob, emptyKb);
    expect((out.notes ?? []).filter((n) => n.kind === 'earlier_job')).toEqual([]);
    expect(brief(file, turn, [out])).not.toContain('We already hold this on their number');
  });

  it('a job already known on this conversation is never asked about as an earlier one', async () => {
    const { file, out } = await pass('Hi again', unknownJob, emptyKb, { knowledgeBase: true }, (f) => {
      heldEarlierQuote(f);
      recordFact(f, {
        key: 'job_type',
        value: 'leaking tap',
        source: { kind: 'thread', turnId: f.turns[0]!.id },
        by: 'scoping',
      });
    });
    expect(file.job.type).toBe('leaking tap');
    expect((out.notes ?? []).filter((n) => n.kind === 'earlier_job')).toEqual([]);
  });
});
