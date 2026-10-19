/** The decision log's field list, the review capture and the ladder's metrics (EVALS.md section 8; PRD.md section 10). */
import { describe, expect, it } from 'vitest';
import { AgentDecision, demotionDue, ladderMetrics, promotionHolds, recordVerdict } from './decision-log';

const base = {
  decisionId: 'd-1',
  agent: 'lead' as const,
  caseId: 'case:tap-001',
  action: 'scoping_message',
  tool: 'send_message' as const,
  args: { caseId: 'case:tap-001', turnId: 'turn:7' },
  rationale: 'The tap type is unknown and the budget allows a question.',
  autonomyLevel: 'auto' as const,
  segment: 'tap_replacement',
  decidedAt: '2026-11-03T09:00:00.000Z',
};

describe('AgentDecision', () => {
  it('holds the section 8 field list', () => {
    const d = AgentDecision.parse(base);
    expect(d.verdict).toBe('unreviewed');
    expect(d.reviewedAt).toBeNull();
  });

  it('parses a reader entry and preserves its event reference through review', () => {
    const readerEntry = {
      decisionId: base.decisionId,
      eventId: '00000000-0000-4000-8000-000000000001',
      caseId: base.caseId,
      agent: base.agent,
      action: base.action,
      tool: base.tool,
      args: base.args,
      rationale: base.rationale,
      autonomyLevel: base.autonomyLevel,
      decidedAt: base.decidedAt,
      verdict: 'unreviewed',
      reviewedAt: null,
    };
    const decision = AgentDecision.parse(readerEntry);
    expect(decision.eventId).toBe(readerEntry.eventId);
    const reviewed = recordVerdict(decision, 'approved', new Date('2026-11-03T09:30:00.000Z'));
    expect(reviewed.eventId).toBe(readerEntry.eventId);
    expect(reviewed.verdict).toBe('approved');
    expect(reviewed.reviewedAt).toBe('2026-11-03T09:30:00.000Z');
  });

  it('refuses contact details in the arguments, and a tool outside the vocabulary', () => {
    expect(() => AgentDecision.parse({ ...base, args: { phone: '0115 496 0000' } })).toThrow(
      /contact details/,
    );
    expect(() => AgentDecision.parse({ ...base, tool: 'set_price' })).toThrow();
  });

  it('accepts contact details in a rationale through parsing, review and ladder ingestion', () => {
    // The rationale lives in an erasable row, so it may name the person.
    const rationale = 'Contact Jo at jo@example.invalid to confirm the tap type.';
    const decision = AgentDecision.parse({ ...base, rationale });
    expect(decision.rationale).toBe(rationale);
    const reviewed = recordVerdict(decision, 'approved', new Date('2026-11-03T09:30:00.000Z'));
    expect(reviewed.rationale).toBe(rationale);
    expect(ladderMetrics([reviewed], { action: base.action })).toMatchObject({
      decisions: 1,
      reviewed: 1,
      agreementRate: 1,
    });
  });

  it('reads an erased rationale as null, and the ladder still counts the decision', () => {
    const erased = AgentDecision.parse({ ...base, rationale: null });
    expect(erased.rationale).toBeNull();
    expect(ladderMetrics([erased], { action: base.action }).decisions).toBe(1);
  });

  it('a reviewed decision carries its review time, and an unreviewed one none', () => {
    expect(() => AgentDecision.parse({ ...base, verdict: 'approved' })).toThrow(/review time/);
    const reviewed = recordVerdict(AgentDecision.parse(base), 'edited', new Date('2026-11-03T09:30:00.000Z'));
    expect(reviewed.verdict).toBe('edited');
    expect(reviewed.reviewedAt).toBe('2026-11-03T09:30:00.000Z');
  });
});

describe('the ladder', () => {
  const at = (minutes: number) => new Date(Date.parse(base.decidedAt) + minutes * 60_000);
  const decisions = [
    recordVerdict(AgentDecision.parse({ ...base, decisionId: 'a' }), 'approved', at(10)),
    recordVerdict(AgentDecision.parse({ ...base, decisionId: 'b' }), 'approved', at(30)),
    recordVerdict(AgentDecision.parse({ ...base, decisionId: 'c' }), 'edited', at(20)),
    recordVerdict(AgentDecision.parse({ ...base, decisionId: 'd' }), 'rejected', at(60), true),
    AgentDecision.parse({ ...base, decisionId: 'e' }),
    recordVerdict(
      AgentDecision.parse({ ...base, decisionId: 'f', segment: 'fence_repair' }),
      'approved',
      at(5),
    ),
  ];

  it('reads agreement, unedited and edit rates and the median approval time, per segment', () => {
    const m = ladderMetrics(decisions, { action: 'scoping_message', segment: 'tap_replacement' });
    expect(m).toMatchObject({
      decisions: 5,
      reviewed: 4,
      agreementRate: 0.75,
      uneditedRate: 0.5,
      editRate: 0.25,
      rejectRate: 0.25,
      highSeverityFailures: 1,
    });
    expect(m.approvalMinutesMedian).toBe(25);
    expect(ladderMetrics(decisions, { action: 'scoping_message' }).decisions).toBe(6);
    expect(ladderMetrics(decisions, { action: 'nothing' }).agreementRate).toBeNull();
  });

  it('promotion needs 100 consecutive reviewed cases at 90% unedited and no high-severity failure', () => {
    expect(promotionHolds(decisions, { action: 'scoping_message', segment: base.segment })).toMatchObject({
      holds: false,
      reason: '1 of 100 consecutive reviewed cases',
    });
    const many = Array.from({ length: 100 }, (_, i) =>
      recordVerdict(
        AgentDecision.parse({ ...base, decisionId: `m${i}`, caseId: `case-${i}` }),
        i < 92 ? 'approved' : 'edited',
        at(i),
      ),
    );
    expect(promotionHolds(many, { action: 'scoping_message', segment: base.segment }).holds).toBe(true);
    const slipped = [
      ...many.slice(0, 99),
      recordVerdict(
        AgentDecision.parse({ ...base, decisionId: 'z', caseId: 'case-99' }),
        'rejected',
        at(200),
        true,
      ),
    ];
    expect(promotionHolds(slipped, { action: 'scoping_message', segment: base.segment }).reason).toBe(
      '1 high-severity failures in the window',
    );
    const edited = many.map((d, i) => (i < 89 ? d : { ...d, verdict: 'edited' as const }));
    expect(promotionHolds(edited, { action: 'scoping_message', segment: base.segment }).reason).toBe(
      'unedited 89%, under 90%',
    );
  });

  it('demotion is due on a rejection or a high-severity failure after promotion', () => {
    expect(demotionDue(decisions, { action: 'scoping_message', since: at(50) })).toBe(true);
    expect(demotionDue(decisions, { action: 'scoping_message', since: at(70) })).toBe(false);
  });
});
