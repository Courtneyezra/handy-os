/**
 * Spelling changes no reading (HAO-1096 part 2). Each pair is one invented message written well and
 * written badly (missing, extra and swapped letters); the worries the desk ends up acting on must
 * be the same for both. That is the model's reading after the desk's own support gate, as the quote
 * page and replies see it (`concernAnswers`), not the model's raw statements. A pair with no worry reads none either way.
 *
 * This measures a real model, so it runs only from `pnpm evals:quality --spelling`, under the spend
 * guard. What the code holds whatever the model says is proved by the desk's own tests.
 */
import { extractBrief, type LeadCase, type ModelClient } from '@handy-os/agents';
import { presentationOf, recordCustomerPicture } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';

export interface SpellingPair {
  id: string;
  /** The worries the message states, in the order the closed list names them; empty for none. */
  worries: ('workmanship' | 'reliability')[];
  well: string;
  badly: string;
}

export const SPELLING_PAIRS: SpellingPair[] = [
  {
    id: 'workmanship-bodge',
    worries: ['workmanship'],
    well: 'The last lad did a shoddy bodge on my bathroom door, so I want the new shelf done properly. NG9 2AB',
    badly:
      'The lasst lad did a shodyd bdoge on my bathrom dor, so i want the new shlef dnoe propery. NG9 2AB',
  },
  {
    id: 'reliability-no-show',
    worries: ['reliability'],
    well: 'The last guy never showed for my tap repair, I need someone who turns up. NG9 2AB',
    badly: 'The lasst guy nevr showd for my tap repiar, i need sum1 who turns up. NG9 2AB',
  },
  {
    id: 'both-worries',
    worries: ['workmanship', 'reliability'],
    well: 'Cowboys botched my fence and one was a no show, so I want a proper job by someone reliable. NG9 2AB',
    badly:
      'Cowbyos bothced my fnece and one was a no sho, so i want a propre job by sumone reliabel. NG9 2AB',
  },
  {
    id: 'no-worry-heating',
    worries: [],
    well: 'Please turn up the heating valve in the hall and bleed the radiator in the box room. NG9 2AB',
    badly: 'Pleas trun up the heating valv in the hal and bleed the radiater in the box rom. NG9 2AB',
  },
];

export interface SpellingRow {
  id: string;
  expected: string[];
  well: string[];
  badly: string[];
  same: boolean;
  correct: boolean;
}

const context = { caseId: '00000000-0000-4000-8000-0000000000c1', turnId: null, runId: 'spelling' };

const caseOf = (text: string): LeadCase => ({
  caseId: context.caseId,
  jobId: null,
  state: 'chat_scoping',
  thread: [{ n: 1, from: 'customer', text, at: null, media: [] }],
  channel: 'whatsapp',
  window: { open: true },
  identity: { proven: true },
  workingHours: true,
  brief: { category: null, fields: {}, questions: [] },
  questionsAsked: 0,
  callOffered: false,
  prefersText: false,
  spokeToPerson: false,
  quote: null,
  repliesToday: 0,
  humanHoldsThread: false,
});

/** The two new worries the desk acts on after reading a message: the model's, through the gate. */
export async function worriesRead(client: ModelClient, text: string): Promise<string[]> {
  const result = await extractBrief({
    leadCase: caseOf(text),
    client,
    ports: { knowledge: () => [] },
    context,
  });
  if (result.error) throw new Error(result.error);
  const { file, turn } = openConversation({ text }, { now: () => new Date('2026-11-04T10:00:00Z') });
  recordCustomerPicture(
    file,
    (result.picture ?? []).map((statement) => ({ ...statement, turnId: turn.id })),
    { now: () => new Date('2026-11-04T10:00:00Z') },
  );
  return presentationOf(file)
    .concernAnswers.filter((c) => c === 'workmanship' || c === 'reliability')
    .sort();
}

export function judgePair(pair: SpellingPair, well: string[], badly: string[]): SpellingRow {
  const expected = [...pair.worries].sort();
  const same = JSON.stringify(well) === JSON.stringify(badly);
  return {
    id: pair.id,
    expected,
    well,
    badly,
    same,
    correct: same && JSON.stringify(well) === JSON.stringify(expected),
  };
}

export async function runSpelling(
  client: ModelClient,
  pairs: readonly SpellingPair[] = SPELLING_PAIRS,
): Promise<SpellingRow[]> {
  const rows: SpellingRow[] = [];
  for (const pair of pairs)
    rows.push(judgePair(pair, await worriesRead(client, pair.well), await worriesRead(client, pair.badly)));
  return rows;
}
