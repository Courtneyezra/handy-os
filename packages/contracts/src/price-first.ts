/**
 * The founder's weekly price-first comparison (HAO-846): the recording-only test's questions set against
 * the count-based desk's, at each line. It reads what was recorded and changes nothing.
 */
import { z } from 'zod';

const count = z.number().int().min(0);

export const PriceFirstLine = z.strictObject({
  /** The line as a fraction of the quote's total: 0.05, 0.1 or 0.2. */
  line: z.number(),
  questions: count,
  /** Price-first would ask it. */
  wouldAsk: count,
  /** The count-based desk asked it. */
  asked: count,
  /** Asked by the desk, skipped by price-first. */
  skipped: count,
  pricedBothWays: count,
  addedByPriceFirst: count,
  /** Drafts holding a skipped question, how many a later version moved by at least the line, and how many have no later version yet. */
  skippedDrafts: count,
  skippedMoved: count,
  skippedUnread: count,
});

export const PriceFirstWindow = z.strictObject({
  from: z.string(),
  to: z.string(),
  /** Quote drafts recorded in the window. */
  drafts: count,
  lines: z.array(PriceFirstLine),
  /** Gate precision over the same window: the share of quotes sent with at most minor edits; null with none sent. */
  minorEditShare: z.number().min(0).max(1).nullable(),
  quotesSent: count,
});

export const PriceFirstReport = z.strictObject({
  /** The last seven days. */
  week: PriceFirstWindow,
  /** The last twenty-eight days: the four weeks the test runs. */
  test: PriceFirstWindow,
});
export type PriceFirstReport = z.infer<typeof PriceFirstReport>;
