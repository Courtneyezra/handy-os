/**
 * The planned send: what the desk's sandbox door emits for every turn instead of a sentence, so
 * the pipeline's end-to-end test step and Ben's sandbox can check a turn without reading prose.
 *
 * Case id, party, channel, window state, the template id if any, the rendered bubbles, the fact
 * ids and knowledge-base ids cited, every guard's result, the approver, the run id, the
 * conversation's open held items, its flag record and its soft "keep an eye" flag (the page's
 * `§escalation`; Contract 2), and whether anything would reach the customer. Everything up to delivery runs
 * for real, including the guards; nothing leaves in dry run.
 *
 * The schema is the contract for whoever reads the door: a response whose planned send does not
 * fit it is a desk defect, never something a reader should guess around.
 */
import { z } from 'zod';
import { GUARD_NAMES } from './desk-types';

/** The guards of Contract 4, by name: the one list in desk-types.ts, so the door's schema and the desk's record can never name a different set. */
export const CONTRACT_GUARDS = GUARD_NAMES;
export type ContractGuard = (typeof CONTRACT_GUARDS)[number];

export const guardResultSchema = z.object({
  result: z.enum(['pass', 'fail']),
  note: z.string().nullable().default(null),
});
export type GuardResult = z.infer<typeof guardResultSchema>;

/** What would have answered a held item or a flag: a tool, a knowledge row, a lane, or the ruling that keeps it Ben's (desk/case-file.ts `Missing`). */
export const missingSchema = z.object({
  kind: z.enum(['tool', 'row', 'lane', 'rule']),
  name: z.string().min(1),
});

/** One open held item (desk/case-file.ts `HeldItem`): what was asked, why, who may release it, since when, and what was missing. */
export const heldItemSchema = z.object({
  id: z.string().min(1),
  /** `ben` for a customer; `rules:<id>` for a rule-based approver. */
  approver: z.string(),
  asked: z.string().min(1),
  reason: z.string().min(1),
  since: z.string(),
  missing: missingSchema,
  exception: z.string().nullable(),
});
export type PlannedHeldItem = z.infer<typeof heldItemSchema>;

/** One entry of the flag record (desk/case-file.ts `Flag`, answer 165). */
export const flagSchema = z.object({
  id: z.string().min(1),
  at: z.string(),
  kind: z.enum(['held', 'refused_reply']),
  itemId: z.string().nullable(),
  asked: z.string().min(1),
  reason: z.string().min(1),
  missing: missingSchema,
});
export type PlannedFlag = z.infer<typeof flagSchema>;

/**
 * The soft "keep an eye" flag on the conversation (desk/keep-an-eye.ts; the page's `§escalation`
 * tier three, answers 159 and 251): which of big, complex or commercial it names, why each is true,
 * and since when. A badge only: Ben is never notified of it (answer 251). Null while nothing is
 * flagged. Nothing is held by it, so it never appears in `held`.
 */
export const keepAnEyeSchema = z.object({
  reasons: z.array(z.enum(['big', 'complex', 'commercial'])).min(1),
  why: z.array(
    z.object({ reason: z.enum(['big', 'complex', 'commercial']), why: z.string().min(1), since: z.string() }),
  ),
  companyName: z.string().nullable().default(null),
  since: z.string(),
});
export type PlannedKeepAnEye = z.infer<typeof keepAnEyeSchema>;

export const plannedSendSchema = z.object({
  /** Contract 2 case id. */
  caseId: z.string().min(1),
  party: z.object({
    role: z.enum([
      'internal',
      'contractor',
      'supplier',
      'known_customer',
      'business_customer',
      'new_person',
      'tenant',
      'landlord',
    ]),
    /** The canonical address the reply goes to. */
    address: z.string().min(1),
    name: z.string().nullable(),
  }),
  channel: z.enum(['whatsapp', 'sms', 'email']),
  windowState: z.enum(['open', 'shut']),
  /** Null when the reply is freeform inside the window; a name when a template carries it. */
  templateId: z.string().nullable(),
  /** The rendered bubbles. Empty when nothing would go to the customer on this turn. */
  bubbles: z.array(z.string()),
  factIds: z.array(z.string()),
  kbIds: z.array(z.string()),
  guards: z.record(z.enum(CONTRACT_GUARDS), guardResultSchema),
  approver: z.string().nullable(),
  runId: z.string().min(1),
  /** The conversation's open held items after this turn, oldest first; empty when nothing is held. */
  held: z.array(heldItemSchema),
  /** The conversation's flag record after this turn, oldest first. */
  flags: z.array(flagSchema),
  /** The soft flag after this turn; null while nothing is flagged. Nothing is held by it and no reply reads it. */
  keepAnEye: keepAnEyeSchema.nullable().default(null),
  /** A change of details read back to the customer and waiting for their yes or no (answer 253); null while none waits. */
  readBack: z
    .object({ field: z.enum(['name', 'phone', 'email', 'address']), value: z.string(), since: z.string() })
    .nullable()
    .default(null),
  /** True when a reply would reach the customer on this turn (bubbles non-empty and the desk decided to send). */
  delivered: z.boolean(),
  /** The desk's own words about what it decided, kept beside the structured fields. */
  evidence: z.object({
    /** send, none or hold. */
    decision: z.string().nullable(),
    /** The route and the proposal in one line. */
    summary: z.string().nullable(),
    stageAfter: z.string().nullable(),
    /** Why nothing went, or what went wrong, in one line. */
    note: z.string().nullable(),
    error: z.string().nullable(),
  }),
});
export type PlannedSend = z.infer<typeof plannedSendSchema>;

/**
 * Read the planned send off a door response, or throw with the schema's reason. The one way a
 * reader should take it.
 */
export function plannedSendOfResponse(raw: unknown): PlannedSend {
  const own = (raw as { plannedSend?: unknown } | null)?.plannedSend;
  if (own === undefined || own === null) throw new Error('door response carries no planned send');
  const parsed = plannedSendSchema.safeParse(own);
  if (!parsed.success)
    throw new Error(
      `the door's planned send does not fit the schema: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  return parsed.data;
}

/**
 * Whether the door put this turn's planned reply on the thread, read from the door's own state:
 * an outbound message carrying the first bubble. A reply that did not land is a door defect: the
 * next turn would run as if the desk had never spoken.
 */
export function sendLanded(ps: PlannedSend, state: unknown): boolean {
  const first = ps.bubbles[0]?.trim();
  if (!first) return false;
  const messages = (state as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (m) =>
      m &&
      typeof m === 'object' &&
      (m as { direction?: unknown }).direction === 'outbound' &&
      typeof (m as { content?: unknown }).content === 'string' &&
      (m as { content: string }).content.includes(first),
  );
}
