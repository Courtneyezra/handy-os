/**
 * Ben's morning note: three casual sentences written from the 8am brief's figures.
 *
 * The model is given counts and exception kinds and nothing else: no customer, no handyman, no job
 * title and nobody's words. It is not given Ben's name either; the greeting is put on by whoever
 * shows the note. What it writes is checked against the figures it was given (`briefNoteFaults`),
 * and a note that states a number the brief does not hold is discarded, never shown. One more try
 * is made with the faults named; after that the morning has no note.
 */
import { BriefNoteFigures, type BriefNoteSentences, type ExceptionKind } from '@handy-os/contracts';
import { type ModelCallRecord } from '@handy-os/desk';
import { z } from 'zod';
import { COMPOSER_MODEL, type ModelClient } from './models/clients';

/** What each kind on Ben's queue is, in plain words, for the model to phrase. */
const KIND_MEANS: Record<ExceptionKind, string> = {
  unassigned: 'a job no handyman has taken',
  outside_guardrails: 'a quote outside the limits',
  complaint: 'a complaint',
  refund: 'a refund to decide',
  unallocated_payment: 'a payment to place',
  paid_without_date: 'a paid job with no date',
  receipt_to_check: 'a receipt to check',
  message_unsent: 'a message that was not sent',
  call_to_reconcile: 'a call to reconcile',
  below_paid: 'a job priced below what was paid',
  payout_failed: 'a handyman payment the bank did not make',
  escalation: 'a message sent to him first',
  payment_failed: 'a customer payment that failed',
  anomaly: 'a job whose money does not add up',
  held: 'something held for a person',
};

export const BRIEF_NOTE_SYSTEM = [
  'You write the short morning note at the top of the screen of the person who runs the desk of a home services business.',
  "You are given the figures of this morning's brief as JSON. Write three plain, friendly sentences, one per field:",
  '- overnight: what came in overnight. `enquiries` new enquiries arrived; `scoped` of them were answered and scoped by the desk, `waiting` are still waiting.',
  '- today: how many jobs are on today (`jobs`), and whether every one has a handyman. When `everyOneHasAHandyman` is false, say plainly that not every job has a handyman yet, using the words "not every".',
  '- needsYou: how many things need this person (`needsYou`), and briefly what kind they are, from `kinds`. When it is 0, say that nothing needs them.',
  'Rules:',
  '- British English. Casual and warm, as one colleague to another. No greeting and no sign-off: the screen adds the greeting.',
  '- No exclamation marks, no dashes used as punctuation, no emoji, no questions.',
  '- Write every count as a digit, exactly as given ("3 new enquiries"). Never spell a count out and never use "a couple", "a few" or "several".',
  '- State no number that is not in the figures: no times, dates, percentages or sums of your own.',
  '- Name nobody. Each sentence is one sentence, under 160 characters.',
].join('\n');

const NoteOutput = z.strictObject({
  overnight: z.string().min(1),
  today: z.string().min(1),
  needsYou: z.string().min(1),
});

const RE_SPELT_COUNT =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|dozen|couple|few|several|handful)\b/i;
const RE_NOT_COVERED =
  /\bnot (every|all)\b|\bwithout a handyman\b|\bno handyman\b|\bneeds? a handyman\b|\bnot covered\b|\buncovered\b/i;
const RE_DASH = /[–—]|\s-\s|--/;
const MAX_SENTENCE = 200;

const numbersIn = (text: string): number[] => (text.match(/\d+/g) ?? []).map(Number);

function sentenceFaults(name: string, text: string, allowed: readonly number[], headline: number): string[] {
  const faults: string[] = [];
  const stated = numbersIn(text);
  for (const n of stated)
    if (!allowed.includes(n)) faults.push(`${name}: states ${n}, which is not one of its figures`);
  if (headline > 0 && !stated.includes(headline))
    faults.push(`${name}: does not state its count, ${headline}`);
  if (RE_SPELT_COUNT.test(text)) faults.push(`${name}: spells a count out or estimates one`);
  if (text.includes('!')) faults.push(`${name}: has an exclamation mark`);
  if (RE_DASH.test(text)) faults.push(`${name}: uses a dash as punctuation`);
  if (/[\n\r]/.test(text) || text.length > MAX_SENTENCE)
    faults.push(`${name}: is longer than one short sentence`);
  return faults;
}

/**
 * What is wrong with a note against the figures it was written from; empty when it agrees. Every
 * number a sentence states must be one of that sentence's own figures, a count above zero must be
 * stated, and what it says of handyman cover must match.
 */
export function briefNoteFaults(sentences: BriefNoteSentences, figures: BriefNoteFigures): string[] {
  const [overnight, today, needsYou] = sentences;
  const { enquiries, scoped, waiting } = figures.overnight;
  const faults = [
    ...sentenceFaults('overnight', overnight, [enquiries, scoped, waiting], enquiries),
    ...sentenceFaults('today', today, [figures.today.jobs], figures.today.jobs),
    ...sentenceFaults(
      'needsYou',
      needsYou,
      [figures.needsYou, ...figures.kinds.map((k) => k.count)],
      figures.needsYou,
    ),
  ];
  if (figures.today.jobs > 0) {
    const saysNotCovered = RE_NOT_COVERED.test(today);
    if (figures.today.everyOneHasAHandyman && saysNotCovered)
      faults.push('today: says a job has no handyman when every one has');
    if (!figures.today.everyOneHasAHandyman && !saysNotCovered)
      faults.push('today: does not say that not every job has a handyman');
  }
  return faults;
}

export type BriefNoteWriting =
  | { outcome: 'written'; sentences: BriefNoteSentences; model: string; calls: ModelCallRecord[] }
  /** The model answered and nothing it wrote can be shown. Not worth another try today. */
  | { outcome: 'discarded'; faults: string[]; calls: ModelCallRecord[] }
  /** No answer came back from the provider. The caller may try again later. */
  | { outcome: 'failed'; error: string; calls: ModelCallRecord[] };

const ATTEMPTS = 2;

/** Write the note for these figures, checked. Calls the model at most twice. */
export async function writeBriefNote(
  client: ModelClient,
  input: BriefNoteFigures,
): Promise<BriefNoteWriting> {
  const figures = BriefNoteFigures.parse(input);
  const asked = {
    overnight: figures.overnight,
    today: figures.today,
    needsYou: figures.needsYou,
    kinds: figures.kinds.map(({ kind, count }) => ({ count, what: KIND_MEANS[kind] })),
  };
  const calls: ModelCallRecord[] = [];
  let faults: string[] = [];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const result = await client.structured({
      role: 'composer',
      model: COMPOSER_MODEL,
      effort: 'low',
      maxTokens: 400,
      schema: NoteOutput,
      system: BRIEF_NOTE_SYSTEM,
      user: JSON.stringify(
        faults.length ? { figures: asked, lastTryWasRefusedFor: faults } : { figures: asked },
      ),
    });
    calls.push(result.record);
    if (result.refused) return { outcome: 'discarded', faults: ['the model declined'], calls };
    if (!result.output) {
      if (result.failure === 'provider')
        return { outcome: 'failed', error: result.error ?? 'the provider gave no answer', calls };
      faults = ['the answer did not fit the three fields asked for'];
      continue;
    }
    const sentences: BriefNoteSentences = [
      result.output.overnight.trim(),
      result.output.today.trim(),
      result.output.needsYou.trim(),
    ];
    faults = briefNoteFaults(sentences, figures);
    if (!faults.length) return { outcome: 'written', sentences, model: COMPOSER_MODEL, calls };
  }
  return { outcome: 'discarded', faults, calls };
}
