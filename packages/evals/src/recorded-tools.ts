/**
 * The recorded tool outputs the agents run against in CI instead of live services (EVALS.md
 * section 6): the rate card, the materials catalogue, the calendar, past quotes, media analysis and
 * the business facts. DATA under packages/evals/recorded-tools/*.json, each file saying where it was
 * recorded from and when. A weekly job re-records from staging once there is a staging to record
 * from; until then every file is an invented sample, labelled as such, and nothing decides the real
 * shape of the rate card, the catalogue or the facts file (PRD.md section 11 open questions).
 *
 * The agent bindings read these through `recordedTools()` and answer a tool call from them; the
 * harness itself only loads and checks them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { contactDetailProblems } from './fixtures';

export const RECORDED_TOOLS_DIR = fileURLToPath(new URL('../recorded-tools', import.meta.url));

const header = {
  recorded_from: z.enum(['invented', 'staging']),
  recorded_on: z.iso.date(),
  note: z.string().min(1),
};
const pence = z.number().int().min(0);
const slugRef = (prefix: string) => z.string().regex(new RegExp(`^${prefix}:[a-z0-9][a-z0-9_-]*$`));

export const RateCard = z.strictObject({
  ...header,
  ref: slugRef('ratecard'),
  hourly_pence: pence,
  minimum_charge_pence: pence,
  callout_pence: pence,
  /** The handyman's markup on materials, as a fraction, from his profile. */
  materials_markup: z.number().min(0).max(1),
});

export const MaterialsCatalogue = z.strictObject({
  ...header,
  items: z.array(
    z.strictObject({
      sku: slugRef('sku'),
      name: z.string().min(1),
      unit: z.string().min(1),
      price_pence: pence,
    }),
  ),
});

export const Calendar = z.strictObject({
  ...header,
  handyman: slugRef('handyman'),
  /** The days with capacity, each with the minutes still free and the area the day is routed to. */
  days: z.array(
    z.strictObject({ date: z.iso.date(), free_minutes: z.number().int().min(0), area: z.string().min(1) }),
  ),
});

export const PastQuotes = z.strictObject({
  ...header,
  quotes: z.array(
    z.strictObject({
      ref: slugRef('quote'),
      category: z.string().min(1),
      summary: z.string().min(1),
      lines: z.array(
        z.strictObject({ description: z.string().min(1), hours: z.number().min(0), price_pence: pence }),
      ),
      total_pence: pence,
    }),
  ),
});

export const MediaAnalysis = z.strictObject({
  ...header,
  items: z.array(
    z.strictObject({ media: slugRef('media'), description: z.string().min(1), file: z.string().optional() }),
  ),
});

export const BusinessFacts = z.strictObject({
  ...header,
  facts: z.array(
    z.strictObject({ key: z.string().min(1), question: z.string().min(1), answer: z.string().min(1) }),
  ),
});

export const RECORDED_TOOL_FILES = {
  rateCard: ['rate-card.json', RateCard],
  materialsCatalogue: ['materials-catalogue.json', MaterialsCatalogue],
  calendar: ['calendar.json', Calendar],
  pastQuotes: ['past-quotes.json', PastQuotes],
  mediaAnalysis: ['media-analysis.json', MediaAnalysis],
  businessFacts: ['business-facts.json', BusinessFacts],
} as const;

export interface RecordedTools {
  rateCard: z.infer<typeof RateCard>;
  materialsCatalogue: z.infer<typeof MaterialsCatalogue>;
  calendar: z.infer<typeof Calendar>;
  pastQuotes: z.infer<typeof PastQuotes>;
  mediaAnalysis: z.infer<typeof MediaAnalysis>;
  businessFacts: z.infer<typeof BusinessFacts>;
}

/** Every recorded tool output, checked. Throws on a file that does not parse: a recording that is wrong serves nothing. */
export function recordedTools(dir: string = RECORDED_TOOLS_DIR): RecordedTools {
  const out: Record<string, unknown> = {};
  const problems = recordedToolProblems(dir);
  if (problems.length) throw new Error(`recorded tools: ${problems.join('; ')}`);
  for (const [key, [file, schema]] of Object.entries(RECORDED_TOOL_FILES))
    out[key] = schema.parse(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
  return out as unknown as RecordedTools;
}

/** What is wrong with the recordings, in words; empty when they all load. */
export function recordedToolProblems(dir: string = RECORDED_TOOLS_DIR): string[] {
  const problems: string[] = [];
  for (const [, [file, schema]] of Object.entries(RECORDED_TOOL_FILES)) {
    const at = path.join(dir, file);
    if (!fs.existsSync(at)) {
      problems.push(`${file} is missing`);
      continue;
    }
    const body = fs.readFileSync(at, 'utf8');
    problems.push(...contactDetailProblems(body).map((p) => `${file}: ${p}`));
    try {
      const parsed = schema.safeParse(JSON.parse(body));
      if (!parsed.success)
        problems.push(
          ...parsed.error.issues.map((i) => `${file}: ${i.path.join('.') || '(root)'}: ${i.message}`),
        );
    } catch (err) {
      problems.push(`${file}: not JSON (${(err as Error).message})`);
    }
  }
  return problems;
}
