/**
 * The effect key: every message, charge and refund that leaves the system carries one durable key,
 * recorded before it is sent (`effect_intents`, @handy-os/db). The key is the same however often the
 * effect is retried, so a retry or a worker restart never sends it twice; an effect whose outcome is
 * not known is held, never repeated, and a receipt from the provider settles it.
 */
import { z } from 'zod';

export const EFFECT_KINDS = ['message', 'charge', 'refund'] as const;
export type EffectKind = (typeof EFFECT_KINDS)[number];

/**
 * `intent`: recorded, nothing sent. `submitting`: claimed before the provider is asked, so a restart
 * that finds it cannot tell whether the provider acted. `submitted_unknown`: held for a receipt, never
 * sent again. `confirmed` and `failed` are the provider's own answers.
 */
export const EFFECT_STATES = ['intent', 'submitting', 'submitted_unknown', 'confirmed', 'failed'] as const;
export type EffectState = (typeof EFFECT_STATES)[number];

export const EffectIntentRecordedPayload = z.strictObject({
  kind: z.enum(EFFECT_KINDS),
  operation: z.string().min(1).max(80),
  amountPence: z.number().int().positive().nullable(),
});
export const EffectIntentMovedPayload = z.strictObject({
  from: z.enum(EFFECT_STATES),
  to: z.enum(EFFECT_STATES),
  submissions: z.number().int().min(0),
});
