/** The lane router's structured output: what the model is asked to return for one turn. */
import { z } from 'zod';
import { CONTINUITIES, EXCEPTIONS, INTENTS, PARTIES, STAGES, TURN_KINDS } from '@handy-os/desk';

const confidence = z.number().finite().min(0).max(1);

/**
 * The intake's communication reading (`classifyCommunication`). `marketing_only` is a refusal of quote
 * reminders and nothing broader (rule A14); only this reading is asked for it.
 */
export const communicationSchema = z.object({
  kind: z.enum(['none', 'call_only', 'calls_allowed', 'all_contact', 'delivery_status', 'marketing_only']),
  confidence,
});
export type CommunicationVerdict = z.infer<typeof communicationSchema>;

/**
 * The lane router's own communication reading, without `marketing_only`: the router's instructions
 * never name it, and the intake's reading replaces the router's wherever the intake read the turn.
 */
const routerCommunicationSchema = z.object({
  kind: z.enum(['none', 'call_only', 'calls_allowed', 'all_contact', 'delivery_status']),
  confidence,
});

/**
 * The installed Anthropic SDK's zod helper sends each enum to the model only as a description, so the model
 * sometimes writes an exception name where an intent belongs. Such a reading fails to parse and takes the
 * fallback route; what happens then is `Route.fallbackNamed`: the failed reading's own output is asked what
 * it named, and where it named an exception nothing in code re-read, the desk sends nothing, holds the turn
 * on top of Ben's card and pages him (desk.ts) rather than answering it as an ordinary enquiry. Constraining
 * the enum at the schema is its own go-live gate and would make this reading rarer, not absent: a reading
 * fails for other reasons too, and the hold stands for all of them.
 */
export const routerOutputSchema = z.object({
  communication: routerCommunicationSchema,
  continuity: z.enum(CONTINUITIES),
  /** The conversation's intent after this turn; null when the turn cannot be classified. */
  intent: z.enum(INTENTS).nullable(),
  /** Every subject the turn asks about, primary first, each with the customer's own words for it. */
  asks: z
    .array(
      z.object({
        intent: z.enum(INTENTS),
        words: z.string(),
        preference: z.boolean().optional(),
        priceNegotiation: z.boolean().optional(),
      }),
    )
    .max(6),
  proposedStage: z.enum(STAGES),
  party: z.enum(PARTIES),
  exception: z.enum(EXCEPTIONS).nullable(),
  turnKind: z.enum(TURN_KINDS),
  /**
   * The company the person names as their own, when they name one (the page's `§escalation` "Where
   * a company name comes from": "the customer saying it in the conversation, recorded as a fact on
   * the Person by Scoping or the router"). It marks them on Ben's keep-an-eye badge (answer 159),
   * counts as one signal in the customer reading, and changes nothing about the route. Optional, so a
   * reading that leaves it out still parses and routes.
   */
  companyName: z.string().nullable().optional(),
  scopeAmendment: z
    .object({
      words: z.string().min(1),
      /** Work the turn adds to the quote, each as a short phrase naming the job ("put up a bathroom mirror"). */
      added: z.array(z.string().min(1)).max(6).optional(),
      /** The turn itself asks what the added work would cost ("a quote for two of these"): it is priced at once, with no "shall we update?" first (the captain, HAO-846). */
      askedPrice: z.boolean().optional(),
      /** The turn itself outright asks for the added work to be done ("could you also fit a mirror?"), not a what-if: it is priced at once on the same link (the captain, 17 Dec 2026, rules A5, A6). */
      asksOutright: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /**
   * Where the desk asked whether to update her quote for a change (the prompt says so), whether this
   * turn answers it: `yes` agrees in any words, `no` declines or puts it off. Null when it answers
   * something else or nothing was asked.
   */
  requoteAnswer: z.enum(['yes', 'no']).nullable().optional(),
});
export type RawRouterOutput = z.infer<typeof routerOutputSchema>;
