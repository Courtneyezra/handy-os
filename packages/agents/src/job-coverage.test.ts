/**
 * The desk's own job list against the quote's lines (job-coverage.ts): every job the thread named
 * is a line, or it is named as uncovered. A phrase that names no work is not a job. Words that name
 * no particular work never make a match.
 */
import { describe, expect, it } from 'vitest';
import { open, recordFact, type CaseFile } from '@handy-os/desk';
import { jobPhrasesOf, jobsNamed, lineCovers, lineTitleFor, lostLines, uncoveredJobs } from './job-coverage';
import { JOB_REJECTED_FACT } from './scoping-tools';

function fileWithJobs(values: string[], rejected: string[] = []): CaseFile {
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
      at: '2026-10-03T10:00:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Hi, a few jobs at home',
      media: [],
    },
  });
  if (!opened.ok) throw new Error(opened.reason);
  const file = opened.value;
  const turnId = file.turns[0]!.id;
  for (const value of values)
    recordFact(file, { key: 'job_type', value, source: { kind: 'thread', turnId }, by: 'scoping' });
  for (const value of rejected)
    recordFact(file, { key: JOB_REJECTED_FACT, value, source: { kind: 'thread', turnId }, by: 'scoping' });
  return file;
}

describe('job coverage', () => {
  it('splits a job_type value into the jobs it names and drops what names no work', () => {
    expect(
      jobPhrasesOf(
        'replace leaking kitchen mixer tap; regrout shower (bottom three rows, mouldy); fix side gate latch',
      ),
    ).toEqual(['replace leaking kitchen mixer tap', 'regrout shower', 'fix side gate latch']);
    expect(jobPhrasesOf('leaking kitchen mixer tap, needs replacing')).toEqual(['leaking kitchen mixer tap']);
    expect(jobPhrasesOf('bathroom door catching on the frame and a broken gate latch')).toEqual([
      'bathroom door catching on the frame',
      'broken gate latch',
    ]);
    expect(jobPhrasesOf('a couple of jobs at home')).toEqual([]);
    expect(jobPhrasesOf('general repairs')).toEqual([]);
  });

  it('names each job once across every job_type fact, oldest first, less a rejected one', () => {
    const file = fileWithJobs(
      [
        'leaking kitchen mixer tap, needs replacing',
        'replace leaking kitchen mixer tap; bathroom door catches on frame',
        'replace leaking kitchen mixer tap; bathroom door catches on frame; fix side gate latch; boiler service',
      ],
      ['boiler service'],
    );
    expect(jobsNamed(file)).toEqual([
      'leaking kitchen mixer tap',
      'bathroom door catches on frame',
      'fix side gate latch',
    ]);
  });

  it('drops every phrase of a job type the customer said was not their job, split the same way', () => {
    const file = fileWithJobs(
      ['fence panel repair and gate latch', 'regrout shower'],
      ['fence panel repair and gate latch'],
    );
    expect(jobsNamed(file)).toEqual(['regrout shower']);
    expect(jobsNamed(fileWithJobs(['gate latch; garden gate hinge'], ['gate latch']))).toEqual([
      'garden gate hinge',
    ]);
  });

  it('a rejection reaches back only: the job the customer restates after saying no is still a job', () => {
    const file = fileWithJobs(['fence panel repair and gate latch'], ['fence panel repair and gate latch']);
    recordFact(file, {
      key: 'job_type',
      value: 'gate latch',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    expect(jobsNamed(file)).toEqual(['gate latch']);
  });

  it('a room or place word alone never covers a job: two jobs in one kitchen are two jobs', () => {
    expect(lineCovers({ title: 'Replace kitchen tap', detail: null }, 'kitchen cupboard hinge')).toBe(false);
    expect(lineCovers({ title: 'Regrout bathroom tiles', detail: null }, 'bathroom tap')).toBe(false);
    expect(
      lineCovers({ title: 'Paint shower room ceiling', detail: null }, 'shower room extractor fan'),
    ).toBe(false);
    expect(lineCovers({ title: 'Replace kitchen tap', detail: null }, 'leaking kitchen tap')).toBe(true);
    expect(lineCovers({ title: 'Kitchen refit', detail: null }, 'kitchen')).toBe(true);
    expect(
      uncoveredJobs(
        ['kitchen tap', 'kitchen cupboard hinge'],
        [{ title: 'Replace kitchen tap', detail: null }],
      ),
    ).toEqual(['kitchen cupboard hinge']);
  });

  it('a first-pass line no second-pass line covers is lost, and only that one', () => {
    const first = [
      { title: 'Replace kitchen mixer tap', detail: null },
      { title: 'Put up floating shelf', detail: null },
      { title: 'Small repairs', detail: 'gate latch' },
    ];
    const second = [
      { title: 'Replace kitchen mixer tap', detail: 'single lever' },
      { title: 'Repair side gate latch', detail: null },
    ];
    expect(lostLines(first, second)).toEqual([first[1]]);
    expect(lostLines(first, [...second, { title: 'Fit floating shelves', detail: null }])).toEqual([]);
  });

  it('a line naming no work, or one the second answer carries by title, is never brought back as a duplicate', () => {
    const first = [
      { title: 'General repairs', detail: null },
      { title: 'Odd jobs', detail: null },
    ];
    expect(
      lostLines(first, [
        { title: 'General repairs', detail: null },
        { title: 'Fix side gate latch', detail: null },
      ]),
    ).toEqual([]);
    expect(
      lostLines(
        [{ title: 'Small repairs', detail: 'gate latch' }],
        [{ title: 'small  repairs', detail: null }],
      ),
    ).toEqual([]);
  });

  it('a line covers a job it names by one word, "grout" meeting "regrout"; a generic word is no match', () => {
    expect(
      lineCovers(
        { title: 'Regrout shower tiles, bottom three rows', detail: null },
        'mouldy grout round the shower',
      ),
    ).toBe(true);
    expect(
      lineCovers(
        { title: 'Replace kitchen mixer tap', detail: 'single lever, leaking at the base' },
        'fix side gate latch',
      ),
    ).toBe(false);
    expect(lineCovers({ title: 'Replace kitchen tap', detail: 'fix the leak' }, 'fix broken gate')).toBe(
      false,
    );
    expect(
      lineCovers(
        { title: 'Adjust bathroom door', detail: 'catching on the frame' },
        'bathroom door will not close',
      ),
    ).toBe(true);
    expect(
      lineCovers(
        { title: 'Small repairs', detail: 'the side gate latch and the bathroom door' },
        'gate latch',
      ),
    ).toBe(true);
  });

  it('lists the jobs no line covers, in the order they were named', () => {
    const lines = [
      { title: 'Replace kitchen mixer tap', detail: null },
      { title: 'Regrout shower tiles', detail: 'bottom three rows' },
    ];
    expect(
      uncoveredJobs(
        [
          'replace leaking kitchen mixer tap',
          'bathroom door catches on frame',
          'fix side gate latch',
          'regrout shower',
        ],
        lines,
      ),
    ).toEqual(['bathroom door catches on frame', 'fix side gate latch']);
    expect(uncoveredJobs([], lines)).toEqual([]);
  });

  it("a line put in for an uncovered job carries the customer's words, capitalised", () => {
    expect(lineTitleFor('fix side gate   latch')).toBe('Fix side gate latch');
  });
});
