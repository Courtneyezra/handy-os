import { CustomerTimeframe, GATE_TAXONOMY, PostalAddress } from '@handy-os/contracts';
import { z } from 'zod';

export const briefPostalAddress = PostalAddress.extend({
  line2: PostalAddress.shape.line2.unwrap().nullable().optional(),
});

export const typedBriefNote = z.strictObject({
  fact: z.string().regex(/^[a-z][a-z0-9_]*$/),
  value: z.union([z.boolean(), z.number(), z.string()]),
  confidence: z.number().min(0).max(1),
  evidence_message: z.number().int(),
});

export function briefInputSchema(category: string | null) {
  const entry = GATE_TAXONOMY.categories.find((c) => c.id === category);
  const fact = (value: z.ZodType) =>
    z.strictObject({ value, confidence: z.number().min(0).max(1), evidence_message: z.number().int() });
  const fields: Record<string, z.ZodType> = { postcode: fact(z.string()).nullable().optional() };
  for (const field of entry?.fields ?? [])
    fields[field.key] = fact(field.values ? z.enum(field.values as [string, ...string[]]) : z.string())
      .nullable()
      .optional();
  return z.strictObject({
    category: z.enum(GATE_TAXONOMY.categories.map((c) => c.id) as [string, ...string[]]).nullable(),
    fields: z.strictObject(fields),
    notes: z.string().nullable().optional(),
    typed_notes: z.array(typedBriefNote).nullable().optional(),
    service_address: fact(briefPostalAddress).nullable().optional(),
    customer_timeframe: fact(CustomerTimeframe).nullable().optional(),
  });
}

/** A repeated fact has one grammar branch, rather than a nullable branch per taxonomy field. */
export function briefProviderSchema(category: string | null) {
  const schema = briefInputSchema(category);
  return schema.extend({
    fields: z.array(
      z.strictObject({
        key: z.enum(Object.keys(schema.shape.fields.shape) as [string, ...string[]]),
        value: z.string(),
        confidence: z.number().min(0).max(1),
        evidence_message: z.number().int(),
      }),
    ),
  });
}
