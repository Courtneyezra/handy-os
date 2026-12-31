/**
 * Oversee's outreach read (HAO-1815 part outreach-records): the outreach skill's run and the call it
 * handed over, drawn from the records outreach already keeps (its `outreach.*` events, the gate's
 * `send.refused` events, the turns and their provider receipts, the card and its commitment, the
 * diary). It decides nothing and stores nothing: every count names the records behind it, so a
 * number can be opened and checked, and a message counts as delivered only on a provider's receipt.
 *
 * The counts and record ids are for anyone who may oversee. A prospect's name and the words they wrote
 * are personal: they come only with `customers.see_contact`, and otherwise `prospects` is null.
 */
import { z } from 'zod';

const text = z.string().min(1);

export const OUTREACH_CHECKS = ['eligibility', 'consent', 'opt_out', 'duplicate'] as const;
export const OUTREACH_FUNNEL = [
  'withheld',
  'sent',
  'delivered',
  'replied',
  'asked_for_call',
  'calls',
  'bookings',
] as const;

/** A record that backs a number. An id and a kind: opening it is the reader's own screen's job. */
export const OutreachRecordRef = z.strictObject({
  kind: z.enum(['party', 'turn', 'event', 'commitment', 'booking']),
  id: z.uuid(),
});
export type OutreachRecordRef = z.infer<typeof OutreachRecordRef>;

export const OverseeOutreach = z.strictObject({
  business: z.uuid(),
  /** The business's own switch for the outreach clock. */
  enabled: z.boolean(),
  /** Each tool's standing: `approve` and `auto` act with Ben reviewing afterwards, `never` stands down. */
  tools: z.array(z.strictObject({ tool: text, level: text })),
  checks: z.array(
    z.strictObject({
      id: z.enum(OUTREACH_CHECKS),
      label: text,
      passed: z.number().int().min(0),
      stopped: z.number().int().min(0),
      /** The records of what the check stopped. */
      records: z.array(OutreachRecordRef),
    }),
  ),
  funnel: z.array(
    z.strictObject({
      id: z.enum(OUTREACH_FUNNEL),
      label: text,
      count: z.number().int().min(0),
      records: z.array(OutreachRecordRef),
    }),
  ),
  /** The calls the skill handed over, each linked to the one Operate item for it. */
  calls: z.array(
    z.strictObject({
      partyId: z.uuid(),
      commitmentId: z.uuid(),
      state: z.enum(['waiting', 'taken', 'closed']),
    }),
  ),
  /** Names and what each prospect wrote: null unless the reader may see contact details. */
  prospects: z
    .array(
      z.strictObject({
        partyId: z.uuid(),
        name: text,
        kind: z.enum(['win_back', 'partner', 'referral']),
        stage: text,
        reply: z.string().nullable(),
      }),
    )
    .nullable(),
});
export type OverseeOutreach = z.infer<typeof OverseeOutreach>;
