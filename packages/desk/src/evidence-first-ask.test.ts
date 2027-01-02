import { describe, expect, it } from 'vitest';
import type { ScopingAssessment } from '@handy-os/contracts';
import { ask, askBurden, open, type CaseFile } from './index';
import { assumeBounded, holdAtLimit, materialAsks, withinLimits } from './evidence-first-ask';
import { reopenCaseGate } from './gate';

// HAO-1988 part evidence-first-asks: the rulebook's S16 limits, read from the ask ledger.
function file(): CaseFile {
  const opened = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: {
      at: '2026-10-09T10:00:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Replace a mixer tap',
      media: [],
    },
  });
  if (!opened.ok) throw new Error(opened.reason);
  return opened.value;
}

const line = {
  task: 'Replace one kitchen mixer tap',
  category: 'plumbing_minor' as const,
  minutesLow: 45,
  minutesHigh: 80,
  confidence: 'medium' as const,
  basis: 'Standard like-for-like swap',
  assumptions: ['Supplied tap'],
};
const unknown = (key: string, affects: Array<'price' | 'duration' | 'skills' | 'safety'>) => ({
  key,
  detail: `detail of ${key}`,
  affects,
});
const assessment = (unknowns: ScopingAssessment['unknowns']): ScopingAssessment => ({
  decision: unknowns.length ? 'ask_one_question' : 'ready_to_draft',
  reasons: ['scripted'],
  lines: [line],
  unknowns,
});

describe('assumeBounded', () => {
  it('moves a price or duration unknown onto the lines as an assumption and makes the scope ready', () => {
    const out = assumeBounded(assessment([unknown('valve', ['duration'])]));
    expect(out.unknowns).toEqual([]);
    expect(out.decision).toBe('ready_to_draft');
    expect(out.lines[0]!.assumptions).toEqual([
      'Supplied tap',
      'Assumed until checked on arrival: detail of valve',
    ]);
  });

  it.each(['safety', 'skills'] as const)('never assumes an unknown that affects %s', (affects) => {
    const input = assessment([unknown('wiring', [affects])]);
    expect(assumeBounded(input)).toEqual(input);
  });

  it('keeps a mixed unknown list to the hard one', () => {
    const out = assumeBounded(
      assessment([unknown('valve', ['price']), unknown('wiring', ['safety', 'price'])]),
    );
    expect(out.unknowns.map((u) => u.key)).toEqual(['wiring']);
    expect(out.decision).toBe('ask_one_question');
  });

  it('assumes nothing while a line is unbounded or wider than its category allows', () => {
    const wide = { ...assessment([unknown('valve', ['price'])]) };
    wide.lines = [{ ...line, minutesLow: 10, minutesHigh: 90 }];
    expect(assumeBounded(wide)).toEqual(wide);
    const open = { ...assessment([unknown('valve', ['price'])]) };
    open.lines = [{ ...line, minutesHigh: null }];
    expect(assumeBounded(open)).toEqual(open);
  });
});

describe('limits read from the ledger', () => {
  it('allows two job questions in a case and withholds a third, across a reopened gate', () => {
    const f = file();
    ask(f, 'scope:a');
    expect(withinLimits(f, { subject: 'job', unknowns: ['b'], key: 'b' })).not.toBeNull();
    ask(f, 'scope:b');
    expect(materialAsks(f)).toBe(2);
    f.stage = 'ready';
    const reopened = reopenCaseGate(f, {
      versionId: 'draft-1',
      fields: [{ key: 'c', label: 'c', evidence: 'text', minConfidence: 0.7 }] as never,
    });
    expect(reopened.ok).toBe(true);
    expect(withinLimits(f, { subject: 'job', unknowns: ['c'], key: 'c' })).toBeNull();
  });

  it('holds for Ben, never assumes, when the limit is spent on a hard unknown', () => {
    const f = file();
    ask(f, 'scope:a');
    ask(f, 'scope:b');
    const out = holdAtLimit(f, assessment([unknown('wiring', ['safety'])]));
    expect(out.decision).toBe('needs_ben');
    expect(out.reasons.at(-1)).toContain('detail of wiring is still unknown');
  });

  it('asks for media once, the postcode twice, and timing never', () => {
    const f = file();
    expect(withinLimits(f, { subject: 'media', unknowns: [] })).not.toBeNull();
    ask(f, 'media');
    expect(withinLimits(f, { subject: 'media', unknowns: [] })).toBeNull();
    ask(f, 'postcode');
    expect(withinLimits(f, { subject: 'postcode', unknowns: [] })).not.toBeNull();
    f.ledger.find((l) => l.subject === 'postcode')!.answeredAt = '2026-10-09T10:05:00.000Z';
    ask(f, 'postcode');
    expect(withinLimits(f, { subject: 'postcode', unknowns: [] })).toBeNull();
    expect(withinLimits(f, { subject: 'timeframe', unknowns: [] })).toBeNull();
    expect(askBurden(f)).toBe(3);
  });

  it('holds for Ben when no full postcode is held and both postcode asks are spent', () => {
    const f = file();
    ask(f, 'postcode');
    f.ledger.find((l) => l.subject === 'postcode')!.answeredAt = '2026-10-09T10:05:00.000Z';
    ask(f, 'postcode');
    expect(holdAtLimit(f, assessment([])).decision).toBe('needs_ben');
  });
});
