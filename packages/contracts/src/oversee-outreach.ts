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
  'approved',
  'sent',
  'delivered',
  'failed_after_send',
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
  /** Every count below reads the newest `shown` of `total` prospects, so a count never mixes two windows. */
  window: z.strictObject({ shown: z.number().int().min(0), total: z.number().int().min(0) }),
  /** Each tool's standing: `approve` and `auto` act with Ben reviewing afterwards, `never` stands down. */
  tools: z.array(z.strictObject({ tool: text, level: text })),
  checks: z.array(
    z.strictObject({
      id: z.enum(OUTREACH_CHECKS),
      label: text,
      /** Prospects a message reached without this check stopping them: a recorded send is the evidence. */
      cleared: z.number().int().min(0),
      /** Prospects this check stopped, each with the recorded decision behind it. */
      stopped: z.number().int().min(0),
      /** Prospects no message has reached and no check has stopped: nothing was decided. */
      notChecked: z.number().int().min(0),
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
      /** Who holds it now, in the desk's words. */
      holder: text,
      /** Whether Operate shows it to the reader now: open, with Ben, and the prospect's own reply still asks for it. */
      actionable: z.boolean(),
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

/** One record behind a count, opened by the reader. Words and names come only with `customers.see_contact`. */
export const OutreachRecordDetail = z.strictObject({ title: text, lines: z.array(text) });
export type OutreachRecordDetail = z.infer<typeof OutreachRecordDetail>;
