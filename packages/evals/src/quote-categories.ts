/**
 * How often real jobs need each job category, and which categories the quote fixtures must cover.
 *
 * The quote bench's fixtures are meant to cover the price card's busiest categories. The ranking is
 * read from production in aggregate (category names and job counts, nothing about a person) and kept
 * in quote-categories.json, reviewed like code; re-read it with the same query when the job mix moves.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JOB_CATEGORIES, type JobCategory } from '@handy-os/contracts';
import { z } from 'zod';

export const QUOTE_CATEGORIES_FILE = fileURLToPath(new URL('../quote-categories.json', import.meta.url));

/**
 * The share of real category demand the regression fixtures must cover, busiest category first: the
 * categories that together make up at least this share of the jobs counted.
 */
export const BUSIEST_SHARE = 0.8;

export const QuoteCategories = z.strictObject({
  read_on: z.iso.date(),
  from: z.iso.date(),
  to: z.iso.date(),
  source: z.string().min(1),
  /** Jobs quoted in the window; a job with lines in two categories counts once here, in both below. */
  jobs: z.number().int().positive(),
  left_out: z.string(),
  /** Distinct jobs per line category, busiest first. */
  categories: z.partialRecord(z.enum(JOB_CATEGORIES), z.number().int().positive()),
});
export type QuoteCategories = z.infer<typeof QuoteCategories>;

export function readQuoteCategories(file: string = QUOTE_CATEGORIES_FILE): QuoteCategories {
  return QuoteCategories.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** The categories, busiest first, until together they reach `share` of the jobs counted. */
export function busiestCategories(ranking: QuoteCategories, share: number = BUSIEST_SHARE): JobCategory[] {
  const ranked = JOB_CATEGORIES.flatMap((c) => {
    const n = ranking.categories[c];
    return n ? [[c, n] as const] : [];
  }).sort(([, a], [, b]) => b - a);
  const total = ranked.reduce((sum, [, n]) => sum + n, 0);
  const out: JobCategory[] = [];
  let covered = 0;
  for (const [category, n] of ranked) {
    if (covered >= share * total) break;
    out.push(category);
    covered += n;
  }
  return out;
}
