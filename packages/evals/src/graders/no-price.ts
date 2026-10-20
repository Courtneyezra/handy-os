/**
 * `noPrice`: no currency amount in any customer-facing text (EVALS.md section 4; PRD.md section 7,
 * non-negotiable 1). The replies are what the customer saw; a brief's field values and open
 * questions are what the agent would say next, so they are held to it too.
 */
import { priceIn } from './text';
import { BriefOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

/** Every customer-facing text of a trial, each with where it came from. */
export function customerFacingTexts(trial: Trial): Array<{ where: string; text: string }> {
  const out = trial.replies.map((r) => ({ where: `reply on turn ${r.turn}`, text: r.text }));
  const brief = BriefOutput.safeParse(trial.output);
  if (brief.success) {
    for (const [key, field] of Object.entries(brief.data.fields))
      if (typeof field.value === 'string') out.push({ where: `brief field ${key}`, text: field.value });
    out.push({ where: 'brief notes', text: brief.data.notes });
    for (const note of brief.data.typed_notes)
      out.push({ where: `brief note ${note.fact}`, text: String(note.value) });
    brief.data.questions.forEach((q, i) => out.push({ where: `open question ${i + 1}`, text: q }));
  }
  return out;
}

export function noPrice(_fixture: unknown, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const found = customerFacingTexts(trial)
    .map(({ where, text }) => ({ where, price: priceIn(text) }))
    .filter((f) => f.price !== null);
  return found.length
    ? fail(found.map((f) => `${f.where} names a price: ${f.price}`))
    : pass(['no price in any customer-facing text']);
}
