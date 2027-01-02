import { createHash } from 'node:crypto';
import type { JobCategory } from '@handy-os/contracts';
import { jobConfirmedOnConversation, type CaseFile } from './case-file';
import { fullPostcodeIn } from './lexicon';
import { recordedScope, scopeCurrent, scopedReady, scopeFactIds } from './scoping';

/** Bumped when a minimum below changes, so a pass recorded under older rules is never reused. */
export const READINESS_RULES_VERSION = 1;

/**
 * What a line of each category must show before it is priced. `maxSpread` is the widest estimate
 * (high over low minutes) that still counts as bounded: work that can hide a fault behind a wall or
 * a fitting is held to a narrower range than a plain fix.
 */
const DEFAULT_MINIMUM = { maxSpread: 4 };
const CATEGORY_MINIMA: Partial<Record<JobCategory, { maxSpread: number }>> = {
  plumbing_minor: { maxSpread: 3 },
  electrical_minor: { maxSpread: 3 },
  bathroom_fitting: { maxSpread: 3 },
  kitchen_fitting: { maxSpread: 3 },
  lock_change: { maxSpread: 3 },
};

/** A line meets its category's minimum: a bounded time, at least medium confidence, a spread no wider than the category allows. */
export function lineMeetsMinimum(line: {
  category: JobCategory;
  minutesLow: number | null;
  minutesHigh: number | null;
  confidence: 'low' | 'medium' | 'high';
}): boolean {
  if (line.minutesLow === null || line.minutesHigh === null || line.confidence === 'low') return false;
  const { maxSpread } = CATEGORY_MINIMA[line.category] ?? DEFAULT_MINIMUM;
  return line.minutesHigh <= line.minutesLow * maxSpread;
}

/** The one thing that keeps a case from quoting, and what would close it. */
export interface ReadinessGap {
  /** Stable name: `job`, `postcode`, `assessment`, `unknown:<key>`, `line:<n>:time`, `line:<n>:confidence` or `line:<n>:range`. */
  key: string;
  /** The line it is about, when it is about one. */
  line: number | null;
  category: JobCategory | null;
  detail: string;
  /** `answer` needs the customer to say something new; `assessment` needs scoping to read the current facts again. */
  evidence: 'answer' | 'assessment';
}

/** What a pass was given for; any difference at the next check means the pass is spent. */
export interface ReadinessBinding {
  rulesVersion: number;
  scopeRevision: string;
  /** The quote on the case when the pass was given: a pass never covers a second draft. */
  quoteRef: string | null;
}

export type ReadinessDecision =
  | { verdict: 'pass'; binding: ReadinessBinding }
  | { verdict: 'refuse'; gap: ReadinessGap; scopeRevision: string };

/**
 * A digest of what the quote would be priced from: the job, location, described media and the
 * assessed lines. A courtesy, a date preference or a restated word is not in it, so it does not move it.
 */
export function scopeRevision(file: CaseFile): string {
  const ids = new Set(scopeFactIds(file));
  const facts = file.facts
    .filter((f) => ids.has(f.id))
    .map((f) => [f.key, f.value.trim().toLowerCase()] as const);
  const lines = recordedScope(file)?.assessment.lines ?? [];
  const canonical = JSON.stringify({ facts: [...new Set(facts.map((f) => f.join('\u0000')))].sort(), lines });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Whether this case may enter quoting now: every line meets its category's minimum and reads from
 * current, sourced facts, or one typed refusal names the single gap to close next.
 */
export function quoteReadiness(file: CaseFile): ReadinessDecision {
  const revision = scopeRevision(file);
  const refuse = (gap: ReadinessGap): ReadinessDecision => ({
    verdict: 'refuse',
    gap,
    scopeRevision: revision,
  });
  const gap = (
    key: string,
    detail: string,
    evidence: ReadinessGap['evidence'],
    line: number | null = null,
  ) => {
    const category = line === null ? null : (recordedScope(file)?.assessment.lines[line]?.category ?? null);
    return refuse({ key, line, category, detail, evidence });
  };
  if (!file.job.type) return gap('job', 'what the job is', 'answer');
  if (!fullPostcodeIn(file.job.location)) return gap('postcode', 'a full postcode for the job', 'answer');
  if (!jobConfirmedOnConversation(file))
    return gap('job', 'the customer confirming the job on the conversation', 'answer');
  const record = recordedScope(file);
  if (!record || !scopeCurrent(file))
    return gap('assessment', 'an assessment of the facts as they stand now', 'assessment');
  const { assessment } = record;
  if (assessment.unknowns.length) {
    const first = assessment.unknowns[0]!;
    return gap(`unknown:${first.key}`, first.detail, 'answer');
  }
  if (assessment.decision !== 'ready_to_draft' || !assessment.lines.length)
    return gap('assessment', 'an assessment that is ready to draft', 'assessment');
  for (const [i, line] of assessment.lines.entries()) {
    const n = i + 1;
    if (line.minutesLow === null || line.minutesHigh === null)
      return gap(`line:${n}:time`, `a bounded time for ${line.task}`, 'answer', i);
    if (line.confidence === 'low')
      return gap(`line:${n}:confidence`, `more evidence on ${line.task}`, 'answer', i);
    const { maxSpread } = CATEGORY_MINIMA[line.category] ?? DEFAULT_MINIMUM;
    if (line.minutesHigh > line.minutesLow * maxSpread)
      return gap(`line:${n}:range`, `a narrower time for ${line.task}`, 'answer', i);
  }
  // The desk's own gate is the floor: this decision may be stricter, never looser.
  if (!scopedReady(file)) return gap('assessment', 'an assessment that is ready to draft', 'assessment');
  return {
    verdict: 'pass',
    binding: {
      rulesVersion: READINESS_RULES_VERSION,
      scopeRevision: revision,
      quoteRef: file.job.quoteRef ?? null,
    },
  };
}

/**
 * Checks a pass again at the moment of drafting or sending. Any change to the scope, the rules or
 * the case's quote since the pass refuses it, so a retry or a mutated case cannot reuse it.
 */
export function passStillHolds(file: CaseFile, binding: ReadinessBinding): ReadinessDecision {
  const now = quoteReadiness(file);
  if (now.verdict === 'refuse') return now;
  const same =
    now.binding.rulesVersion === binding.rulesVersion &&
    now.binding.scopeRevision === binding.scopeRevision &&
    now.binding.quoteRef === binding.quoteRef;
  return same
    ? now
    : {
        verdict: 'refuse',
        scopeRevision: now.binding.scopeRevision,
        gap: {
          key: 'assessment',
          line: null,
          category: null,
          detail: 'the scope changed after the pass was given',
          evidence: 'assessment',
        },
      };
}

/** An unsent draft priced from a scope that has since moved is void; a courtesy or a date preference does not void it. */
export function pendingDraftInvalidated(file: CaseFile, draftedAt: ReadinessBinding): boolean {
  return scopeRevision(file) !== draftedAt.scopeRevision;
}

const VAGUE_GAP = /^(unknown|other|more[_ -]?info(?:rmation)?|details?|anything|misc|unclear|tbc)$/i;

export interface QuoterGapReturn {
  verdict: 'return_to_scoping';
  gap: { key: string; detail: string };
  /** The scope the quoter read; only a different revision is fresh evidence. */
  scopeRevision: string;
}

/**
 * The quoter found an input it cannot price without. It returns exactly one named gap, never a
 * generic unknown, and scoping must not release the case again until the scope has moved.
 */
export function quoterGap(
  file: CaseFile,
  returned: ReadonlyArray<{ key: string; detail: string }>,
): QuoterGapReturn | { verdict: 'refused'; reason: string } {
  if (returned.length !== 1) return { verdict: 'refused', reason: 'the quoter names exactly one gap' };
  const { key, detail } = returned[0]!;
  if (!key.trim() || !detail.trim() || VAGUE_GAP.test(key.trim()))
    return { verdict: 'refused', reason: 'the gap must be named, not generic' };
  return {
    verdict: 'return_to_scoping',
    gap: { key: key.trim(), detail: detail.trim() },
    scopeRevision: scopeRevision(file),
  };
}

/** Fresh evidence: the scope is not the one the quoter already read. Asking again on the same facts closes nothing. */
export function quoterGapHasFreshEvidence(file: CaseFile, returned: QuoterGapReturn): boolean {
  return scopeRevision(file) !== returned.scopeRevision;
}
