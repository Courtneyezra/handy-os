/**
 * The gate on the decision log (WP4): a verdict and a reopen are `agent.decided` events with ids
 * only, the quoter's high-impact questions reopen the gate with only their fields remaining, and
 * gate precision is read back from the decision log and the quote's own events.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_TAXONOMY, type EventPayload } from '@handy-os/contracts';
import { appendEvent, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { gate, reopenGate, type GateBriefInput } from '@handy-os/domain';
import { readDecisionLog } from './decision-log';
import { readGatePrecision, recordGateDecision } from './gate';

let t: TestDatabase;
let business: SeededBusiness;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const tapBrief: GateBriefInput = {
  category: 'tap_replacement',
  fields: {
    job_type: { value: 'replace kitchen tap', confidence: 0.9, revision: 1 },
    tap_type: { value: 'mixer', confidence: 0.85, revision: 2 },
    under_sink_access: { value: true, confidence: 0.8, revision: 2 },
  },
  questionsAsked: 2,
};

const precisionNow = () =>
  withBusiness(t.db, business, (scope) =>
    readGatePrecision(scope, { minorEditMaxTotalChange: GATE_TAXONOMY.minorEditMaxTotalChange }),
  );

const verdict = (scope: BusinessScope, brief: GateBriefInput, key: string) =>
  recordGateDecision(scope, {
    kind: 'verdict',
    caseFileId: business.caseFileId,
    jobId: business.jobId,
    result: gate(GATE_TAXONOMY, brief),
    rationale: 'The brief was checked against the tap category.',
    autonomy: 'auto',
    idempotencyKey: key,
  });

describe('gate reopens on quoter questions', () => {
  it('records a pass, a reopen with only the quoter fields, then a pass once they are answered', async () => {
    const first = await withBusiness(t.db, business, (scope) => verdict(scope, tapBrief, 'gate:1'));
    expect(first.type).toBe('agent.decided');
    expect(await precisionNow()).toMatchObject({ overall: { passes: 1, pending: 1, precision: null } });

    // The quote agent's draft carries one high-impact question and one low one.
    const { brief: reopened, reopened: fields } = reopenGate(
      GATE_TAXONOMY,
      tapBrief,
      [
        {
          id: 'q1',
          question: 'Is there an isolation valve under the sink?',
          impact: 'high',
          field: 'isolation_valve',
        },
        { id: 'q2', question: 'Chrome or brushed steel?', impact: 'low' },
      ],
      { revision: 3 },
    );
    expect(fields.map((f) => f.key)).toEqual(['isolation_valve']);
    await withBusiness(t.db, business, (scope) =>
      recordGateDecision(scope, {
        kind: 'reopen',
        caseFileId: business.caseFileId,
        jobId: business.jobId,
        category: 'tap_replacement',
        taxonomyVersion: GATE_TAXONOMY.version,
        reopened: fields,
        rationale: 'The quoter needs to know about the isolation valve before pricing.',
        autonomy: 'auto',
        idempotencyKey: 'gate:reopen:1',
      }),
    );
    const failing = gate(GATE_TAXONOMY, reopened);
    expect(failing).toMatchObject({ verdict: 'fail', next: 'ask', reopened: true });
    expect(failing.missing.map((m) => m.key)).toEqual(['isolation_valve']);
    await withBusiness(t.db, business, (scope) => verdict(scope, reopened, 'gate:2'));

    const answered: GateBriefInput = {
      ...reopened,
      fields: { ...reopened.fields, isolation_valve: { value: true, confidence: 0.9, revision: 4 } },
      questionsAsked: 3,
    };
    await withBusiness(t.db, business, (scope) => verdict(scope, answered, 'gate:3'));

    const log = await withBusiness(t.db, business, (scope) => readDecisionLog(scope, business.caseFileId));
    const gateLog = log.filter((d) => d.action.startsWith('gate.'));
    expect(gateLog.map((d) => [d.agent, d.action])).toEqual([
      ['lead', 'gate.pass'],
      ['quote', 'gate.reopen'],
      ['lead', 'gate.fail'],
      ['lead', 'gate.pass'],
    ]);
    expect(gateLog[1]!.args).toEqual({
      category: 'tap_replacement',
      taxonomyVersion: GATE_TAXONOMY.version,
      fields: 1,
      field1: 'isolation_valve',
    });
    expect(gateLog[2]!.args).toMatchObject({
      reason: 'fields_missing',
      next: 'ask',
      missing: 1,
      reopened: true,
    });
    // The first pass was reopened; the second waits for its quote.
    expect((await precisionNow()).perCategory.tap_replacement).toMatchObject({
      passes: 2,
      reopened: 1,
      pending: 1,
      sent: 0,
    });
  });

  it('counts a pass as precise when the handyman approves the draft with a minor edit', async () => {
    // The handyman edits the seeded draft's times: a second version, the same lines, 5% more.
    const editedId = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      const lines = await scope.tx.query.events.findMany({
        where: (e, { and, eq }) => and(eq(e.type, 'quote.line_priced'), eq(e.jobId, business.jobId)),
      });
      for (const line of lines) {
        const p = line.payload as EventPayload<'quote.line_priced'>;
        await appendEvent(scope, {
          type: 'quote.line_priced',
          actor: 'system:test',
          subjectId: randomUUID(),
          payload: { ...p, quoteVersionId: editedId },
          idempotencyKey: `test:line:${editedId}:${p.position}`,
          jobId: business.jobId,
        });
      }
      await appendEvent(scope, {
        type: 'quote.version_approved',
        actor: 'system:test',
        subjectId: editedId,
        payload: {
          quoteId: business.quoteId,
          versionNo: 2,
          totalPence: 16_485,
          depositPence: 6_000,
          envelope: 'inside',
        },
        idempotencyKey: `test:approved:${editedId}`,
        jobId: business.jobId,
      });
    });
    expect((await precisionNow()).perCategory.tap_replacement).toMatchObject({
      passes: 2,
      reopened: 1,
      pending: 0,
      sent: 1,
      precise: 1,
      precision: 1,
    });
  });

  it('reads only the passes in the window', async () => {
    const future = new Date(Date.now() + 86_400_000);
    const none = await withBusiness(t.db, business, (scope) =>
      readGatePrecision(scope, { from: future, minorEditMaxTotalChange: 0.1 }),
    );
    expect(none.overall.passes).toBe(0);
  });
});
