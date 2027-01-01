/**
 * Outreach (HAO-1113 piece 7, the outreach prep skill): the Handy agent messages prospects itself, and
 * a person gets the call only once the prospect's stage is ready for one (the captain's direction).
 *
 * A prospect is a party the business has not yet won work from, of one kind:
 *
 *   win_back   a past customer whose last job ended a good while ago and who has booked nothing since
 *   partner    a letting agent or property manager who could pass work on
 *   referral   a friend a customer named, whom the customer wanted us to contact
 *
 * The stage is never stored: it is read from the party's `outreach.*` events and the record around
 * them (the prospect's messages and replies, and any job since). Code decides the next step
 * (`nextOutreachStep`) and the words are fixed lines (`outreachWords`): the agent never writes a
 * prospect a line of its own, prices nothing and promises nothing. Pure: the clock that acts on it is
 * the worker's `outreach.ts`, and the intake of a partner or a referral is `@handy-os/orchestration`'s.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

export const OUTREACH_KINDS = ['win_back', 'partner', 'referral'] as const;
export type OutreachKind = (typeof OUTREACH_KINDS)[number];

/** Why a prospect's file was closed. `won` is a new job from the prospect, which is the point of it all. */
export const OUTREACH_CLOSE_REASONS = ['won', 'no_reply', 'stopped', 'not_contactable'] as const;
export type OutreachCloseReason = (typeof OUTREACH_CLOSE_REASONS)[number];

/**
 * A decision outreach made that leaves no other record: a person's add refused because the address is
 * already held (the event's subject is the party that holds it), and a message withheld or approved
 * to go through the gate.
 */
export const OUTREACH_DECISIONS = ['duplicate_refused', 'message_withheld', 'message_approved'] as const;
export type OutreachDecision = (typeof OUTREACH_DECISIONS)[number];

/**
 * Where a prospect stands, read from the record. `ready` is the stage a person's call is for: the
 * prospect answered and the kind is one a conversation helps. A past customer's reply is an
 * ordinary enquiry the desk answers itself, so it never reaches a person's seat.
 */
export const OUTREACH_STAGES = [
  'new',
  'messaged',
  'followed_up',
  'replied',
  'ready',
  'handed_over',
  'closed',
] as const;
export type OutreachStage = (typeof OUTREACH_STAGES)[number];

export const OUTREACH_TIMING = {
  /** A past customer is a win-back from this long after their last job ended... */
  winBackAfterDays: 180,
  /** ...to this long: an older job is a stranger's, not a customer's. */
  winBackUntilDays: 730,
  /** One follow-up goes when nothing has come back this long after the first message. */
  followUpAfterDays: 5,
  /** The file closes as `no_reply` this long after the follow-up. */
  closeAfterFollowUpDays: 7,
  /** How many new prospects the clock may take up a day: outreach is never a mailshot. */
  newPerDay: 5,
} as const;

/** The reasons on the decision record, one per action of the skill. */
export const OUTREACH_REASONS = {
  prospect_found: 'a past customer with no job since their last one ended long ago',
  prospect_messaged: 'the prospect has had nothing from us yet, or nothing came back after the first message',
  prospect_ready: 'the prospect answered and the kind of prospect is one a call helps',
  prospect_closed: 'the prospect is won, silent, stopped or cannot be contacted',
} as const;
export type OutreachReason = keyof typeof OUTREACH_REASONS;

/** What the stage and the next step are read from: counted, never the prospect's words. */
export interface OutreachFacts {
  kind: OutreachKind;
  /** The messages the skill sent, oldest first. */
  messagedAt: readonly Date[];
  /** When the prospect first wrote back after our first message, or null. */
  repliedAt: Date | null;
  /** A reply since our first message asks to be rung; wanting an email or a quote link does not. */
  askedForCall: boolean;
  /** The prospect opened a job after being added. */
  wonJob: boolean;
  handedOverAt: Date | null;
  closedReason: OutreachCloseReason | null;
}

export function outreachStage(facts: OutreachFacts): OutreachStage {
  if (facts.closedReason) return 'closed';
  if (facts.handedOverAt) return 'handed_over';
  if (facts.repliedAt) return facts.kind !== 'win_back' && facts.askedForCall ? 'ready' : 'replied';
  if (facts.messagedAt.length >= 2) return 'followed_up';
  if (facts.messagedAt.length === 1) return 'messaged';
  return 'new';
}

export type OutreachStep =
  | { step: 'message'; number: 1 | 2 }
  | { step: 'hand_over_call' }
  | { step: 'close'; reason: OutreachCloseReason };

const DAY_MS = 24 * 60 * 60_000;

/**
 * What the skill does next for a prospect, or null while it waits. Code decides; the agent's words
 * only fill the fixed lines. A job the prospect opened wins first, then a reply (ready for a call, or
 * the desk's own), then the follow-up and the lapse by the calendar.
 */
export function nextOutreachStep(facts: OutreachFacts, now: Date): OutreachStep | null {
  const stage = outreachStage(facts);
  if (stage === 'closed') return null;
  if (facts.wonJob) return { step: 'close', reason: 'won' };
  if (stage === 'handed_over') return null;
  if (stage === 'ready') return { step: 'hand_over_call' };
  if (stage === 'replied') return null;
  if (stage === 'new') return { step: 'message', number: 1 };
  const last = facts.messagedAt.at(-1)!;
  const quietDays = (now.getTime() - last.getTime()) / DAY_MS;
  if (stage === 'messaged')
    return quietDays >= OUTREACH_TIMING.followUpAfterDays ? { step: 'message', number: 2 } : null;
  return quietDays >= OUTREACH_TIMING.closeAfterFollowUpDays ? { step: 'close', reason: 'no_reply' } : null;
}

/** The fixed lines. A prospect is told who we are, what we do and that they can say stop; nothing else. */
export function outreachWords(
  kind: OutreachKind,
  step: 1 | 2,
  firstName: string | null,
): { subject: string; body: string } {
  const hello = `Hi ${firstName ?? 'there'}, it's Handy Services.`;
  const stop = "If you'd rather not hear from us, just say so and we won't write again.";
  if (step === 2)
    return {
      subject: 'Handy Services: just checking in',
      body: `${hello} We wrote a few days ago and didn't want to leave it hanging. If it would help to talk it through, reply here and we'll pick it up. ${stop}`,
    };
  switch (kind) {
    case 'win_back':
      return {
        subject: 'Handy Services: anything around the house?',
        body: `${hello} It's been a while since we did your job. If there's a repair or a small job you've been putting off, reply with what it is, and a photo if you can, and we'll price it for you. ${stop}`,
      };
    case 'partner':
      return {
        subject: 'Handy Services: repairs for your properties',
        body: `${hello} We do repairs and maintenance for letting agents and property managers, and price each job on what it needs. If you have repairs waiting, reply with the address and what's wrong, or tell us a good time for a short call. ${stop}`,
      };
    case 'referral':
      return {
        subject: 'Handy Services: a friend suggested us',
        body: `${hello} A friend of yours who has used us suggested we get in touch. We do repairs and small jobs around the home and price each one on what it needs. If there's something you need doing, reply with what it is and we'll price it for you. ${stop}`,
      };
  }
}

/** The body of a person naming a prospect: a partner, or a friend a customer asked us to contact. */
export const OutreachProspectRequest = z.strictObject({
  kind: z.enum(['partner', 'referral']),
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().max(254),
  /** The customer who asked us to contact their friend: required for a referral. */
  referredByPartyId: z.uuid().optional(),
});
export type OutreachProspectRequest = z.infer<typeof OutreachProspectRequest>;

export const OUTREACH_REFUSALS = [
  'bad_email',
  'already_known',
  'referrer_needed',
  'referrer_unknown',
] as const;
export type OutreachRefusal = (typeof OUTREACH_REFUSALS)[number];

export const OutreachProspectAnswer = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), partyId: z.uuid() }),
  z.strictObject({ ok: z.literal(false), refusal: z.enum(OUTREACH_REFUSALS) }),
]);
export type OutreachProspectAnswer = z.infer<typeof OutreachProspectAnswer>;

export const OUTREACH_ROUTES = {
  outreachProspect: {
    path: '/v1/outreach/prospects',
    method: 'POST',
    anyOf: ['desk.reply'],
    body: OutreachProspectRequest,
    response: OutreachProspectAnswer,
  },
} as const satisfies Record<string, ApiRoute>;
