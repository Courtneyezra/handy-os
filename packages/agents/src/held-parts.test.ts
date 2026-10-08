/**
 * Held parts and the composer's empty reply, driven through the stub door: a part of a turn the
 * desk cannot answer is its own held item while the rest is answered, a turn that is only a held
 * part sends nothing, and an empty reply is never the reason a customer hears nothing without a
 * person being told.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/held-items.test.ts`. There the holds were
 * raised by the Service lane's reading; that lane is not built here, so the same contracts are
 * driven with what is: a question about the business Scoping finds no reviewed row for (held as
 * `no_source`), a subject routed to a lane that is not built (held as `no_lane`), and a reviewed row
 * Scoping hands the composer to say.
 */
import { describe, expect, it } from 'vitest';
import { BEN, conversationCost, invariantViolations, releaseItems, runsOf } from '@handy-os/desk';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import type { TurnHealthReport } from './desk';
import { StubDoor, composerWrites, routerReading, scopingReading } from './testing';
import type { KbReader } from './tools/knowledge';

const INSURED = "Yes, we're fully insured, with public liability cover in place for every job.";
const kb: KbReader = {
  async list() {
    return [{ id: 'kb-insured', topic: 'Are you insured?', approvedWords: INSURED }];
  },
};

/** A first message that leaves Scoping nothing to ask: the job, a full postcode, and no photos. */
const SETTLED = 'Leaking kitchen tap at NG9 2AB. No photos, sorry. No rush.';
const SETTLED_FACTS = [
  { key: 'job_type', value: 'leaking kitchen tap' },
  { key: 'location', value: 'NG9 2AB' },
  { key: 'media_declined', value: 'true' },
];

type Written = string | { reply: string; kbIds?: string[] };

/**
 * A door whose Scoping reads the settled job on every turn, with the question about the business it
 * is scripted to find on that turn; its second specialist call, where a row is a candidate, picks `pick`.
 */
function door(script: {
  questions?: Array<string | null>;
  pick?: string | null;
  composer: (n: number) => Written;
  router?: (n: number) => Record<string, unknown>;
  kb?: KbReader;
  modelHealth?: (report: TurnHealthReport) => void;
}) {
  let scoped = 0;
  return new StubDoor({
    now: (() => {
      let t = Date.parse('2026-09-11T10:00:00.000Z');
      return () => new Date((t += 1000));
    })(),
    kb: script.kb,
    modelHealth: script.modelHealth,
    models: {
      router: ({ n }) => script.router?.(n) ?? routerReading(n === 1 ? {} : { turnKind: 'question' }),
      specialist: ({ system }) => {
        if (/^You check a customer's question/.test(system)) return { id: script.pick ?? null };
        const question = script.questions?.[scoped++] ?? null;
        return scopingReading({
          customerTimeframe: { urgency: 'flexible', byDate: null, label: 'No rush.' },
          facts: SETTLED_FACTS,
          answeredSubjects: ['job', 'postcode', 'media'],
          knowledgeQuestion: question,
        });
      },
      composer: ({ n }) => {
        const w = script.composer(n);
        return typeof w === 'string' ? composerWrites(w) : composerWrites(w.reply, { kbIds: w.kbIds ?? [] });
      },
    },
  });
}

describe('held items on the desk', () => {
  it('a later unanswerable question adds a second item; releasing one leaves the other open; a turn that is only a held part sends nothing', async () => {
    const d = door({
      questions: ['do you lay patio slabs?'],
      composer: (n) => (n === 1 ? 'Thanks, got all that.' : ''),
    });
    const first = await d.message({
      from: DRAMA_PHONE,
      name: 'Sam',
      text: `${SETTLED} Do you lay patio slabs?`,
    });
    expect(first.result.delivered).toBe(true);
    expect(first.file.held.map((i) => [i.exception, i.asked])).toEqual([
      ['no_source', 'do you lay patio slabs?'],
    ]);
    // The reply answered the rest and said nothing of the held part.
    expect(first.received.join(' ')).not.toMatch(/patio|slab/i);

    // The second turn's only content is a held part: a second item, and nothing sent. The job is ready by now, so
    // the turn is the Quoting lane's, which is not built: it is held under the customer's own words for that lane.
    const SOFA = 'Can you take an old sofa away too?';
    const second = await d.message({ from: DRAMA_PHONE, text: SOFA });
    expect(first.file.stage).toBe('ready');
    expect(second.result.decision).toBe('hold');
    expect(second.result.delivered).toBe(false);
    expect(second.result.bubbles).toEqual([]);
    expect(second.received).toEqual([]);
    expect(second.file.turns.filter((t) => t.direction === 'outbound')).toHaveLength(1);
    expect(second.file.held.map((i) => i.asked)).toEqual(['do you lay patio slabs?', SOFA]);
    expect(second.file.held[1]!.reason).toMatch(/^no_lane: /);
    expect(second.file.flags.map((f) => f.asked)).toEqual(['do you lay patio slabs?', SOFA]);
    // The silence is a person's to break: the newest item notes that the customer wrote again.
    expect(second.file.held.at(-1)!.notes.join(' ')).toMatch(
      /the customer wrote again and nothing on the turn is the desk's to answer/,
    );
    // The empty reply was the hold's silence, so it was not sent back.
    expect(second.result.composerCalls).toBe(1);

    // The patio item is answered on its own; the sofa item stays open.
    const patio = second.file.held[0]!;
    const released = releaseItems(second.file, BEN, 'Yes, we lay patio slabs.', [patio.id], {
      now: () => new Date('2026-09-11T10:10:00.000Z'),
    });
    if (!released.ok) throw new Error(released.reason);
    expect(released.value.map((r) => r.itemId)).toEqual([patio.id]);
    expect(second.file.held.map((i) => i.asked)).toEqual([SOFA]);
    expect(second.file.flags).toHaveLength(2);
    expect(invariantViolations(second.file)).toEqual([]);
  });

  it('one turn with two parts no lane answers holds each as its own item, each in the flag record, and the rest is still answered', async () => {
    const d = door({
      composer: () => 'Thanks, got all that.',
      router: () =>
        routerReading({
          asks: [
            { intent: 'quote_request', words: 'leaking kitchen tap at NG9 2AB' },
            { intent: 'general_question', words: 'do you lay patio slabs?' },
            { intent: 'general_question', words: 'can you take an old sofa away?' },
          ],
        }),
    });
    const out = await d.message({
      from: DRAMA_PHONE,
      text: `${SETTLED} Do you lay patio slabs? Can you take an old sofa away?`,
    });
    expect(out.result.delivered).toBe(true);
    expect(out.received.join(' ')).not.toMatch(/patio|sofa/i);
    const held = out.file.held.filter((i) => i.reason.startsWith('no_lane:'));
    expect(held.map((i) => i.asked.toLowerCase())).toEqual([
      'do you lay patio slabs?',
      'can you take an old sofa away?',
    ]);
    expect(held.every((i) => i.missing.kind === 'lane')).toBe(true);
    expect(out.file.flags.map((f) => [f.kind, f.asked.toLowerCase()])).toEqual([
      ['held', 'do you lay patio slabs?'],
      ['held', 'can you take an old sofa away?'],
    ]);
    expect(invariantViolations(out.file)).toEqual([]);
  });

  it('tells the composer which part is held, so it says nothing of it even where a fact would answer it (live-r11-1)', async () => {
    const d = door({ questions: ['can you bring one?'], composer: () => '' });
    const out = await d.message({
      from: DRAMA_PHONE,
      text: `${SETTLED} I have not got a key safe yet, can you bring one?`,
    });
    const user = d.models.calls.find((c) => c.role === 'composer')!.user;
    expect(user).toMatch(
      /held for a person, who will answer it themselves: "[^"]*can you bring one\?"\. Say nothing about the held part, even where a fact or a note below would answer it/,
    );
    // Live f2 (live-r13-1): "Good question, that one's for Ben to confirm!" was said of a held part.
    expect(user).toMatch(
      /not an acknowledgement of the question, not "good question", not "that one's for Ben", no promise that anyone will confirm, check or come back/,
    );
    expect(user).toMatch(
      /no mention of Ben, the office or a colleague\. Reply as if it had never been asked\./,
    );
    expect(out.result.delivered).toBe(false);
  });

  it('a reply that speaks of the held part is refused, twice, and never sent', async () => {
    const d = door({
      questions: ['can you take an old sofa away?'],
      composer: () => 'Yes, we can take the old sofa away for you.',
    });
    const out = await d.message({ from: DRAMA_PHONE, text: `${SETTLED} Can you take an old sofa away?` });
    expect(out.result.delivered).toBe(false);
    expect(out.result.guards.held_part.result).toBe('fail');
    expect(out.received).toEqual([]);
    expect(out.file.flags.some((f) => f.kind === 'refused_reply')).toBe(true);
  });
});

describe("the composer's empty reply", () => {
  it('a turn that asks nothing, with nothing held and nothing owed, is a meant silence however the composer returns it: nothing sent, nothing held, no failure (live-r12-1)', async () => {
    const reports: TurnHealthReport[] = [];
    const d = door({
      composer: () => '',
      modelHealth: (report) => {
        reports.push(report);
      },
    });
    const out = await d.message({ from: DRAMA_PHONE, text: SETTLED });
    expect(out.result.delivered).toBe(false);
    expect(out.result.bubbles).toEqual([]);
    expect(out.result.decision).toBe('none');
    expect(out.result.note).toMatch(/answered with silence/);
    expect(out.file.held).toEqual([]);
    expect(out.file.turns.filter((t) => t.direction === 'outbound')).toHaveLength(0);
    // Nothing was asked and nothing was handed to say, so the empty reply is not sent back.
    expect(d.calls('composer')).toBe(1);
    // A meant silence is not a failure (ruling 170 is for failures): the verdict is ok, so nobody is paged.
    expect(reports).toHaveLength(1);
    expect(reports[0]!.outcome).toEqual({ verdict: 'ok', failure: null, unusable: [] });
    expect(d.pages).toEqual([]);
    // And it is not free: the run is kept on the conversation with its calls and cost, every call stamped with the conversation (ruling 30).
    const run = runsOf(out.file).find((r) => r.runId === out.result.runId)!;
    expect(run).toMatchObject({ turnId: out.turn.id, kind: 'turn', decision: 'none' });
    expect(run.calls.length).toBe(out.result.calls.length);
    expect(run.calls.length).toBeGreaterThanOrEqual(3);
    // The scripted client's tokens price to under a penny, so the figure is 0, not null: priced, and counted.
    expect(run.costPence).not.toBeNull();
    expect(run.unpricedCalls).toBe(0);
    for (const c of run.calls)
      expect(c).toMatchObject({ caseId: out.file.id, turnId: out.turn.id, runId: run.runId });
    expect(conversationCost(out.file)).toMatchObject({ costPence: run.costPence, runs: 1, heldOrSilent: 1 });
  });

  it('a question nothing holds that the composer answers with nothing is sent back once; empty again, it is held for a person under its own words, never a silence nobody is told of', async () => {
    const reports: TurnHealthReport[] = [];
    const d = door({
      composer: () => '',
      modelHealth: (report) => {
        reports.push(report);
      },
    });
    const QUESTION = 'Do I need to buy the key safe or do you bring one?';
    const out = await d.message({ from: DRAMA_PHONE, text: `${SETTLED} ${QUESTION}` });
    const composed = d.models.calls.filter((c) => c.role === 'composer');
    expect(composed).toHaveLength(2);
    expect(composed[1]!.user).toContain('Your previous draft failed these checks');
    expect(composed[1]!.user).toContain(
      `your reply was empty, and nothing holds "${QUESTION}": answer it from the facts and the notes above`,
    );
    expect(out.result.delivered).toBe(false);
    expect(out.result.decision).toBe('hold');
    expect(out.result.composerCalls).toBe(2);
    expect(out.file.held).toHaveLength(1);
    expect(out.file.held[0]).toMatchObject({ exception: 'no_source', asked: QUESTION, approver: BEN });
    expect(out.file.flags).toEqual([expect.objectContaining({ kind: 'held', asked: QUESTION })]);
    expect(out.file.routes.at(-1)?.nets.join(' ')).toMatch(
      /belt: a question nothing held that the composer answered with nothing, twice/,
    );
    // Still no failed call: both replies came back, so nobody is paged; the card is how a person hears of it.
    expect(reports[0]!.outcome).toEqual({ verdict: 'ok', failure: null, unusable: [] });
    expect(invariantViolations(out.file)).toEqual([]);
  });

  it('a question nothing holds is answered when the reply sent back finds its answer, and nothing is held', async () => {
    const d = door({ composer: (n) => (n === 1 ? '' : 'Thanks Sam, got all that.') });
    const out = await d.message({
      from: DRAMA_PHONE,
      name: 'Sam',
      text: `${SETTLED} Do I need to buy the key safe or do you bring one?`,
    });
    expect(d.calls('composer')).toBe(2);
    expect(out.result.delivered).toBe(true);
    expect(out.received.join(' ')).toContain('got all that');
    expect(out.file.held).toEqual([]);
  });

  it('an empty reply over something a lane handed the composer is sent back once with it named, and the reply that comes back goes', async () => {
    const d = door({
      kb,
      pick: 'kb-insured',
      questions: ['are you insured?'],
      composer: (n) => (n === 1 ? '' : { reply: INSURED, kbIds: ['kb-insured'] }),
    });
    const out = await d.message({ from: DRAMA_PHONE, text: `${SETTLED} Are you insured?` });
    const composed = d.models.calls.filter((c) => c.role === 'composer');
    expect(composed).toHaveLength(2);
    expect(composed[1]!.user).toContain(
      'your reply was empty, and what the notes from scoping give you to say, the answer to "are you insured?" is still yours to say on this turn: write it',
    );
    expect(out.result.decision).toBe('send');
    expect(out.result.delivered).toBe(true);
    expect(out.result.composerCalls).toBe(2);
    expect(out.received.join(' ')).toContain(INSURED);
    expect(out.file.held).toEqual([]);
  });

  it('an empty reply where a lane handed the composer something to state, empty again when sent back, is still a composer failure held for a person', async () => {
    const d = door({ kb, pick: 'kb-insured', questions: ['are you insured?'], composer: () => '' });
    const out = await d.message({ from: DRAMA_PHONE, text: `${SETTLED} Are you insured?` });
    expect(out.result.delivered).toBe(false);
    expect(d.calls('composer')).toBe(2);
    expect(out.file.held.map((i) => i.reason).join(' ')).toMatch(
      /composer failed: the composer wrote an empty reply over the kb_answer note it was handed, again after it was sent back once/,
    );
  });

  it("a reply sent back for being empty has had the turn's one retry: refused by the guards, it is held and the composer is not called a third time", async () => {
    const d = door({
      kb,
      pick: 'kb-insured',
      questions: ['are you insured?'],
      composer: (n) =>
        n === 1 ? '' : { reply: 'Yes, fully insured, and I can do it for £40.', kbIds: ['kb-insured'] },
    });
    const out = await d.message({ from: DRAMA_PHONE, text: `${SETTLED} Are you insured?` });
    expect(d.calls('composer')).toBe(2);
    expect(out.result.delivered).toBe(false);
    expect(out.result.decision).toBe('hold');
    expect(out.file.held.map((i) => i.reason).join(' ')).toMatch(
      /guards failed on the reply sent back for being empty: /,
    );
    expect(out.file.flags.some((f) => f.kind === 'refused_reply')).toBe(true);
  });
});

describe('the light timeframe question on a real desk turn', () => {
  it('sends it once through the guards and captures the answer after the job becomes ready', async () => {
    let writes = 0;
    const d = new StubDoor({
      models: {
        router: () => routerReading(),
        specialist: () =>
          scopingReading({
            facts: SETTLED_FACTS,
            answeredSubjects: ['job', 'postcode', 'media'],
            customerTimeframe: { urgency: 'this_week', byDate: null, label: 'This week please' },
          }),
        composer: () =>
          composerWrites(
            writes++ === 0 ? 'Is this urgent or any time in the next couple of weeks?' : 'Thanks.',
          ),
      },
    });
    const first = await d.message({
      from: DRAMA_PHONE,
      text: 'Leaking kitchen tap at NG9 2AB. No photos, sorry.',
    });
    expect(first.result.delivered).toBe(true);
    expect(first.file.ledger.find((entry) => entry.subject === 'timeframe')?.askCount).toBe(1);
    expect(first.file.stage).toBe('ready');
    expect(first.file.held).toEqual([]);
    const second = await d.message({ from: DRAMA_PHONE, text: 'This week please' });
    expect(
      JSON.parse(second.file.facts.findLast((fact) => fact.key === 'customer_timeframe')!.value),
    ).toEqual({ urgency: 'this_week', byDate: null, label: 'This week please' });
    expect(second.file.ledger.find((entry) => entry.subject === 'timeframe')?.askCount).toBe(1);
    expect(second.file.ledger.find((entry) => entry.subject === 'timeframe')?.answeredAt).not.toBeNull();
  });
});
