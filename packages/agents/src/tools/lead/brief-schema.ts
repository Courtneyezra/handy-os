import { CustomerTimeframe, GATE_TAXONOMY, PostalAddress } from '@handy-os/contracts';
import { z } from 'zod';
import { requiredFields } from '@handy-os/domain';

export const RE_BRIEF_POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/i;

export const briefPostalAddress = PostalAddress.extend({
  line2: PostalAddress.shape.line2.unwrap().nullable().optional(),
});

export const typedBriefNote = z.strictObject({
  fact: z.string().regex(/^[a-z][a-z0-9_]*$/),
  value: z.union([z.boolean(), z.number(), z.string()]),
  confidence: z.number().min(0).max(1),
  evidence_message: z.number().int(),
});

export type BriefFieldKind = 'listed' | 'number' | 'boolean' | 'words';

// The taxonomy supplies keys and enums; these non-enum properties have scalar values.
export function briefFieldKind(key: string, values?: readonly string[]): BriefFieldKind {
  key = key.split('__')[0]!;
  if (values) return 'listed';
  if (
    [
      'shelf_count',
      'panel_count',
      'panel_height_ft',
      'board_count',
      'tv_size_in',
      'item_count',
      'pole_count',
      'door_count',
    ].includes(key)
  )
    return 'number';
  if (
    [
      'under_sink_access',
      'customer_supplies_shelves',
      'side_access',
      'customer_supplies_panels',
      'customer_supplies_boards',
      'like_for_like',
      'repaint',
      'bracket_supplied',
      'cable_concealment',
      'wall_fixing',
      'customer_supplies_paint',
      'customer_supplies_poles',
      'customer_supplies_doors',
      'existing_frames',
    ].includes(key)
  )
    return 'boolean';
  return 'words';
}

export function fieldValue(key: string, values?: readonly string[]): z.ZodType {
  if (key === 'postcode') return z.string().regex(RE_BRIEF_POSTCODE);
  const kind = briefFieldKind(key, values);
  if (kind === 'listed') return z.enum(values as [string, ...string[]]);
  if (kind === 'number') return z.number();
  if (kind === 'boolean') return z.boolean();
  return z.string();
}

/** One field a brief in a category may hold, with every value the taxonomy lists for it. */
export interface BriefFieldRule {
  key: string;
  label: string;
  values?: string[];
}

/**
 * The fields a brief in this category may hold. A list category (odd_jobs) holds its own and the
 * fields of every other kind of work, because each job on its list is scoped against its own kind
 * (`requiredFields` in @handy-os/domain); a key two kinds share takes the values of both.
 */
export function categoryFields(category: string | null, jobType: unknown = null): BriefFieldRule[] {
  const entry = GATE_TAXONOMY.categories.find((c) => c.id === category);
  if (!entry) return [];
  if (!entry.scopeEachJob) return entry.fields.map(({ key, label, values }) => ({ key, label, values }));
  if (jobType)
    return requiredFields(GATE_TAXONOMY, {
      category,
      fields: { job_type: { value: jobType, confidence: 1 } },
    });
  const fields = new Map<string, BriefFieldRule>();
  for (const c of [entry, ...GATE_TAXONOMY.categories.filter((c) => c.id !== entry.id)])
    for (const { key, label, values } of c.fields) {
      const seen = fields.get(key);
      if (!seen) fields.set(key, { key, label, values });
      else if (seen.values) seen.values = values ? [...new Set([...seen.values, ...values])] : undefined;
    }
  return [...fields.values()];
}

/**
 * The field keys a brief in this category may hold: the postcode, the taxonomy's fields, and any the
 * quoter's questions put back on the gate.
 */
export function briefFieldKeys(
  category: string | null,
  reopened: readonly string[] = [],
  jobType: unknown = null,
): Set<string> {
  return new Set(['postcode', ...categoryFields(category, jobType).map((f) => f.key), ...reopened]);
}

/** `reopened`: the keys the quoter's questions put back on the gate, answered in the customer's words or a yes or no. */
export function briefInputSchema(category: string | null, reopened: readonly string[] = []) {
  const fact = (value: z.ZodType) =>
    z.strictObject({ value, confidence: z.number().min(0).max(1), evidence_message: z.number().int() });
  const fields: Record<string, z.ZodType> = { postcode: fact(fieldValue('postcode')).nullable().optional() };
  for (const field of categoryFields(category))
    fields[field.key] = fact(fieldValue(field.key, field.values)).nullable().optional();
  for (const key of reopened)
    fields[key] ??= fact(z.union([z.string(), z.boolean(), z.number()]))
      .nullable()
      .optional();
  return z.strictObject({
    category: z.enum(GATE_TAXONOMY.categories.map((c) => c.id) as [string, ...string[]]).nullable(),
    fields: z.strictObject(fields),
    notes: z.string().nullable().optional(),
    typed_notes: z.array(typedBriefNote).nullable().optional(),
    service_address: fact(briefPostalAddress).nullable().optional(),
    customer_timeframe: fact(CustomerTimeframe).nullable().optional(),
    settled_questions: z.array(z.string()).nullable().optional(),
  });
}

/**
 * Repeated facts keep the provider grammar within its union-parameter budget, and so do notes and
 * settled_questions as plain required values (empty when there is nothing): each nullable is one
 * more union, and one more refused every lead round on 23 Oct 2026 (`grammar-budget.test.ts`).
 */
export function briefProviderSchema(category: string | null, reopened: readonly string[] = []) {
  const schema = briefInputSchema(category, reopened);
  const keys = [
    ...new Set([
      'postcode',
      ...GATE_TAXONOMY.categories.flatMap((c) => c.fields.map((f) => f.key)),
      ...reopened,
    ]),
  ];
  return schema.extend({
    notes: z.string(),
    settled_questions: z.array(z.string().regex(/^q\d+\.\d+$/)),
    fields: z.array(
      z.strictObject({
        key: z.enum(keys as [string, ...string[]]),
        job: z
          .string()
          .nullable()
          .describe(
            'Exact job from the semicolon-separated job_type for per-job fields; null for shared fields',
          ),
        value: z.union([z.string(), z.number(), z.boolean()]),
        confidence: z.number().min(0).max(1),
        evidence_message: z.number().int(),
      }),
    ),
  });
}
