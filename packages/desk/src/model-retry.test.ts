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
import { holdItem, recordRun } from './case-file';
import { createCaseFile, loadCaseFile, openEnquiryJob, saveCaseFile } from './database-store';
import { listOpenExceptions, type OpenException } from './exceptions';
import { MODEL_RETRY_LIMIT, releaseForModelRetry } from './model-retry';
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
    missing: { kind: 'tool', name: "the lead agent's turn loop" },
    turnId,
  });
  if (!held.ok) throw new Error(held.reason);
  await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }));
  return { caseFileId: stored.file.id, itemId: held.value.id };
}

const queued = (itemId: string) =>
  t.admin<{ payload: unknown; run_at: Date; created_at: Date }>(
    "select payload, run_at, created_at from queue.jobs where business_id=$1 and type='case.model_retry' and dedupe_key=$2",
    [seeded.first.businessId, `case.model_retry:${itemId}`],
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
