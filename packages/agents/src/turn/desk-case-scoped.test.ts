/**
 * Ben's mark that a case is scoped, as the lead agent's case reads it (PRD.md requirement 12): the
 * gate passes on the brief as it stands, and the quoter's questions reopening the gate take it off.
 */
import { describe, expect, it } from 'vitest';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { quoterReopensSpent, reopenCaseGate } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { gate } from '@handy-os/domain';
import { gateBriefOf, leadCaseOf } from './desk-case';

const NOW = new Date('2026-10-06T10:00:00Z');

function scopingCase() {
  const { file, turn } = openConversation(
    { personId: 'person-1', text: 'Our kitchen tap leaks and I cannot tell what kind it is. NG9 2AB.' },
    { now: () => NOW },
  );
  file.stage = 'scoping';
  file.job.type = 'kitchen tap leak';
  file.job.location = 'NG9 2AB';
  return { file, turn, party: file.parties[0]! };
}

describe("Ben's mark on the lead agent's case", () => {
  it('passes the gate on a brief that is missing fields', () => {
    const { file, turn, party } = scopingCase();
    const read = () => leadCaseOf(file, turn, party, { now: NOW, jobId: null });
    const brief = (c = read()) => ({ ...c, brief: { ...c.brief, category: 'tap_replacement' } });

    expect(read().benMarkedScoped).toBe(false);
    expect(gate(GATE_TAXONOMY, gateBriefOf(brief())).verdict).toBe('fail');

    file.benMarkedScoped = { by: 'party:ben', at: NOW.toISOString() };
    expect(read().benMarkedScoped).toBe(true);
    expect(gate(GATE_TAXONOMY, gateBriefOf(brief()))).toMatchObject({
      verdict: 'pass',
      reason: 'ben_marked_scoped',
      next: 'quote',
    });
  });

  it("is taken off when the quoter's questions reopen the gate", () => {
    const { file } = scopingCase();
    file.benMarkedScoped = { by: 'party:ben', at: NOW.toISOString() };
    const reopened = reopenCaseGate(file, {
      versionId: 'version-1',
      fields: [{ key: 'tap_type', label: 'Which kind of tap is it?', evidence: 'photo', minConfidence: 0.7 }],
    });
    expect(reopened.ok).toBe(true);
    expect(file.benMarkedScoped).toBeNull();
    // The case's one reopen is spent: a later draft is not held for answers.
    expect(file.gateReopens).toBe(1);
    expect(quoterReopensSpent(file)).toBe(true);
    expect(quoterReopensSpent({})).toBe(false);
  });
});
