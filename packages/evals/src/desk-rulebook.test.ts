/**
 * The journeys cite the signed desk rulebook. Intent: HAO-967's approved plan, step 4: a journey
 * or checkpoint that cites a rule the rulebook does not hold fails here.
 */
import { describe, expect, it } from 'vitest';
import { DESK_JOURNEY_IDS, parseDeskRulebook, readDeskRulebook } from './desk-rulebook';
import { loadJourneys } from './journey-schema';

const { journeys } = loadJourneys();

describe('the desk rulebook reader', () => {
  it('reads the rule ids of the numbered sections, once each, and none from the later tables', () => {
    expect(
      parseDeskRulebook(
        [
          '| E1 | Danger now gets the safety line | 256, 279 | signed |',
          '| E1 | Danger now gets the safety line | 256, 279 | signed |',
          '| X2 | A call time | 5 | conflict X1 |',
          '## Open conflicts',
          '| A2 | `packages/quoting/src/picks.ts:376` |',
        ].join('\n'),
      ),
    ).toEqual(['E1', 'X2']);
  });

  it('holds the rules of the real file', () => {
    const rules = readDeskRulebook();
    expect(rules).toEqual(expect.arrayContaining(['F1', 'Q1', 'B4', 'O1', 'L12']));
  });
});

describe('the journeys and the rulebook', () => {
  const known = new Set(readDeskRulebook());
  const cited = (journey: (typeof journeys)[number]) => [
    ...(journey.rules ?? []),
    ...journey.stages.flatMap((stage) =>
      stage.beats.flatMap((beat) =>
        'checkpoints' in beat ? (beat.checkpoints ?? []).flatMap((c) => c.rules ?? []) : [],
      ),
    ),
  ];

  it('cite only rules the rulebook holds', () => {
    const unknown = journeys.flatMap((journey) =>
      cited(journey)
        .filter((id) => !known.has(id))
        .map((id) => `${journey.id} ${id}`),
    );
    expect(unknown).toEqual([]);
  });

  it('cite a rule on every checkpoint of the fifteen desk journeys that scores a desk rule', () => {
    const feedOnly = new Set(['dev-nothing-to-do', 'uninsured-has-nothing']);
    const uncited = DESK_JOURNEY_IDS.flatMap((id) => {
      const journey = journeys.find((j) => j.id === id)!;
      return journey.stages.flatMap((stage) =>
        stage.beats.flatMap((beat) =>
          'checkpoints' in beat
            ? (beat.checkpoints ?? [])
                .filter((c) => !c.rules?.length && !feedOnly.has(c.id))
                .map((c) => `${id} ${c.id}`)
            : [],
        ),
      );
    });
    expect(uncited).toEqual([]);
  });
});
