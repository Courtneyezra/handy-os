/**
 * A turn the model could not answer is run again by itself, a bounded number of times, and the
 * release that lets it run is the rule's, never Ben's. Over the embedded test Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { appendTurn, holdItem, recordRun, type CaseFile, type HoldRelease } from './case-file';
import { createCaseFile, loadCaseFile, openEnquiryJob, saveCaseFile } from './database-store';
import {
  clearDeskModelUnavailable,
  listOpenExceptions,
  resolveException,
  type OpenException,
} from './exceptions';
import { MISSING_FOR } from './hold-reasons';
import {
  DRAFT_START_HOLD,
  MODEL_RETRY_LIMIT,
  isModelRetry,
  modelFailureIsTransient,
  releaseForDraftRetry,
  releaseForModelRetry,
} from './model-retry';
import { openConversation } from './testing';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A kept conversation whose first turn the model failed `failedRuns` times, held for Ben. */
async function failedTurn(failedRuns: number) {
  const partyId = seeded.first.parties.admin;
  const { file } = openConversation(
    { personId: partyId, text: 'The floorboards in the hall are loose' },
    {
      newId: (prefix) =>
        prefix === 'case' || prefix === 'turn' ? randomUUID() : `${prefix}_${randomUUID()}`,
    },
  );
  const stored = await inBusiness(async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    return createCaseFile(scope, {
      file,
      conversationId: seeded.first.conversationId,
      partyId,
      jobId,
      by: TEST,
    });
  });
  const turnId = stored.file.turns[0]!.id;
  for (let n = 0; n < failedRuns; n++) {
    const run = recordRun(stored.file, {
      runId: `run_${randomUUID()}`,
      turnId,
      kind: 'turn',
      decision: 'hold',
      calls: [],
      failures: [
        {
          role: 'lead',
          model: 'm',
          error: 'the gateway answered 500: Internal Server Error',
          kind: 'provider',
        },
      ],
    });
    if (!run.ok) throw new Error(run.reason);
  }
  const held = holdItem(stored.file, {
    approver: { kind: 'human', id: 'ben' },
    asked: 'The floorboards in the hall are loose',
    reason: "the lead agent's turn failed (the gateway answered 500); nothing was sent",
    missing: MISSING_FOR.lead_turn_failed,
    turnId,
  });
  if (!held.ok) throw new Error(held.reason);
  await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }));
  return { caseFileId: stored.file.id, itemId: held.value.id };
}

const queued = (itemId: string) =>
  t.admin<{ payload: unknown; run_at: Date; created_at: Date }>(
    "select payload, run_at, created_at from queue.jobs where business_id=$1 and type='case.model_retry' and payload->>'itemId'=$2",
    [seeded.first.businessId, itemId],
  );

const cardFor = async (itemId: string) =>
  (await inBusiness(listOpenExceptions)).find(
    (row): row is OpenException<'held'> => row.kind === 'held' && row.context.recovery?.itemId === itemId,
  );

// The founder's decision of 18 Nov 2026 (revisiting ruling 170): no card while a retry is still to
// come; the customer's holding line is queued instead, and Ben is carded once the retries are spent.
it('queues a run of the failed turn a couple of minutes on and the holding line, with no card for Ben', async () => {
  const { caseFileId, itemId } = await failedTurn(1);
  const [job] = await queued(itemId);
  expect(job?.payload).toEqual({ caseFileId, itemId });
  const wait = new Date(job!.run_at).getTime() - Date.now();
  expect(wait).toBeGreaterThan(60 * 1000);
  expect(wait).toBeLessThanOrEqual(2 * 60 * 1000);
  expect(await cardFor(itemId)).toBeUndefined();
  expect(
    await t.admin("select payload from queue.jobs where business_id=$1 and type='desk.holding_line'", [
      seeded.first.businessId,
    ]),
  ).not.toEqual([]);
});

it('releases the item by the rule, clears the card, and says yes again when the queue repeats the job', async () => {
  const { caseFileId, itemId } = await failedTurn(1);
  const at = new Date();
  expect(await inBusiness((scope) => releaseForModelRetry(scope, { caseFileId, itemId, at }))).toBe(true);
  const read = await inBusiness((scope) => loadCaseFile(scope, caseFileId));
  expect(read!.file.held.some((i) => i.id === itemId)).toBe(false);
  const release = read!.file.releases.find((r) => r.itemId === itemId);
  expect(release?.approver).toEqual({ kind: 'rules', id: 'model-retry', then: { kind: 'human', id: 'ben' } });
  expect(await cardFor(itemId)).toBeUndefined();
  expect(await inBusiness((scope) => releaseForModelRetry(scope, { caseFileId, itemId, at }))).toBe(true);
});

it('leaves an item a person already answered alone', async () => {
  const { caseFileId } = await failedTurn(1);
  expect(
    await inBusiness((scope) =>
      releaseForModelRetry(scope, { caseFileId, itemId: 'held_not_there', at: new Date() }),
    ),
  ).toBe(false);
});

it('stops retrying once the same turn has failed past the limit, and the card stays for Ben', async () => {
  const { itemId } = await failedTurn(MODEL_RETRY_LIMIT + 1);
  expect(await queued(itemId)).toEqual([]);
  expect((await cardFor(itemId))?.context.recovery?.failureKind).toBe('model_failure');
});

const REASON = "the lead agent's turn failed (the gateway answered 500); nothing was sent";

/** The turn's run fails again: the lead agent's turn loop holds a NEW item, under a new id, on the same turn. */
async function failsAgain(
  caseFileId: string,
  status: number | null = 500,
  asksNothing = false,
): Promise<string> {
  return inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    const held = holdItem(stored.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'The floorboards in the hall are loose',
      reason: REASON,
      missing: MISSING_FOR.lead_turn_failed,
      turnId: stored.file.turns[0]!.id,
      modelFailure: { status, ...(asksNothing ? { asksNothing: true as const } : {}) },
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, stored, { by: TEST });
    return held.value.id;
  });
}

const retriesOfCase = (caseFileId: string) =>
  t.admin<{ payload: { itemId: string }; dedupe_key: string }>(
    "select payload, dedupe_key from queue.jobs where business_id=$1 and type='case.model_retry' and payload->>'caseFileId'=$2 order by run_at",
    [seeded.first.businessId, caseFileId],
  );

const modelCards = async () =>
  (await inBusiness(listOpenExceptions)).filter((row) => row.reason === 'communication_model_failure');
const alert = async () =>
  (await inBusiness(listOpenExceptions)).find(
    (row): row is OpenException<'held'> => row.kind === 'held' && row.reason === 'desk_model_unavailable',
  );

/** Every test here shares the one seeded conversation: close the cards an earlier one left on it. */
async function settle() {
  await inBusiness(async (scope) => {
    for (const card of await listOpenExceptions(scope))
      if (card.reason === 'communication_model_failure' || card.reason === 'desk_model_unavailable')
        await resolveException(scope, { key: card.key, resolution: 'cleared', keepHold: true, by: TEST });
  });
}

// 24 Nov 2026: each failed run held a new item under a new id, and the limit was counted an item.
it('stops at the limit when every run of the turn fails and holds a new item under a new id', async () => {
  await settle();
  const { caseFileId, itemId } = await failedTurn(1);
  let current = itemId;
  for (let run = 1; run <= MODEL_RETRY_LIMIT; run++) {
    expect(await modelCards()).toEqual([]);
    expect(
      await inBusiness((scope) =>
        releaseForModelRetry(scope, { caseFileId, itemId: current, at: new Date() }),
      ),
    ).toBe(true);
    current = await failsAgain(caseFileId);
  }
  // Three runs by the rule, one a wait, and the item the third left held queues nothing more.
  const jobs = await retriesOfCase(caseFileId);
  expect(jobs).toHaveLength(MODEL_RETRY_LIMIT);
  expect(jobs.some((job) => job.payload.itemId === current)).toBe(false);
  expect(new Set(jobs.map((job) => job.dedupe_key)).size).toBe(MODEL_RETRY_LIMIT);
  // One card for the conversation, for the item still held.
  const cards = await modelCards();
  expect(cards).toHaveLength(1);
  expect(cards[0]!.kind === 'held' && cards[0]!.context.recovery?.itemId).toBe(current);
  // A person releasing it and the turn failing once more is not a fresh three: the turn is spent.
  await inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    stored.file.held = [];
    await saveCaseFile(scope, stored, { by: TEST });
  });
  const again = await failsAgain(caseFileId);
  expect((await retriesOfCase(caseFileId)).some((job) => job.payload.itemId === again)).toBe(false);
  expect(await modelCards()).toHaveLength(1);
});

// The founder's follow-up cadence (30 Nov 2026): only a reply that answers a question times the
// quote's follow-ups again. The turn the rule runs again is not read again, so its release carries
// the case router's reading of it: a thanks stays a thanks on the run.
it.each([
  ['a thanks', true],
  ['a question', false],
] as const)("keeps on the rule's release whether the turn asked nothing: %s", async (_, asksNothing) => {
  await settle();
  const first = await failedTurn(0);
  const { caseFileId } = first;
  await inBusiness((scope) => releaseForModelRetry(scope, { ...first, at: new Date() }));
  const itemId = await failsAgain(caseFileId, 503, asksNothing);
  expect(
    await inBusiness((scope) => releaseForModelRetry(scope, { caseFileId, itemId, at: new Date() })),
  ).toBe(true);
  const read = await inBusiness((scope) => loadCaseFile(scope, caseFileId));
  const release = read!.file.releases.find((r) => r.itemId === itemId)!;
  expect(isModelRetry(release)).toBe(true);
  expect(release.asksNothing).toBe(asksNothing ? true : undefined);
});

it('reads a refusal no retry cures from its status, never its words', () => {
  for (const status of [null, undefined, 408, 425, 429, 500, 502, 503, 504, 529])
    expect(modelFailureIsTransient(status)).toBe(true);
  for (const status of [400, 401, 402, 403, 404, 413, 422])
    expect(modelFailureIsTransient(status)).toBe(false);
});

it('queues no retry for a turn refused for want of credit, cards it once and raises the one alert', async () => {
  await settle();
  const { caseFileId } = await failedTurn(0);
  const jobsBefore = (await retriesOfCase(caseFileId)).length;
  // The item `failedTurn` holds carries no status; this one is the same turn refused with a 402.
  await inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    stored.file.held = [];
    await saveCaseFile(scope, stored, { by: TEST });
  });
  const itemId = await failsAgain(caseFileId, 402);
  const jobs = await retriesOfCase(caseFileId);
  expect(jobs).toHaveLength(jobsBefore);
  expect(jobs.some((job) => job.payload.itemId === itemId)).toBe(false);
  const raised = await alert();
  expect(raised).toMatchObject({
    key: 'desk_model_unavailable',
    urgency: 100,
    assignee: 'founder',
    conversationId: seeded.first.conversationId,
  });
  expect(raised!.context.deskModel?.status).toBe(402);
  expect(raised!.context.deskModel?.conversations).toBe(1);
  // Nothing of the customer's is on it: a status and a count.
  expect(Object.keys(raised!.context)).toEqual(['deskModel']);
  expect(await modelCards()).toHaveLength(1);

  // Refused again, on this conversation or any other: still the one alert.
  await failsAgain((await failedTurn(0)).caseFileId, 402);
  const all = (await inBusiness(listOpenExceptions)).filter((row) => row.reason === 'desk_model_unavailable');
  expect(all).toHaveLength(1);
  expect(all[0]!.id).toBe(raised!.id);

  // The next turn the models answer ends it; with none open, clearing is a no-op.
  expect((await inBusiness((scope) => clearDeskModelUnavailable(scope)))?.id).toBe(raised!.id);
  expect(await alert()).toBeUndefined();
  expect(await inBusiness((scope) => clearDeskModelUnavailable(scope))).toBeNull();
});

// ---------------------------------------------------------------- a price draft that did not start
// A bug fix: a draft the model could not write was never run again. It is, until something overtakes it.

/** A ready case held because its draft did not start, as the turn loop holds it. */
async function draftHeld(modelFailure?: { status: number | null }, failedRuns = 0) {
  const { caseFileId } = await failedTurn(failedRuns);
  const itemId = await inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    stored.file.held = [];
    const cleared = await saveCaseFile(scope, stored, { by: TEST });
    const held = holdItem(cleared.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'The floorboards in the hall are loose',
      reason: `${DRAFT_START_HOLD}(the gateway answered 503: Service Unavailable)`,
      missing: MISSING_FOR.lead_turn_failed,
      turnId: cleared.file.turns[0]!.id,
      ...(modelFailure ? { modelFailure } : {}),
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, cleared, { by: TEST });
    return held.value.id;
  });
  return { caseFileId, itemId };
}

const draftJobs = (itemId: string) =>
  t.admin(
    "select status from queue.jobs where business_id=$1 and type='case.draft_retry' and payload->>'itemId'=$2",
    [seeded.first.businessId, itemId],
  );

it.each<[string, (file: CaseFile) => void]>([
  ['the case has a quote', (file) => void (file.job.quoteRef = 'a7f3k2m9')],
  [
    'the customer has written again',
    (file) => {
      const added = appendTurn(file, {
        ...file.turns[0]!,
        id: randomUUID(),
        at: new Date(Date.parse(file.turns[0]!.at) + 60_000).toISOString(),
        body: 'Any news on a price?',
      });
      if (!added.ok) throw new Error(added.reason);
    },
  ],
])('stops running a draft again once %s, and cards Ben', async (_name, overtake) => {
  await settle();
  const { caseFileId, itemId } = await draftHeld({ status: 503 });
  expect(await draftJobs(itemId)).toEqual([{ status: 'pending' }]);
  expect(await cardFor(itemId)).toBeUndefined();

  await inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    overtake(stored.file);
    await saveCaseFile(scope, stored, { by: TEST });
  });
  expect((await cardFor(itemId))?.context.recovery?.failureKind).toBe('model_failure');
  expect(
    await inBusiness((scope) => releaseForDraftRetry(scope, { caseFileId, itemId, at: new Date() })),
  ).toBe(false);
  const read = await inBusiness((scope) => loadCaseFile(scope, caseFileId));
  expect(read!.file.held.map((item) => item.id)).toEqual([itemId]);
});

it('cards a draft that failed for a reason of its own at once, with no run queued', async () => {
  await settle();
  const { itemId } = await draftHeld();
  expect(await draftJobs(itemId)).toEqual([]);
  expect((await cardFor(itemId))?.context.recovery?.failureKind).toBe('unresolved_hold');
  expect(await alert()).toBeUndefined();
});

// HAO-1434: Zaid's draft was cut off at the model, then its retry stopped at the gate. The turn had a
// failed run, but this hold is the gate's and Ben's card must not read as a model failure.
it("labels a draft hold with no model failure of its own as unresolved even when the turn's model failed earlier", async () => {
  await settle();
  const { itemId } = await draftHeld(undefined, 1);
  expect((await cardFor(itemId))?.context.recovery?.failureKind).toBe('unresolved_hold');
});

// The eight conversations of 24 Nov 2026: hundreds of the rule's releases of one turn already on the
// file, written before a release kept its turn, and one more run queued for the item held now.
it('runs nothing further for a file that already looped, and drops its surplus releases', async () => {
  await settle();
  const { caseFileId, itemId } = await failedTurn(1);
  const looped = await inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    const turn = stored.file.turns[0]!.id;
    const human: HoldRelease = {
      itemId: 'held_by_ben',
      approver: { kind: 'human', id: 'ben' },
      words: 'Done',
      at: new Date().toISOString(),
      reason: 'callback: asked for a call',
      turnsBefore: 1,
      asksBefore: {} as HoldRelease['asksBefore'],
    };
    stored.file.releases.push(human);
    for (let n = 0; n < 400; n++) {
      const id = `held_loop_${n}`;
      stored.file.flags.push({
        id: `flag_loop_${n}`,
        at: new Date().toISOString(),
        kind: 'held',
        itemId: id,
        asked: 'The floorboards in the hall are loose',
        reason: REASON,
        missing: MISSING_FOR.lead_turn_failed,
        turnId: turn,
      });
      stored.file.releases.push({
        itemId: id,
        approver: { kind: 'rules', id: 'model-retry', then: { kind: 'human', id: 'ben' } },
        words: 'Run again by itself after the model could not answer',
        at: new Date().toISOString(),
        reason: REASON,
        turnsBefore: 1,
        asksBefore: {} as HoldRelease['asksBefore'],
      });
    }
    // Written as the old code wrote it: straight to the row, with no projection of the holds.
    return { turn, record: JSON.stringify(stored.file) };
  });
  await t.admin('SET session_replication_role = replica');
  try {
    await t.admin('update case_files set record = $1::jsonb where business_id = $2 and id = $3', [
      looped.record,
      seeded.first.businessId,
      caseFileId,
    ]);
  } finally {
    await t.admin('SET session_replication_role = origin');
  }
  const jobsBefore = await retriesOfCase(caseFileId);

  // The run already queued for the held item falls due: nothing is released and no model is called.
  expect(
    await inBusiness((scope) => releaseForModelRetry(scope, { caseFileId, itemId, at: new Date() })),
  ).toBe(false);
  const read = (await inBusiness((scope) => loadCaseFile(scope, caseFileId)))!.file;
  expect(read.held.map((item) => item.id)).toEqual([itemId]);
  expect(read.releases.filter((r) => r.approver.kind === 'rules')).toHaveLength(MODEL_RETRY_LIMIT);
  expect(read.releases.filter((r) => r.approver.kind === 'human').map((r) => r.itemId)).toEqual([
    'held_by_ben',
  ]);
  expect(await retriesOfCase(caseFileId)).toEqual(jobsBefore);
  expect((await cardFor(itemId))?.context.recovery?.failureKind).toBe('model_failure');
  // And the queue repeating the job changes nothing.
  expect(
    await inBusiness((scope) => releaseForModelRetry(scope, { caseFileId, itemId, at: new Date() })),
  ).toBe(false);
  expect(await retriesOfCase(caseFileId)).toEqual(jobsBefore);
});

/** The customer writes again a minute on and, where `answered`, a reply to that message goes. */
async function writesAgain(caseFileId: string, answered: boolean, prepare?: (file: CaseFile) => void) {
  await inBusiness(async (scope) => {
    const stored = (await loadCaseFile(scope, caseFileId))!;
    prepare?.(stored.file);
    const first = stored.file.turns[0]!;
    const at = new Date(Date.parse(first.at) + 60_000).toISOString();
    const asked = appendTurn(stored.file, { ...first, id: randomUUID(), at, body: 'Any news on a price?' });
    if (!asked.ok) throw new Error(asked.reason);
    if (answered) {
      const reply = appendTurn(stored.file, {
        id: randomUUID(),
        at,
        partyId: first.partyId,
        channel: first.channel,
        direction: 'outbound',
        kind: 'text',
        media: [],
        body: 'We are working your price out now.',
        runId: `run_${randomUUID()}`,
        approver: 'ben',
        answers: [asked.value.id],
      });
      if (!reply.ok) throw new Error(reply.reason);
    }
    await saveCaseFile(scope, stored, { by: TEST });
  });
  return (await inBusiness((scope) => loadCaseFile(scope, caseFileId)))!.file;
}

// The owner's approved plan: a failed turn's hold releases when a later reply in the conversation goes.
it('releases a failed turn’s item and its card once a later message has been answered', async () => {
  await settle();
  const { caseFileId, itemId } = await failedTurn(MODEL_RETRY_LIMIT + 1);
  const waiting = await writesAgain(caseFileId, false);
  expect(waiting.held.map((item) => item.id)).toEqual([itemId]);
  expect(await cardFor(itemId)).toBeDefined();

  const answered = await writesAgain(caseFileId, true);
  expect(answered.held).toEqual([]);
  expect(answered.releases.find((release) => release.itemId === itemId)?.approver).toEqual({
    kind: 'rules',
    id: 'later-reply',
    then: { kind: 'human', id: 'ben' },
  });
  expect(await cardFor(itemId)).toBeUndefined();
});

it('leaves a failed turn still owed a run to that run, and a named matter to Ben', async () => {
  await settle();
  const { caseFileId, itemId } = await failedTurn(1);
  const file = await writesAgain(caseFileId, true, (kept) => {
    kept.held[0]!.modelFailure = { status: 500 };
    const complaint = holdItem(kept, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'The floorboards in the hall are loose',
      reason: 'complaint: the last visit',
      missing: MISSING_FOR.lead_turn_failed,
      turnId: kept.turns[0]!.id,
      exception: 'complaint',
    });
    if (!complaint.ok) throw new Error(complaint.reason);
  });
  expect(file.held.map((item) => item.reason)).toEqual([REASON, 'complaint: the last visit']);
  expect(file.held[0]!.id).toBe(itemId);
});
