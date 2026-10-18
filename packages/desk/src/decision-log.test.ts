/**
 * The decision log: a decision is an event on the case with ids only, a verdict is a later event
 * pointing at it, and words in the arguments are refused by the vocabulary.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordAgentDecision, reviewAgentDecision } from './decision-log';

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
          agent: 'lead',
          action: 'send_message',
          tool: 'send_message',
          arguments: { channel: 'whatsapp', bubbles: 2, template: false },
          rationale: 'The customer described the job and the location; one question remains.',
          autonomy: 'auto',
          turnId: null,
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
  });

  it('refuses a tool outside the vocabulary, words in the arguments, and a rationale of more than one line', async () => {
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
    await expect(
      record({ arguments: { lineCount: 2, catalogue: 'ratecard:v3' } }, 'k5'),
    ).resolves.toMatchObject({
      type: 'agent.decided',
    });
  });
});
