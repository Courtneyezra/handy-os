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

// The taxonomy supplies keys and enums; these non-enum properties have scalar values.
function fieldValue(key: string, values?: readonly string[]): z.ZodType {
  if (values) return z.enum(values as [string, ...string[]]);
  if (
    ['shelf_count', 'panel_count', 'panel_height_ft', 'board_count', 'tv_size_in', 'item_count'].includes(key)
  )
    return z.number();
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
    ].includes(key)
  )
    return z.boolean();
  return z.string();
}

export function briefInputSchema(category: string | null) {
  const entry = GATE_TAXONOMY.categories.find((c) => c.id === category);
  const fact = (value: z.ZodType) =>
    z.strictObject({ value, confidence: z.number().min(0).max(1), evidence_message: z.number().int() });
  const fields: Record<string, z.ZodType> = { postcode: fact(z.string()).nullable().optional() };
  for (const field of entry?.fields ?? [])
    fields[field.key] = fact(fieldValue(field.key, field.values)).nullable().optional();
  return z.strictObject({
    category: z.enum(GATE_TAXONOMY.categories.map((c) => c.id) as [string, ...string[]]).nullable(),
    fields: z.strictObject(fields),
    notes: z.string().nullable().optional(),
    typed_notes: z.array(typedBriefNote).nullable().optional(),
    service_address: fact(briefPostalAddress).nullable().optional(),
    customer_timeframe: fact(CustomerTimeframe).nullable().optional(),
  });
}

/** Repeated facts keep the provider grammar within its union-parameter budget. */
export function briefProviderSchema(category: string | null) {
  const schema = briefInputSchema(category);
  return schema.extend({
    fields: z.array(
      z.strictObject({
        key: z.enum(Object.keys(schema.shape.fields.shape) as [string, ...string[]]),
        value: z.union([z.string(), z.number(), z.boolean()]),
        confidence: z.number().min(0).max(1),
        evidence_message: z.number().int(),
      }),
    ),
  });
}
