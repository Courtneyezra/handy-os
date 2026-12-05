/** Where the desk's quote card is addressed, and the half-made quote this computer keeps for it. */
import { ManualQuoteJob } from '@handy-os/contracts';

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
