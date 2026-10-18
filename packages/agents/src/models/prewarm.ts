/**
 * The prompt-cache pre-warm at deploy (TECHNICAL-DECISIONS.md, 8): one small call per stable system
 * prompt on the model it runs on, so the first customer turn after a deploy reads the hour-long cache
 * rather than writing it. Each call is the cheapest the shape allows (a one-field answer, a few output
 * tokens); what it writes is the prefix every later call shares.
 *
 * The worker runs it once at start, off the critical path: a prompt that fails to warm is reported
 * and the desk starts anyway. It is opt-in and never runs in tests or CI.
 */
import type { ZodType } from 'zod';
import { COMPOSER_SYSTEM, composerOutputSchema } from '../composer';
import { QUOTING_INTAKE_SYSTEM, intakeOutputSchema } from '../quoting-specialist';
import { ROUTER_SYSTEM, routerOutputSchema } from '../router';
import {
  SCOPING_KB_PICK_SYSTEM,
  SCOPING_SYSTEM,
  specialistOutputSchema,
  kbPickSchema,
} from '../scoping-specialist';
import { COMPOSER_MODEL, QUOTE_MODEL, ROUTER_MODEL, SPECIALIST_MODEL } from './clients';
import type { ModelCallRecord } from '@handy-os/desk';
import type { Effort, ModelClient } from './shape';

export interface StablePrompt {
  role: ModelCallRecord['role'];
  name: string;
  model: string;
  effort: Effort;
  system: string;
  schema: ZodType;
}

/** Every stable prompt the desk sends, on the model it runs on. */
export const STABLE_PROMPTS: readonly StablePrompt[] = [
  {
    role: 'router',
    name: 'router',
    model: ROUTER_MODEL,
    effort: 'low',
    schema: routerOutputSchema,
    system: ROUTER_SYSTEM,
  },
  {
    role: 'specialist',
    name: 'scoping',
    model: SPECIALIST_MODEL,
    effort: 'medium',
    schema: specialistOutputSchema,
    system: SCOPING_SYSTEM,
  },
  {
    role: 'specialist',
    name: 'knowledge',
    model: SPECIALIST_MODEL,
    effort: 'medium',
    schema: kbPickSchema,
    system: SCOPING_KB_PICK_SYSTEM,
  },
  {
    role: 'specialist',
    name: 'quoting intake',
    model: QUOTE_MODEL,
    effort: 'medium',
    schema: intakeOutputSchema,
    system: QUOTING_INTAKE_SYSTEM,
  },
  {
    role: 'composer',
    name: 'composer',
    model: COMPOSER_MODEL,
    effort: 'medium',
    schema: composerOutputSchema,
    system: COMPOSER_SYSTEM,
  },
];

/** The user turn of a warm-up: nothing a person wrote, nothing to answer. */
export const WARM_USER = 'Deployment warm-up. Return an empty or neutral answer matching the output schema.';

export interface PrewarmOutcome {
  name: string;
  model: string;
  /** Cache tokens the warm-up wrote, or read when the prefix was already warm. */
  cacheWriteTokens: number;
  cacheReadTokens: number;
  error: string | null;
}

/** Warm every stable prompt, one call each in order, and say what each wrote. Never throws. */
export async function prewarmModelCache(
  client: ModelClient,
  prompts: readonly StablePrompt[] = STABLE_PROMPTS,
): Promise<PrewarmOutcome[]> {
  const out: PrewarmOutcome[] = [];
  for (const prompt of prompts) {
    try {
      const res = await client.structured({
        role: prompt.role,
        model: prompt.model,
        effort: prompt.effort,
        system: prompt.system,
        user: WARM_USER,
        schema: prompt.schema,
        maxTokens: 1024,
      });
      out.push({
        name: prompt.name,
        model: prompt.model,
        cacheWriteTokens: res.record.cacheWriteTokens,
        cacheReadTokens: res.record.cacheReadTokens,
        error: res.refused ? 'the model declined the warm-up' : res.error,
      });
    } catch (err) {
      out.push({
        name: prompt.name,
        model: prompt.model,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        error: String((err as { message?: unknown } | null | undefined)?.message ?? err),
      });
    }
  }
  return out;
}
