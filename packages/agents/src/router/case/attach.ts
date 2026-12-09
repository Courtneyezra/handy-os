/**
 * Case attachment (WORK-PACKAGES.md WP1: "contact plus recency plus content; one open case attaches;
 * several disambiguate by content; still ambiguous asks"). Pure: the contact's open cases, the
 * reading and the words in, the case out.
 *
 *   not a customer's   a handyman's, a recruit's, a supplier's or spam: no case at all
 *   no open case       a new case
 *   a new job          a new case, whatever is open, unless the reading named an open one (the
 *                      router keeps more work on the only case still being scoped first: `./index.ts`)
 *                      or the words are about the only quoted case's quote or its link, or the only
 *                      open case holds a sent quote and the words do not say the work is separate
 *                      (the captain, HAO-846: Niro's signs were split onto a second job nobody priced)
 *   one open case      that case
 *   several            the one the reading named; else the one whose job the words name; else the one
 *                      the intent fits by stage (a booked job's question to the booked case); else the
 *                      one with a message inside the recency window when the rest have none; else
 *                      ambiguous, and the sender is asked which
 */
import type { CaseAttachment, RouterIntent } from '@handy-os/contracts';
import type { OpenCase } from './reading';

/** A case with a message inside this window is the recent one, when it is the only one. */
export const RECENCY_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Non-customer intents; routeCase resolves open-case senders before attachment uses these. */
export const NO_CASE_INTENTS: ReadonlySet<RouterIntent> = new Set<RouterIntent>([
  'handyman_ops',
  'recruitment',
  'supplier_or_spam',
]);

/** The stages a case is at when a message of this intent is about it. */
const STAGES_OF_INTENT: Partial<Record<RouterIntent, readonly string[]>> = {
  quote_followup: ['quoted', 'quote', 'accepted'],
  booked_job: ['booked', 'scheduled', 'in_progress', 'assigned'],
  post_job: ['done', 'complete', 'completed', 'invoiced', 'verifying', 'finished'],
};

/** Words a case label carries that say nothing about which job it is. */
const NOT_A_JOB_WORD = new Set(['job', 'jobs', 'enquiry', 'case', 'work', 'repair', 'the', 'and', 'new']);

const wordsOf = (label: string): string[] =>
  label
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !NOT_A_JOB_WORD.has(w));

export interface Attached {
  caseId: string | null;
  attachment: CaseAttachment;
}

export interface AttachInput {
  intent: RouterIntent;
  /** The case the reading named, if any. Only an open case of the sender's counts. */
  readCaseId: string | null;
  readJob?: string | null;
  text: string;
  openCases: readonly OpenCase[];
  at: Date;
}

const only = <T>(xs: readonly T[]): T | null => (xs.length === 1 ? xs[0]! : null);

const RE_ABOUT_SENT_QUOTE =
  /\b(?:the|my|your|that) (?:link|quote)\s+(?:(?:has|had|is|was|says|looks|seems|still)\s+)*(?:expired|valid|out of date|not (?:working|opening)|won['’]?t open|will not open|doesn['’]?t (?:work|open)|does not (?:work|open))\b|\b(?:re-?send|reissue|renew|extend|open|accept|book|pay)\b[^.?!]*\b(?:the|my|your|that) (?:quote|link)\b/i;

/** Words that say the new work is another job and not an addition to the open quote. */
const RE_SEPARATE_JOB =
  /\b(?:separate|different|unrelated|another|second|other)\s+(?:job|enquiry|property|house|address|place|flat)\b|\b(?:separate|different|unrelated)\s+quote\b|\bnew\s+(?:job|enquiry|property|house|address)\b|\bat (?:my|a|our) (?:other|different|new)\b|\bfor (?:a|my) (?:friend|neighbour|mum|dad|mother|father|sister|brother|tenant|landlord)\b/i;

export function attachCase({ intent, readCaseId, readJob, text, openCases, at }: AttachInput): Attached {
  if (NO_CASE_INTENTS.has(intent)) return { caseId: null, attachment: 'none' };
  if (!openCases.length) return { caseId: null, attachment: 'new' };
  const named = openCases.find((c) => c.ref === readCaseId) ?? null;
  if (intent === 'new_enquiry') {
    if (named) return { caseId: named.ref, attachment: 'by_content' };
    // Added work stays on the one case holding a sent quote, whether or not the words name a job (the
    // reading names one whenever they do): the desk prices it there, and nobody is asked which job.
    const sentQuote = only(openCases.filter((c) => ['quoted', 'quote'].includes(c.stage.toLowerCase())));
    if (sentQuote && !readCaseId && !RE_SEPARATE_JOB.test(text))
      return { caseId: sentQuote.ref, attachment: 'by_content' };
    if (readCaseId || readJob?.trim()) return { caseId: null, attachment: 'new' };
    // A message about the only quoted case's quote or its link carries on with it, however long ago
    // it was sent: the live golden 145's "the link says expired. Can I still book?" was read as new
    // work and scoped afresh, so the reply never carried the quote's link.
    const quoted = RE_ABOUT_SENT_QUOTE.test(text)
      ? only(openCases.filter((c) => STAGES_OF_INTENT.quote_followup!.includes(c.stage.toLowerCase())))
      : null;
    if (quoted) return { caseId: quoted.ref, attachment: 'by_content' };
    return { caseId: null, attachment: 'new' };
  }
  if (openCases.length === 1) return { caseId: openCases[0]!.ref, attachment: 'only_open' };
  if (named) return { caseId: named.ref, attachment: 'by_content' };
  const words = new Set(wordsOf(text));
  const byWords = only(openCases.filter((c) => wordsOf(c.label).some((w) => words.has(w))));
  if (byWords) return { caseId: byWords.ref, attachment: 'by_content' };
  const stages = STAGES_OF_INTENT[intent];
  const byStage = stages ? only(openCases.filter((c) => stages.includes(c.stage.toLowerCase()))) : null;
  if (byStage) return { caseId: byStage.ref, attachment: 'by_content' };
  const byRecency = only(
    openCases.filter(
      (c) => c.lastActivityAt && at.getTime() - c.lastActivityAt.getTime() <= RECENCY_WINDOW_MS,
    ),
  );
  if (byRecency) return { caseId: byRecency.ref, attachment: 'by_recency' };
  return { caseId: null, attachment: 'ambiguous' };
}
