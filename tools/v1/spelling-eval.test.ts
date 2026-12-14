/** The spelling eval's own logic with scripted models: no key, no spend. It must be able to fail. */
import { expect, it } from 'vitest';
import { FakeModelClient } from '@handy-os/agents/testing';
import { judgePair, runSpelling, SPELLING_PAIRS } from './spelling-eval';

const statement = (value: string, quote: string) => ({
  dimension: 'concerns' as const,
  value,
  quote,
  basis: 'said' as const,
  polarity: 'asserted' as const,
  speaker: 'customer' as const,
  message: 1,
});

// A model that reads the worry only when the words are spelled well: the very fault the eval is for.
const spellingBlind = new FakeModelClient({
  specialist: ({ user }) => ({
    category: null,
    picture: /properly|never showed/.test(user)
      ? [
          ...(user.includes('properly') ? [statement('workmanship', 'done properly')] : []),
          ...(user.includes('never showed') ? [statement('reliability', 'never showed')] : []),
        ]
      : [],
  }),
});

it('fails a pair the model reads differently when it is misspelled', async () => {
  const rows = await runSpelling(spellingBlind, SPELLING_PAIRS.slice(0, 2));
  expect(rows.map((r) => [r.id, r.well, r.badly, r.same])).toEqual([
    ['workmanship-bodge', ['workmanship'], [], false],
    ['reliability-no-show', ['reliability'], [], false],
  ]);
});

it('passes a pair read the same, only when it is the worry the message states', () => {
  const pair = SPELLING_PAIRS[1]!;
  expect(judgePair(pair, ['reliability'], ['reliability'])).toMatchObject({ same: true, correct: true });
  expect(judgePair(pair, ['workmanship'], ['workmanship'])).toMatchObject({ same: true, correct: false });
  expect(judgePair(SPELLING_PAIRS[3]!, [], [])).toMatchObject({ same: true, correct: true });
});

it('fails a pair when the model reads a quote the desk gate refuses, though both spellings read alike', async () => {
  // The same invented quote for both spellings: it is in neither message, so the gate keeps no worry.
  const invented = new FakeModelClient({
    specialist: () => ({ category: null, picture: [statement('reliability', 'a no show last time')] }),
  });
  const rows = await runSpelling(invented, [SPELLING_PAIRS[1]!]);
  expect(rows[0]).toMatchObject({ well: [], badly: [], same: true, correct: false });
});
