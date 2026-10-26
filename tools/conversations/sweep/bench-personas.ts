import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Persona } from './personas';

/** The bench's customers, made into personas by tools/harness/from-bench.ts. */
export const BENCH_PERSONAS_FILE = fileURLToPath(new URL('./bench-personas.json', import.meta.url));

const drama = z
  .string()
  .regex(/^\+44(?:7700900|1632960)\d{3}$/, 'test phone numbers are in Ofcom drama ranges only');

/** A bench persona as the JSON file holds it: the Persona shape, with an id `b###-<slug>`. */
export const BenchPersona = z.strictObject({
  reviewed: z.boolean(),
  id: z.string().regex(/^b\d{3}(?:-[a-z0-9-]+)?$/, 'a bench persona id is b### or b###-<slug>'),
  name: z.string().min(1),
  phone: drama,
  style: z.string().min(1),
  goal: z.string().min(1),
  facts: z.array(z.string()),
  twist: z.strictObject({ key: z.string().min(1), say: z.string().min(1) }),
  postcode: z.string().min(1),
  photos: z.array(z.string()),
  call: z.enum(['declines', 'accepts', 'asks_for_one', 'text_only']),
  channel: z.enum(['whatsapp', 'sms']),
  pages: z.record(z.string(), z.string()),
  history: z.array(z.unknown()),
  clock: z.string().refine((s) => /[+-]\d{2}:\d{2}$|Z$/.test(s) && Number.isFinite(Date.parse(s)), {
    message: 'clock is an ISO time with its UTC offset',
  }),
  ben: z.strictObject({ expected: z.enum(['yes', 'no', 'either']), why: z.string().min(1) }),
  quoteExpected: z.boolean(),
  scripted: z.record(z.string().regex(/^\d+$/), z.string()),
});

export type BenchPersonaRecord = z.infer<typeof BenchPersona>;

/**
 * The bench personas in a JSON file (an array); none when the file is missing. A file that does not
 * read as personas, or an id or number already taken, is refused rather than skipped.
 */
export function readBenchPersonaRecords(
  path: string = BENCH_PERSONAS_FILE,
  taken: Persona[] = [],
): BenchPersonaRecord[] {
  if (!existsSync(path)) return [];
  const parsed = z.array(BenchPersona).safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success)
    throw new Error(
      `${path}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const ids = new Set(taken.map((p) => p.id));
  const phones = new Set(taken.map((p) => p.phone));
  for (const p of parsed.data) {
    if (ids.has(p.id)) throw new Error(`${path}: the persona id ${p.id} is taken`);
    if (phones.has(p.phone)) throw new Error(`${path}: ${p.id}'s number is another persona's`);
    ids.add(p.id);
    phones.add(p.phone);
  }
  return parsed.data;
}
