/**
 * Intent: HAO-967 step 6 - code, tests and journeys must not cite an answer the rulebook marks
 * overtaken, apart from the citations frozen in overtaken-baseline.json.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkOvertakenCitations,
  citedOvertaken,
  journeyCitedOvertaken,
  overtakenAnswers,
  overtakenProblems,
  RULEBOOK_FILE,
} from './overtaken';

const overtaken = overtakenAnswers(fs.readFileSync(RULEBOOK_FILE, 'utf8'));

describe('the overtaken list', () => {
  it('is read from the rulebook, 25 answers, with 156 and 266 among them and 250 not', () => {
    expect(overtaken.size).toBe(25);
    expect(overtaken.has(156)).toBe(true);
    expect(overtaken.has(266)).toBe(true);
    expect(overtaken.has(250)).toBe(false);
  });

  it('expands a range written with an en dash', () => {
    const list = overtakenAnswers('- **Overtaken**, and marked: 5, 8–10.\n- **Put off**: 1.\n');
    expect([...list]).toEqual([5, 8, 9, 10]);
  });
});

describe('a citation of an overtaken answer', () => {
  it('is found in a comment, in a list and after "and"', () => {
    expect(citedOvertaken("// a booked date is Ben's (answers 21, 250 and 156)", overtaken)).toEqual([
      21, 156,
    ]);
    expect(citedOvertaken('/** The call offer (rulings 250, 258, 259). */', overtaken)).toEqual([258]);
  });

  it('is not found for an answer still in force', () => {
    expect(citedOvertaken('// quote money (answer 245)', overtaken)).toEqual([]);
  });

  it('is not one when the line says it is history', () => {
    expect(citedOvertaken('// revisiting ruling 170 on 18 Nov', overtaken)).toEqual([]);
    expect(citedOvertaken('// answer 156, since superseded by 274', overtaken)).toEqual([]);
  });

  it('is found in a journey checkpoint', () => {
    const json = '{"checkpoint": {"rulings": [\n 245, 183\n ]}}';
    expect(journeyCitedOvertaken(json, overtaken)).toEqual([183]);
  });
});

describe('the baseline', () => {
  it('lets a frozen citation pass and fails a new one and a stale entry', () => {
    expect(overtakenProblems({ 'a.ts': [21] }, { 'a.ts': [21] })).toEqual([]);
    expect(overtakenProblems({ 'a.ts': [21, 156] }, { 'a.ts': [21] })).toEqual([
      'a.ts: cites answer 156, which the rulebook marks overtaken; cite the rule that replaced it (docs/desk-rulebook.md)',
    ]);
    expect(overtakenProblems({}, { 'a.ts': [21] })).toEqual([
      'a.ts: no longer cites overtaken answer 21; remove it from overtaken-baseline.json',
    ]);
  });
});

describe('this repository', () => {
  it('cites no overtaken answer beyond the frozen baseline', () => {
    expect(checkOvertakenCitations()).toEqual([]);
  });
});
