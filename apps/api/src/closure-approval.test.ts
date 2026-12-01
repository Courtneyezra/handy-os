import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  closeFile,
  holdItem,
  isClosed,
  createCaseFile,
  loadCaseFile,
  openEnquiryJob,
  saveCaseFile,
  listOpenExceptions,
  missingFor,
  raiseException,
  transitionJobStage,
  readCommunicationRecovery,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { resolveDeskException } from './actions/exceptions';

let t: TestDatabase;
let business: SeededBusiness;
const BY = systemActor('test');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

describe('unsupported-work approval', () => {
  it.each(
    (['held', 'escalation', 'ordinary'] as const).flatMap((kind) =>
      (['approved', 'declined', 'cleared'] as const).map((resolution) => ({ kind, resolution })),
    ),
  )('$kind $resolution closes the job and conversation only with approval', async ({ kind, resolution }) => {
    const { file } = openConversation(
      { personId: business.parties.customer, text: 'Can you repair my gas boiler?' },
      { newId: () => randomUUID() },
    );
    const { jobId, key, exceptionId, itemId } = await withBusiness(t.db, business, async (scope) => {
      const { jobId } = await openEnquiryJob(scope, {
        customerPartyId: business.parties.customer,
        by: BY,
      });
      await transitionJobStage(scope, { jobId, to: 'chat_scoping', by: BY, evidence: `case:${file.id}` });
      // A price held for a check, which the founder's desk cannot close by hand.
      await raiseException(scope, {
        kind: 'held',
        reason: 'quote_review',
        jobId,
        key: exceptionKey.quoteReview(jobId),
        context: { review: { quoteVersionId: randomUUID(), reasons: ['over_money_line'] } },
        by: BY,
      });
      const stored = await createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId,
        by: BY,
      });
      const held = holdItem(file, {
        approver: { kind: 'human', id: 'ben' },
        asked: 'Can you repair my gas boiler?',
        reason:
          kind === 'escalation'
            ? 'router_escalation: safety'
            : 'the lead agent proposes closing this case as not_serviceable; Ben approves it before the case closes',
        missing: missingFor(kind === 'ordinary' ? 'lead_flag' : 'not_serviceable_proposed'),
      });
      if (!held.ok) throw new Error(held.reason);
      await saveCaseFile(scope, stored, { by: BY });
      const card = (await listOpenExceptions(scope)).find(
        (row) =>
          row.kind === (kind === 'ordinary' ? 'held' : kind) &&
          (row.kind === 'held'
            ? row.context.recovery?.itemId === held.value.id
            : row.kind === 'escalation' && row.context.itemId === held.value.id),
      );
      if (!card) throw new Error('the proposal did not reach the queue');
      if (card.kind === 'held') {
        expect((await readCommunicationRecovery(scope, card))?.closureProposed).toBe(kind !== 'ordinary');
      }
      return { jobId, key: card.key, exceptionId: card.id, itemId: held.value.id };
    });
    const principal = {
      businessId: business.businessId,
      partyId: business.parties.operator,
      roles: ['operator' as const],
    };
    const by = partyActor(principal.partyId);
    const at = new Date('2026-10-19T12:00:00Z');
    if (kind !== 'escalation')
      await expect(resolveDeskException(t.db, principal, key, resolution, at)).rejects.toMatchObject({
        status: 400,
      });
    if (kind === 'ordinary' && resolution !== 'cleared') {
      await expect(
        resolveDeskException(t.db, principal, key, resolution, at, 'Review'),
      ).rejects.toMatchObject({ status: 400 });
    }
    const decision = kind === 'ordinary' ? 'cleared' : resolution;
    const approved = kind !== 'ordinary' && resolution === 'approved';
    expect(
      await resolveDeskException(t.db, principal, key, decision, at, 'Reviewed unsupported work'),
    ).toMatchObject({ outcome: 'resolved' });
    await expect(
      resolveDeskException(t.db, principal, key, decision, at, 'Reviewed again'),
    ).rejects.toMatchObject({ status: 404 });
    const [job] = await t.admin<{ stage: string; closed_at: Date | null }>(
      'select stage, closed_at from jobs where id = $1',
      [jobId],
    );
    expect(job!.stage).toBe(approved ? 'not_serviceable' : 'chat_scoping');
    expect(job!.closed_at ? new Date(job!.closed_at).toISOString() : null).toBe(
      approved ? at.toISOString() : null,
    );
    // The held price's card goes with the job it was for, and otherwise stays.
    const open = await withBusiness(t.db, business, listOpenExceptions);
    expect(open.some((row) => row.key === exceptionKey.quoteReview(jobId))).toBe(!approved);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, file.id));
    expect(isClosed(stored!.file.stage)).toBe(approved);
    expect(stored!.file.held).toEqual([]);
    expect(stored!.file.releases).toContainEqual(expect.objectContaining({ itemId }));
    const events = await t.admin<{ payload: { to: string; evidence: string }; actor: string }>(
      "select payload, actor from events where subject_id = $1 and type = 'job.stage_changed' and payload->>'to' = 'not_serviceable'",
      [jobId],
    );
    expect(events).toEqual(
      approved
        ? [
            {
              actor: by,
              payload: { from: 'chat_scoping', to: 'not_serviceable', evidence: `exception:${exceptionId}` },
            },
          ]
        : [],
    );
    if (approved) {
      await expect(
        withBusiness(t.db, business, (scope) =>
          transitionJobStage(scope, {
            jobId,
            to: 'chat_scoping',
            by: BY,
            evidence: `case:${file.id}`,
          }),
        ),
      ).rejects.toMatchObject({ reason: 'terminal_stage' });
    } else {
      await withBusiness(t.db, business, async (scope) => {
        const current = await loadCaseFile(scope, file.id);
        closeFile(current!.file, 'done', { why: 'test cleanup' });
        await saveCaseFile(scope, current!, { by: BY });
      });
    }
  });
});
