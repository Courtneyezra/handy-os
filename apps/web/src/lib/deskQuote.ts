/** Where the desk's quote card is addressed, and the half-made quote this computer keeps for it. */
import { ManualQuoteJob, type ManualQuoteDraft, type ManualQuoteWords } from '@handy-os/contracts';

export const NEW_QUOTE_PATH = '/desk/new-quote';

/** The old Build a quote page's address, kept so its links still lead to the quote. */
export const quotePath = (jobId: string) => `/desk/jobs/${encodeURIComponent(jobId)}/manual-quote`;

export type QuoteAt = { jobId: string } | 'who' | null;

export function quoteAt(location: string): QuoteAt {
  if (location === NEW_QUOTE_PATH) return 'who';
  const found = /^\/desk\/jobs\/([^/]+)\/manual-quote$/.exec(location);
  return found ? { jobId: decodeURIComponent(found[1]!) } : null;
}

export interface QuoteDraft {
  /** The quote version the work started from; null where the job had none. */
  base: string | null;
  jobs: ManualQuoteJob[];
  emergency: boolean;
  /** Parts' names by price-list code: the request carries only the code. */
  partNames: Record<string, string>;
  /** When the customer's last message arrived as the work began; undefined until the thread is read. */
  heard?: string | null;
  /** What Handy has been asked for and has not yet answered, or could not. */
  asks?: HandyAsk[];
  /** What Handy would have Ben look at before sending. */
  notes?: ManualQuoteDraft['notes'];
  /** Handy's heading and summary, and the jobs they were written for. */
  words?: { words: ManualQuoteWords; jobs: [lineKey: string, title: string][] };
}

export type HandyAsk = { id: string; failed?: { reason: string | null } } & (
  | { kind: 'whole' }
  | {
      kind: 'job';
      lineKey: string;
      /** All that Ben typed or pasted. */
      words: string;
      listed: { title: string; minutes: number }[];
      /** The job as it went onto the card: a field Ben has changed since is his. */
      placeholder: ManualQuoteJob;
    }
);

/** Handy's heading, only while the quote is the jobs it was written for. */
export function wordsFor(draft: Pick<QuoteDraft, 'jobs' | 'words'>): ManualQuoteWords | undefined {
  const { words, jobs } = draft;
  const same = (key: string, title: string) => jobs.some((job) => job.lineKey === key && job.title === title);
  return words && words.jobs.length === jobs.length && words.jobs.every(([key, title]) => same(key, title))
    ? words.words
    : undefined;
}

/** Handy's job laid under what Ben has changed on the one he typed since he added it. */
function mergedJob(mine: ManualQuoteJob, typed: ManualQuoteJob, handys: ManualQuoteJob): ManualQuoteJob {
  const merged: Record<string, unknown> = { ...handys, lineKey: mine.lineKey };
  // A skill Ben ticked belongs to the kind of work he ticked it under, which Handy's answer may have changed.
  if (JSON.stringify(mine.subcategories) !== JSON.stringify(typed.subcategories))
    merged.category = mine.category;
  // The time on extras and the count belong to Handy's kind of work, not to one Ben has chosen.
  if (mine.category !== typed.category || merged.category !== handys.category) {
    delete merged.extraMinutes;
    delete merged.unitCount;
  }
  // Handy's skills were filed to the words and category it was asked about, not to the ones Ben has typed since.
  if (mine.category !== typed.category || mine.title !== typed.title) delete merged.subcategories;
  for (const key of Object.keys(mine) as (keyof ManualQuoteJob)[])
    if (JSON.stringify(mine[key]) !== JSON.stringify(typed[key])) merged[key] = mine[key];
  return merged as ManualQuoteJob;
}

/**
 * The draft with Handy's answer to one ask: a whole quote goes above the jobs Ben typed meanwhile;
 * a typed job becomes one job for each piece of work, where it stood. Nothing Ben removed comes back.
 */
export function withHandyAnswer(draft: QuoteDraft, id: string, answer: ManualQuoteDraft): QuoteDraft {
  const ask = draft.asks?.find((one) => one.id === id);
  if (!ask) return draft;
  const asks = draft.asks!.filter((one) => one !== ask);
  let { jobs } = draft;
  let drafted = answer.jobs;
  let notes = answer.notes;
  if (ask.kind === 'whole') {
    jobs = [...drafted, ...jobs];
  } else {
    const at = jobs.findIndex((job) => job.lineKey === ask.lineKey);
    if (at < 0) return { ...draft, asks };
    const [first] = drafted;
    if (first) {
      const renamed = (key: string) => (key === first.lineKey ? ask.lineKey : key);
      drafted = [
        mergedJob(jobs[at]!, ask.placeholder, { ...first, lineKey: ask.lineKey }),
        ...drafted
          .slice(1)
          .map((job) => (job.insteadOf ? { ...job, insteadOf: renamed(job.insteadOf) } : job)),
      ];
      notes = notes.map((note) => (note.lineKey ? { ...note, lineKey: renamed(note.lineKey) } : note));
      jobs = [...jobs.slice(0, at), ...drafted, ...jobs.slice(at + 1)];
    } else {
      // Handy made no job of the words: the one Ben typed stays, with why.
      notes = notes.map((note) => ({ ...note, lineKey: ask.lineKey }));
    }
  }
  return {
    ...draft,
    asks,
    jobs,
    partNames: { ...answer.partNames, ...draft.partNames },
    notes: [...(draft.notes ?? []), ...notes],
    ...(answer.words
      ? { words: { words: answer.words, jobs: drafted.map((job) => [job.lineKey, job.title]) } }
      : {}),
  };
}

const keyOf = (jobId: string) => `hs-quote-draft:${jobId}`;

/** A job being typed may have no title yet, which a request may not. */
const readable = (job: unknown) =>
  ManualQuoteJob.safeParse({ ...(job as object), title: (job as { title?: string })?.title || '-' }).success;

export function readDraft(jobId: string): QuoteDraft | null {
  try {
    const kept = JSON.parse(localStorage.getItem(keyOf(jobId)) ?? 'null') as QuoteDraft | null;
    return kept && Array.isArray(kept.jobs) && kept.jobs.every(readable) ? kept : null;
  } catch {
    return null;
  }
}

export function keepDraft(jobId: string, draft: QuoteDraft | null): void {
  try {
    if (draft) localStorage.setItem(keyOf(jobId), JSON.stringify(draft));
    else localStorage.removeItem(keyOf(jobId));
  } catch {
    // Storage is refused in some private modes: the work then lasts while the card is open.
  }
}
