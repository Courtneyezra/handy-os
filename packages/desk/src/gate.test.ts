/**
 * The gate on the decision log (WP4): a verdict and a reopen are `agent.decided` events with ids
 * only, the quoter's high-impact questions reopen the gate with only their fields remaining, and
 * gate precision is read back from the decision log and the quote's own events.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { appendEvent, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { gate, reopenGate, type GateBriefInput } from '@handy-os/domain';
import { approveOrEditQuote } from '@handy-os/quoting';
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

const verdict = (scope: BusinessScope, brief: GateBriefInput, key: string, at?: Date) =>
  recordGateDecision(scope, {
    kind: 'verdict',
    ...(at ? { at } : {}),
    caseFileId: business.caseFileId,
    jobId: business.jobId,
    result: gate(GATE_TAXONOMY, brief),
    rationale: 'The brief was checked against the tap category.',
    autonomy: 'auto',
    idempotencyKey: key,
  });

describe('gate reopens on quoter questions', () => {
  it('records a pass, a reopen with only the quoter fields, then a pass once they are answered', async () => {
    const first = await withBusiness(t.db, business, (scope) =>
      verdict(scope, tapBrief, 'gate:1', new Date('2026-10-12T08:00:00Z')),
    );
    expect(first.type).toBe('agent.decided');
    expect(await precisionNow()).toMatchObject({ overall: { passes: 1, pending: 1, precision: 0 } });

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
        at: new Date('2026-10-13T08:00:00Z'),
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
    await withBusiness(t.db, business, (scope) =>
      verdict(scope, reopened, 'gate:2', new Date('2026-10-13T09:00:00Z')),
    );

    const answered: GateBriefInput = {
      ...reopened,
      fields: { ...reopened.fields, isolation_valve: { value: true, confidence: 0.9, revision: 4 } },
      questionsAsked: 3,
    };
    await withBusiness(t.db, business, (scope) =>
      verdict(scope, answered, 'gate:3', new Date('2026-10-14T08:00:00Z')),
    );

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
    const editedId = business.quoteVersionId;
    await withBusiness(t.db, business, async (scope) => {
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
      precision: 1 / 2,
    });
  });

  it('retains later reopens and replacement passes outside either window boundary', async () => {
    for (const window of [
      { to: new Date('2026-10-13T00:00:00Z') },
      { from: new Date('2026-10-12T00:00:00Z'), to: new Date('2026-10-13T00:00:00Z') },
    ]) {
      const result = await withBusiness(t.db, business, (scope) =>
        readGatePrecision(scope, { ...window, minorEditMaxTotalChange: 0.1 }),
      );
      expect(result.overall).toMatchObject({ passes: 1, reopened: 1, sent: 0, precision: 0 });
    }
    const later = await withBusiness(t.db, business, (scope) =>
      readGatePrecision(scope, { from: new Date('2026-10-14T00:00:00Z'), minorEditMaxTotalChange: 0.1 }),
    );
    expect(later.overall).toMatchObject({ passes: 1, sent: 1, precise: 1, precision: 1 });
  });

  it('treats replacing a line in the same category as major, using persisted line identities', async () => {
    const db = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(db.db)).first;
      await withBusiness(db.db, seeded, (scope) =>
        recordGateDecision(scope, {
          kind: 'verdict',
          caseFileId: seeded.caseFileId,
          jobId: seeded.jobId,
          result: gate(GATE_TAXONOMY, tapBrief),
          rationale: 'The brief is ready for pricing.',
          autonomy: 'auto',
          idempotencyKey: 'replacement:pass',
        }),
      );
      const edited = await approveOrEditQuote(db.db, seeded, {
        versionId: seeded.quoteVersionId,
        byPartyId: seeded.parties.operator,
        edit: {
          lines: [
            { lineKey: 'line_1', remove: true },
            { lineKey: 'replacement', add: { skuCode: 'TAP-CARTRIDGE-01', unitCount: 1 } },
          ],
        },
      });
      expect(edited.status).toBe('approved');
      const versions = await withBusiness(db.db, seeded, async (scope) => {
        const lines = await scope.tx.query.quoteLines.findMany({
          where: (l, { inArray }) => inArray(l.quoteVersionId, [seeded.quoteVersionId, edited.versionId]),
        });
        return [seeded.quoteVersionId, edited.versionId].map((id) =>
          lines
            .filter((l) => l.quoteVersionId === id)
            .map((l) => l.category)
            .sort(),
        );
      });
      expect(versions[0]).toEqual(versions[1]);
      const result = await withBusiness(db.db, seeded, (scope) =>
        readGatePrecision(scope, { minorEditMaxTotalChange: 100 }),
      );
      expect(result.overall).toMatchObject({ passes: 1, sent: 1, precise: 0, precision: 0 });
    } finally {
      await db.close();
    }
  });

  it("records a reopen whose key came from the quoter's words as a short identifier", async () => {
    // The captain's bench, 23 Oct 2026: a free-text field once made this decision unrecordable.
    const db = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(db.db)).first;
      await withBusiness(db.db, seeded, (scope) =>
        recordGateDecision(scope, {
          kind: 'reopen',
          caseFileId: seeded.caseFileId,
          jobId: seeded.jobId,
          category: 'odd_jobs',
          taxonomyVersion: GATE_TAXONOMY.version,
          reopened: [
            {
              key: 'Fit three internal doors',
              label: 'Are the doors pre-hung?',
              evidence: 'answer',
              minConfidence: 0.7,
            },
          ],
          rationale: "The quoter's high-impact questions reopened the gate.",
          autonomy: 'auto',
          idempotencyKey: 'bench:reopen',
        }),
      );
      const log = await withBusiness(db.db, seeded, (scope) => readDecisionLog(scope, seeded.caseFileId));
      expect(log.find((d) => d.action === 'gate.reopen')?.args).toMatchObject({
        fields: 1,
        field1: 'fit_three_internal_doors',
      });
    } finally {
      await db.close();
    }
  });

  it('reads only the passes in the window', async () => {
    const future = new Date(Date.now() + 86_400_000);
    const none = await withBusiness(t.db, business, (scope) =>
      readGatePrecision(scope, { from: future, minorEditMaxTotalChange: 0.1 }),
    );
    expect(none.overall.passes).toBe(0);
  });
});
