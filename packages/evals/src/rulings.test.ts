/**
 * The rulings record in the repository is sound, is the copy on record, carries nobody's contact
 * details, and holds every answer a journey cites.
 *
 * Intent: AGENTS.md "Spec assets" and docs/rulings-provenance.md "Is the copy current?". The stated size
 * typed below is that of the newest answer on record, 288.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkpointsOf, loadJourneys } from './journey-schema';
import { parseRulings, readRulings, RULINGS_FILE, rulingsProblems, staleness } from './rulings';

const PROVENANCE_FILE = fileURLToPath(new URL('../../../docs/rulings-provenance.md', import.meta.url));

const record = (count: number, highest: number, answers: number[], asAt = '3 Oct 2026') =>
  parseRulings(
    `# Record\n\nAS AT ${asAt}, this record holds ${count} answers, the highest being ${highest}. A copy\n\n` +
      answers.map((n) => `**${n}. An answer.**\n"Words."\n`).join('\n'),
  );

describe('docs/rulings.md', () => {
  const text = fs.readFileSync(RULINGS_FILE, 'utf8');
  const rulings = readRulings();

  it('holds what it states: 288 answers, numbered 1 to 288, as at 30 Nov 2026', () => {
    expect(rulings.stated).toEqual({ asAt: '30 Nov 2026', count: 288, highest: 288 });
    expect(rulingsProblems(rulings)).toEqual([]);
    expect(rulings.answers).toHaveLength(288);
  });

  it('is the copy on record: an edit changes the provenance table in the same change', () => {
    const sha256 = createHash('sha256').update(text).digest('hex');
    const provenance = fs.readFileSync(PROVENANCE_FILE, 'utf8');
    const recorded = /sha256 of `docs\/rulings\.md`\s*\|\s*`([0-9a-f]{64})`/.exec(provenance)?.[1];
    expect(recorded, 'docs/rulings.md has changed; record its new sha256 in docs/rulings-provenance.md').toBe(
      sha256,
    );
    const stated = rulings.stated!;
    expect(provenance).toContain(
      `${stated.count} answers, the highest being ${stated.highest}, as at ${stated.asAt}`,
    );
  });

  it('carries no phone number and no email address: the classification pass stays applied', () => {
    expect(text.match(/(?:\+44|\b0)\d[\d ]{8,12}\d/g) ?? []).toEqual([]);
    expect(text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? []).toEqual([]);
  });

  it('holds every answer a journey cites', () => {
    const held = new Set(rulings.answers);
    const { journeys } = loadJourneys();
    const cited = journeys.flatMap((j) =>
      checkpointsOf(j).flatMap((c) => (c.checkpoint.rulings ?? []).map((n) => ({ journey: j.id, n }))),
    );
    expect(cited.length).toBeGreaterThan(100);
    expect(cited.filter((c) => !held.has(c.n))).toEqual([]);
  });
});

describe('a record that disagrees with itself', () => {
  it('is sound when it holds what it states', () => {
    expect(rulingsProblems(record(3, 3, [1, 2, 3]))).toEqual([]);
  });

  it('says so when it is short, has a gap, repeats an answer or does not state its size', () => {
    expect(rulingsProblems(record(4, 4, [1, 2, 3]))).toEqual([
      'the record states 4 answers and holds 3',
      'the record states its highest answer is 4 and it is 3',
    ]);
    expect(rulingsProblems(record(3, 4, [1, 2, 4]))).toEqual(['answer 3 is missing']);
    expect(rulingsProblems(record(3, 3, [1, 2, 2, 3]))).toEqual(['answer 2 is written twice']);
    expect(rulingsProblems(parseRulings('**1. An answer.**'))).toEqual([
      expect.stringMatching(/does not state its size/),
    ]);
  });
});

describe('a copy against the live record', () => {
  it('is current when both state the same thing, and stale when the live record has moved on', () => {
    expect(staleness(record(3, 3, [1, 2, 3]), record(3, 3, [1, 2, 3]))).toBeNull();
    expect(staleness(record(3, 3, [1, 2, 3]), record(4, 4, [1, 2, 3, 4], '9 Oct 2026'))).toBe(
      'STALE: the copy states 3 answers, highest 3, as at 3 Oct 2026; the live record states 4 answers, highest 4, as at 9 Oct 2026',
    );
    expect(staleness(record(3, 3, [1, 2, 3]), parseRulings('no header'))).toMatch(/cannot be compared/);
  });
});
