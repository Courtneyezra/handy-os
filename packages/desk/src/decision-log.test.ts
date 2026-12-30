/**
 * The decision log: a decision is an event on the case with ids only, its rationale is a row the
 * event names, a verdict is a later event pointing at it, and words in the arguments are refused by
 * the vocabulary.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { eq, sql } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { readDecisionLog, recordAgentDecision, reviewAgentDecision } from './decision-log';

let t: TestDatabase;
let business: SeededBusiness;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

describe('the decision log', () => {
  it("records a decision with the agent as its actor, and a person's verdict pointing at it", async () => {
    const decided = await withBusiness(t.db, business, (scope) =>
      recordAgentDecision(scope, {
        caseFileId: business.caseFileId,
        jobId: business.jobId,
        turnId: null,
        runId: 'run_1',
        agent: 'lead',
        action: 'send_message',
        tool: 'send_message',
        arguments: { channel: 'whatsapp', bubbles: 2, template: false },
        rationale: 'The customer described the job and the location; one question remains.',
        autonomy: 'auto',
        idempotencyKey: 'run_1:step_3',
      }),
    );
    // The same decision handed over again (a retried turn) is recorded once.
    await expect(
      withBusiness(t.db, business, (scope) =>
        recordAgentDecision(scope, {
          caseFileId: business.caseFileId,
          agent: 'lead',
          action: 'send_message',
          rationale: 'again',
          autonomy: 'auto',
          idempotencyKey: 'run_1:step_3',
        }),
      ),
    ).rejects.toMatchObject({ name: 'DuplicateEventError' });
    const reviewed = await withBusiness(t.db, business, (scope) =>
      reviewAgentDecision(scope, {
        caseFileId: business.caseFileId,
        decisionEventId: decided.id,
        verdict: 'edited',
        by: partyActor(business.parties.operator),
        at: new Date('2026-10-20T09:00:00Z'),
      }),
    );
    const rows = await t.admin<{
      type: string;
      actor: string;
      subject_id: string;
      job_id: string | null;
      run_id: string | null;
      payload: unknown;
    }>(
      `select type, actor, subject_id, job_id, run_id, payload from events where id in ($1, $2) order by seq`,
      [decided.id, reviewed.id],
    );
    expect(rows).toEqual([
      {
        type: 'agent.decided',
        actor: 'agent:lead',
        subject_id: business.caseFileId,
        job_id: business.jobId,
        run_id: 'run_1',
        payload: {
          decisionId: decided.decisionId,
          agent: 'lead',
          action: 'send_message',
          tool: 'send_message',
          arguments: { channel: 'whatsapp', bubbles: 2, template: false },
          autonomy: 'auto',
          turnId: null,
          // The seeded file has finished its job, the stage the aftercare skill owns.
          skill: 'aftercare',
        },
      },
      {
        type: 'agent.decision_reviewed',
        actor: `party:${business.parties.operator}`,
        subject_id: business.caseFileId,
        job_id: null,
        run_id: null,
        payload: { decisionEventId: decided.id, verdict: 'edited' },
      },
    ]);

    // The words are in the rationale's row, named by the event, and nowhere in the event record.
    expect(
      await t.admin('select case_file_id, rationale, redacted_at from decision_rationales where id = $1', [
        decided.decisionId,
      ]),
    ).toEqual([
      {
        case_file_id: business.caseFileId,
        rationale: 'The customer described the job and the location; one question remains.',
        redacted_at: null,
      },
    ]);
    expect(
      await t.admin(
        "select type, subject_id, payload from events where subject_table = 'decision_rationales' and subject_id = $1",
        [decided.decisionId],
      ),
    ).toEqual([
      {
        type: 'agent.rationale_recorded',
        subject_id: decided.decisionId,
        payload: { caseFileId: business.caseFileId },
      },
    ]);

    // The log joins them back together, with the latest verdict.
    const log = await withBusiness(t.db, business, (scope) => readDecisionLog(scope, business.caseFileId));
    expect(log.find((entry) => entry.decisionId === decided.decisionId)).toMatchObject({
      eventId: decided.id,
      caseId: business.caseFileId,
      agent: 'lead',
      action: 'send_message',
      tool: 'send_message',
      args: { channel: 'whatsapp', bubbles: 2, template: false },
      rationale: 'The customer described the job and the location; one question remains.',
      autonomyLevel: 'auto',
      verdict: 'edited',
      reviewedAt: '2026-10-20T09:00:00.000Z',
    });
  });

  it("records a landlord's own-record chat under the landlord skill, whatever stage its file is in", async () => {
    const decided = await withBusiness(t.db, business, async (scope) => {
      // The decision's own event is the case file's event that lets the row change commit.
      await scope.tx
        .update(schema.caseFiles)
        .set({ record: sql`${schema.caseFiles.record} || '{"landlordAccount": true}'::jsonb` })
        .where(eq(schema.caseFiles.id, business.caseFileId));
      return recordAgentDecision(scope, {
        caseFileId: business.caseFileId,
        agent: 'lead',
        action: 'send_message',
        rationale: 'The landlord asked about their own record.',
        autonomy: 'auto',
        idempotencyKey: 'landlord_chat:step_1',
      });
    });
    expect(
      await t.admin('select payload->>$2 as skill from events where id = $1', [decided.id, 'skill']),
    ).toEqual([{ skill: 'landlord' }]);
  });

  it('reads a decision whose rationale was erased with its rationale as null', async () => {
    const decided = await withBusiness(t.db, business, (scope) =>
      recordAgentDecision(scope, {
        caseFileId: business.caseFileId,
        agent: 'quote',
        action: 'draft_quote',
        rationale: 'Two lines matched the rate card.',
        autonomy: 'approve',
        idempotencyKey: 'run_2:step_1',
      }),
    );
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.decisionRationales)
        .set({ rationale: '', redactedAt: new Date('2026-10-21T09:00:00Z') })
        .where(eq(schema.decisionRationales.id, decided.decisionId));
      await appendEvent(scope, {
        type: 'agent.rationale_redacted',
        actor: 'system:test',
        subjectId: decided.decisionId,
        payload: { reason: 'erasure' },
        idempotencyKey: `agent.rationale_redacted:${decided.decisionId}`,
      });
    });
    const log = await withBusiness(t.db, business, (scope) => readDecisionLog(scope, business.caseFileId));
    expect(log.find((entry) => entry.decisionId === decided.decisionId)).toMatchObject({
      action: 'draft_quote',
      rationale: null,
      verdict: 'unreviewed',
      reviewedAt: null,
    });
  });

  it('refuses a tool outside the vocabulary, words in the arguments, and a rationale of more than one line or none', async () => {
    const base = {
      caseFileId: business.caseFileId,
      agent: 'quote' as const,
      action: 'draft_quote',
      rationale: 'Two lines matched the rate card.',
      autonomy: 'auto' as const,
    };
    const record = (extra: Record<string, unknown>, key: string) =>
      withBusiness(t.db, business, (scope) =>
        recordAgentDecision(scope, { ...base, ...extra, idempotencyKey: key } as never),
      );
    await expect(record({ tool: 'set_price' }, 'k1')).rejects.toMatchObject({ name: 'InvalidEventError' });
    await expect(record({ arguments: { phone: '+447700900123' } }, 'k2')).rejects.toMatchObject({
      name: 'InvalidEventError',
    });
    await expect(
      record({ arguments: { note: 'the customer is away next week' } }, 'k3'),
    ).rejects.toMatchObject({
      name: 'InvalidEventError',
    });
    await expect(record({ rationale: 'one\ntwo' }, 'k4')).rejects.toMatchObject({
      name: 'InvalidEventError',
    });
    await expect(record({ rationale: '  ' }, 'k6')).rejects.toMatchObject({
      name: 'InvalidEventError',
    });
    await expect(
      record({ arguments: { lineCount: 2, catalogue: 'ratecard:v3' } }, 'k5'),
    ).resolves.toMatchObject({
      type: 'agent.decided',
    });
  });
});
