/**
 * The desk journeys cite the signed rulebook. Intent: HAO-967's approved plan, step 4: a journey
 * that cites a rule the rulebook does not hold, or an answer it marks overtaken, fails here, and a
 * journey is never left pending for a reason the rulebook no longer gives.
 */
import { describe, expect, it } from 'vitest';
import { DESK_JOURNEY_IDS, parseDeskRulebook, readDeskRulebook } from './desk-rulebook';
import { loadJourneys } from './journey-schema';

const rulebook = readDeskRulebook();
const { journeys } = loadJourneys();
const desk = DESK_JOURNEY_IDS.map((id) => journeys.find((journey) => journey.id === id)!);

describe('the desk rulebook reader', () => {
  it('reads a rule row by its id and status, and the overtaken answers', () => {
    const parsed = parseDeskRulebook(
      [
        '| E1 | Danger now gets the safety line | 256, 279 | signed |',
        '| X2 | A call time | 5 | conflict X1 |',
        '- **Overtaken** in the record: 12, 140, 7.',
      ].join('\n'),
    );
    expect(parsed).toEqual({
      rules: [
        { id: 'E1', status: 'signed' },
        { id: 'X2', status: 'conflict X1' },
      ],
      overtaken: [12, 140, 7],
    });
  });

  it('holds rules and overtaken answers in the real file', () => {
    expect(rulebook.rules.length).toBeGreaterThan(50);
    expect(rulebook.overtaken.length).toBeGreaterThan(0);
  });
});

describe('the desk journeys and the rulebook', () => {
  const known = new Set(rulebook.rules.map((rule) => rule.id));
  const cited = (journey: (typeof desk)[number]) => [
    ...(journey.rules ?? []),
    ...journey.stages.flatMap((stage) =>
      stage.beats.flatMap((beat) =>
        'checkpoints' in beat ? (beat.checkpoints ?? []).flatMap((c) => c.rules ?? []) : [],
      ),
    ),
  ];

  it('cite only rules the rulebook holds', () => {
    const unknown = desk.flatMap((journey) =>
      cited(journey)
        .filter((id) => !known.has(id))
        .map((id) => `${journey.id} ${id}`),
    );
    expect(unknown).toEqual([]);
  });

  it('cite no answer the rulebook marks overtaken', () => {
    const overtaken = new Set(rulebook.overtaken);
    const stale = desk.flatMap((journey) =>
      journey.stages.flatMap((stage) =>
        stage.beats.flatMap((beat) =>
          'checkpoints' in beat
            ? (beat.checkpoints ?? []).flatMap((c) =>
                (c.rulings ?? []).filter((n) => overtaken.has(n)).map((n) => `${journey.id} ${c.id} ${n}`),
              )
            : [],
        ),
      ),
    );
    expect(stale).toEqual([]);
  });

  it('are not pending for a feature the code now has', () => {
    const stale = desk.filter((journey) => /is not built/i.test(journey.pending ?? '')).map((j) => j.id);
    expect(stale).toEqual([]);
  });
});
