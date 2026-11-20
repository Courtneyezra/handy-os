import type { BriefNoteFigures } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { briefNoteFaults, writeBriefNote } from './brief-note';
import { FakeModelClient } from './models/clients';

const FIGURES: BriefNoteFigures = {
  needsYou: 4,
  kinds: [
    { kind: 'unassigned', count: 1 },
    { kind: 'complaint', count: 3 },
  ],
  overnight: { enquiries: 2, scoped: 2, waiting: 0 },
  today: { jobs: 1, everyOneHasAHandyman: true },
};

const GOOD = {
  overnight: '2 new enquiries came in overnight and the desk has scoped both.',
  today: '1 job is on today and it has its handyman.',
  needsYou: '4 things could do with you: 3 complaints and 1 job nobody has taken.',
};

const sentences = (note: typeof GOOD) =>
  [note.overnight, note.today, note.needsYou] as [string, string, string];

describe('the check on a morning note', () => {
  it("passes a note whose numbers are the brief's own", () => {
    expect(briefNoteFaults(sentences(GOOD), FIGURES)).toEqual([]);
  });

  it('refuses a number the brief does not hold', () => {
    const faults = briefNoteFaults(
      sentences({ ...GOOD, overnight: '3 new enquiries came in overnight.' }),
      FIGURES,
    );
    expect(faults).toContain('overnight: states 3, which is not one of its figures');
    expect(faults).toContain('overnight: does not state its count, 2');
  });

  it('refuses a figure borrowed from another sentence', () => {
    // 4 is what needs Ben, not a count of jobs.
    expect(briefNoteFaults(sentences({ ...GOOD, today: '4 jobs are on today.' }), FIGURES)).not.toEqual([]);
  });

  it('refuses a count spelt out, an estimate, an exclamation mark and a dash', () => {
    for (const today of [
      'Two jobs are on today.',
      '1 job is on today, with a few more to come.',
      '1 job is on today!',
      '1 job is on today — all covered.',
      '1 job is on today - all covered.',
    ])
      expect(briefNoteFaults(sentences({ ...GOOD, today }), FIGURES), today).not.toEqual([]);
  });

  it('holds the note to what the brief says of handyman cover', () => {
    const uncovered = { ...FIGURES, today: { jobs: 2, everyOneHasAHandyman: false } };
    expect(
      briefNoteFaults(sentences({ ...GOOD, today: '2 jobs are on today, all covered.' }), uncovered),
    ).toEqual(['today: does not say that not every job has a handyman']);
    expect(
      briefNoteFaults(
        sentences({ ...GOOD, today: '2 jobs are on today and not every one has a handyman yet.' }),
        uncovered,
      ),
    ).toEqual([]);
    expect(
      briefNoteFaults(
        sentences({ ...GOOD, today: '1 job is on today and not every one has a handyman yet.' }),
        FIGURES,
      ),
    ).toEqual(['today: says a job has no handyman when every one has']);
  });

  it('lets a quiet morning state no number at all', () => {
    const quiet: BriefNoteFigures = {
      needsYou: 0,
      kinds: [],
      overnight: { enquiries: 0, scoped: 0, waiting: 0 },
      today: { jobs: 0, everyOneHasAHandyman: true },
    };
    const note: [string, string, string] = [
      'A quiet night, nothing new came in.',
      'No jobs are on today.',
      'Nothing needs you this morning.',
    ];
    expect(briefNoteFaults(note, quiet)).toEqual([]);
    expect(briefNoteFaults([note[0], '1 job is on today.', note[2]], quiet)).not.toEqual([]);
  });
});

describe('writing the morning note', () => {
  it('gives the model the figures and no person, and returns the checked sentences', async () => {
    const client = new FakeModelClient({ composer: () => GOOD });
    const written = await writeBriefNote(client, FIGURES);
    expect(written).toMatchObject({ outcome: 'written', sentences: sentences(GOOD) });
    expect(client.calls).toHaveLength(1);
    expect(JSON.parse(client.calls[0]!.user)).toEqual({
      figures: {
        overnight: FIGURES.overnight,
        today: FIGURES.today,
        needsYou: 4,
        kinds: [
          { count: 1, what: 'a job no handyman has taken' },
          { count: 3, what: 'a complaint' },
        ],
      },
    });
  });

  it('tries once more with the faults named, and keeps the second note when it agrees', async () => {
    const client = new FakeModelClient({
      composer: ({ n }) => (n === 1 ? { ...GOOD, needsYou: '5 things need you.' } : GOOD),
    });
    const written = await writeBriefNote(client, FIGURES);
    expect(written.outcome).toBe('written');
    expect(client.calls).toHaveLength(2);
    expect(JSON.parse(client.calls[1]!.user).lastTryWasRefusedFor).toContain(
      'needsYou: states 5, which is not one of its figures',
    );
  });

  it('discards a note that is wrong twice', async () => {
    const client = new FakeModelClient({ composer: () => ({ ...GOOD, needsYou: '5 things need you.' }) });
    const written = await writeBriefNote(client, FIGURES);
    expect(written.outcome).toBe('discarded');
    expect(client.calls).toHaveLength(2);
  });

  it('reports a provider failure as one to try again, and a refusal as discarded', async () => {
    const down = await writeBriefNote(
      new FakeModelClient({ composer: () => ({ error: 'timeout' }) }),
      FIGURES,
    );
    expect(down.outcome).toBe('failed');
    const refused = await writeBriefNote(
      new FakeModelClient({ composer: () => ({ refused: true }) }),
      FIGURES,
    );
    expect(refused.outcome).toBe('discarded');
  });
});
