/**
 * Evidence before asking (HAO-1988, part evidence-first-asks; rulebook S16). Pure: reads the case
 * file, writes nothing. The scoping skill reads the text, media descriptions and call transcript
 * first, then asks at most one price-bearing question, and only for an input no bounded assumption
 * can stand in for. A hard input (the job, a full postcode, a safety or skills unknown) is never
 * assumed: when its ask is spent the case is held for Ben instead.
 *
 * Every limit reads the ask ledger, which lives on the case file, so a retried turn, a reopened
 * gate or a quoter's returned gap counts against the same limits as the first ask.
 */
import type { ScopingAssessment } from '@handy-os/contracts';
import { ledgerEntry, type CaseFile } from './case-file';
import { fullPostcodeIn } from './lexicon';
import { lineMeetsMinimum } from './quote-readiness';

/**
 * S3 asks for media once. S5 and S6 ask for the postcode last and one job question after it, so a
 * case may ask one job question before the postcode and one after. The postcode itself is asked
 * once and once more only when the first answer was partial (an outward code).
 */
export const ASK_LIMITS = { mediaAsks: 1, postcodeAsks: 2, materialAsks: 2 } as const;

const asksOn = (file: CaseFile, subject: string): number => ledgerEntry(file, subject)?.askCount ?? 0;

/** Job questions put to the customer: one ledger row per material unknown, whoever raised it (scoping, a reopen or the quoter). */
export function materialAsks(file: CaseFile): number {
  return file.ledger.filter((l) => l.subject.startsWith('scope:') && l.askCount > 0).length;
}

/** Questions the customer has been put, timing included, for the burden measure. `scope:` rows repeat the `job` ask that carried them. */
export function askBurden(file: CaseFile): number {
  return ['job', 'postcode', 'media', 'timeframe'].reduce((n, subject) => n + asksOn(file, subject), 0);
}

const postcodeCapSpent = (file: CaseFile): boolean => asksOn(file, 'postcode') >= ASK_LIMITS.postcodeAsks;
const materialCapSpent = (file: CaseFile): boolean => materialAsks(file) >= ASK_LIMITS.materialAsks;

/**
 * The model's raw assessment with each unknown a bounded assumption can carry moved onto the lines
 * as an assumption for the handyman to check on arrival. An unknown is assumable only when it
 * affects price or duration alone and every line is already bounded at its category's minimum;
 * one that touches skills or safety stays an unknown.
 */
export function assumeBounded(assessment: ScopingAssessment): ScopingAssessment {
  if (assessment.decision === 'needs_ben' || !assessment.lines.length) return assessment;
  if (!assessment.lines.every(lineMeetsMinimum)) return assessment;
  const assumable = assessment.unknowns.filter((u) =>
    u.affects.every((a) => a === 'price' || a === 'duration'),
  );
  if (!assumable.length) return assessment;
  const words = assumable.map((u) => `Assumed until checked on arrival: ${u.detail}`);
  const lines = assessment.lines.map((line) => ({
    ...line,
    assumptions: [...line.assumptions, ...words.filter((w) => !line.assumptions.includes(w))],
  }));
  const unknowns = assessment.unknowns.filter((u) => !assumable.includes(u));
  return {
    ...assessment,
    lines,
    unknowns,
    decision: unknowns.length ? assessment.decision : 'ready_to_draft',
  };
}

/**
 * A hard input is missing and the ask that would close it is spent: hold for Ben, never assume it.
 * Runs after `assumeBounded`, on what is still unknown.
 */
export function holdAtLimit(file: CaseFile, assessment: ScopingAssessment): ScopingAssessment {
  if (assessment.decision === 'needs_ben') return assessment;
  const reason =
    assessment.unknowns.length && materialCapSpent(file)
      ? `The job has had its ${ASK_LIMITS.materialAsks} material questions and ${assessment.unknowns[0]!.detail} is still unknown; it is not assumed`
      : !fullPostcodeIn(file.job.location) && postcodeCapSpent(file)
        ? 'The postcode has been asked for and no full postcode is held; it is not assumed'
        : null;
  return reason
    ? { ...assessment, decision: 'needs_ben', reasons: [...assessment.reasons, reason] }
    : assessment;
}

export interface NextAsk {
  subject: string;
  unknowns: string[];
  key?: string;
}

/**
 * The one ask the existing next-step chose, kept only while it is price-bearing and inside its
 * limit. Timing is a preference and never a question.
 */
export function withinLimits<T extends NextAsk>(file: CaseFile, next: T | null): T | null {
  if (!next) return null;
  switch (next.subject) {
    case 'timeframe':
      return null;
    case 'media':
      return asksOn(file, 'media') >= ASK_LIMITS.mediaAsks ? null : next;
    case 'postcode':
    case 'same_address':
      return postcodeCapSpent(file) ? null : next;
    case 'job':
      return next.key && materialCapSpent(file) && asksOn(file, `scope:${next.key}`) === 0 ? null : next;
    default:
      return next;
  }
}
