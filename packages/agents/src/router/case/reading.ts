/**
 * The case router's model reading (WP1; TECHNICAL-DECISIONS.md 6 and 7): Haiku 5.5 at low effort,
 * through the model layer, with the GA structured output `{intent, case_id, urgency, confidence,
 * entities}` over the closed taxonomy in @handy-os/contracts. The reading classifies one inbound
 * message and names the open case it belongs to; it never writes to anyone and never sees a tool.
 *
 * The confidence is the model's own, clamped to 0..1 in code: the GA grammar carries no numeric
 * bounds (decision 7), so a bound in the schema would only turn a reading of 1.2 into a failed one.
 */
import { ROUTER_INTENTS, URGENCY_LEVELS, type ContactKind, type RouterIntent } from '@handy-os/contracts';
import type { ModelCallRecord, SafetyEmergencyKind } from '@handy-os/desk';
import { z } from 'zod';
import { ROUTER_MODEL, type ModelClient } from '../../models/clients';

/** The danger now a message can report, each with its fixed safety line (`SAFETY_LINES`), or none. */
export const DANGER_KINDS = [
  'none',
  'gas',
  'carbon_monoxide',
  'electrical',
  'water',
  'structural',
  'injury',
] as const satisfies readonly (SafetyEmergencyKind | 'none')[];

/**
 * The reading. Its last three fields are the model's judgements of the message that word lists kept
 * getting wrong in new ways (batch 5, the captain, 29 Oct 2026: "move the judgements of emergency,
 * anger aimed at us, and what counts as a question to the model, with the word lists kept only as an
 * add-only safety net"): the danger now it reports, whether its anger is aimed at us, and the
 * questions it asks us. Each is caught to its empty value, so a reading that leaves one out or names
 * something outside it still routes: the belts in code read the same words beside it.
 */
export const caseReadingSchema = z.object({
  intent: z.enum(ROUTER_INTENTS),
  /** One of the open cases offered, by its reference; null for a new case or no case. */
  case_id: z.string().nullable(),
  urgency: z.enum(URGENCY_LEVELS),
  /** How sure the reading is of its intent and case, 0 to 1. */
  confidence: z.number(),
  /** What the message names, in the sender's own words; null where it names none. */
  entities: z.object({
    job: z.string().nullable(),
    location: z.string().nullable(),
    when: z.string().nullable(),
  }),
  /** The danger to people or the home happening now that this message reports; none when it reports none. */
  danger: z.enum(DANGER_KINDS).catch('none'),
  /** The sender is angry with us: our work, our people, our service or how we have treated them. */
  anger_at_us: z.boolean().catch(false),
  /** Each question the message asks us, in the sender's own words; empty when it asks nothing. */
  questions: z.array(z.string()).catch([]),
});
export type CaseReading = z.infer<typeof caseReadingSchema>;

/** One of the sender's open cases, as the router is shown it: a reference and a few words, never a customer's own. */
export interface OpenCase {
  /** The case's reference, which the reading names back (`case:<id>`). */
  ref: string;
  /** What the case is about, in the business's words: the job type, or "enquiry". */
  label: string;
  /** Where the case is: enquiry, quoted, booked, in progress, done. */
  stage: string;
  /**
   * A landlord's standing conversation about their own record, which is no piece of work: only a
   * `landlord_account` message, or one with no case of work to be about, attaches to it.
   */
  account?: true;
  /** The last message on it, either way; null when unknown. */
  lastActivityAt: Date | null;
  /**
   * The last few messages on it before this one, oldest first, ending with ours: so an answer to our
   * question is read as one. Absent when none is known. Never put on an event.
   */
  recent?: readonly { from: 'us' | 'customer'; words: string }[];
  /** A finished job only: we asked how it went and she has not written since, so her next message answers that. */
  awaitsCheckAnswer?: true;
  /** A finished job only: we asked whether the fault she described has happened, and her next message is the answer. */
  awaitsClaimAnswer?: true;
}

/** One inbound message, as the router reads it. */
export interface CaseRouterInput {
  channel: 'whatsapp' | 'sms' | 'email' | 'form' | 'call';
  text: string;
  mediaCount: number;
  contact: { known: boolean; kind: ContactKind };
  openCases: readonly OpenCase[];
  /**
   * Jobs finished within their guarantee. The reading may name one for a thank-you, a review, a
   * referral or a claim about that job; they are never open cases, so nothing else in the routing
   * counts them.
   */
  finishedCases?: readonly OpenCase[];
  /** When the message arrived; the clock for recency. */
  at: Date;
}

const INTENT_LINES: Record<RouterIntent, string> = {
  new_enquiry:
    'asks about new work: describes a job, asks for a quote or a price, or asks whether we do something; or gives details of a job still being scoped (first_contact or scoping), on that case',
  quote_followup:
    'about a quote already sent: a line on it, the price, whether it is still valid, accepting it',
  booked_job:
    'about a visit already booked: the time, moving the date, the handyman running late or not here yet',
  post_job: 'after a finished job: an invoice, a receipt, a thank-you, or a question about the work we did',
  complaint:
    'unhappy with us or our work: a no-show, mess, damage, rudeness, work that failed, or wanting money back',
  handyman_ops: "a handyman's own business with us: addresses, running late, a job done, the app",
  recruitment: 'someone looking for work with us: a tradesperson or handyman asking about subcontract work',
  supplier_or_spam:
    'a supplier, a sales pitch, marketing, a delivery or system notice, anything not a customer',
  unclear: 'nothing to go on: a greeting, a single word, a question mark',
  landlord_account:
    'only from a sender who is a landlord: a question about their homes, tenants, visits, papers, plan, charges or their page, or about where a repair at one of their homes stands, that asks for no new work. Also their record kept up to date: a visit day, something to check at the next visit, where a thing is or what an item is, a safety paper or certificate they send, or their yes or no to a question we asked about one of these. A job they want done is a new_enquiry, and the price or booking of a quote sent to them is a quote_followup or booked_job',
};

const SYSTEM = [
  'You route one inbound message for a small handyman business. You classify it and name the case it belongs to; you never reply and never see a tool.',
  'intent, exactly one of:',
  ...ROUTER_INTENTS.map((i) => `- ${i}: ${INTENT_LINES[i]}`),
  'Damage or a fault the customer wants fixed is a new_enquiry, not a complaint, unless they say it is our own work that failed or our handyman caused it. A refund demand is a complaint.',
  'A photo or video with no words from a sender not known to the business is a new_enquiry: they are showing us the job. supplier_or_spam needs words that show it; never read it from an attachment alone.',
  'Someone who asks us to do work, even for a letting agent, landlord, estate or property manager, or for many properties, is a new_enquiry: supplier_or_spam is only for someone selling to us or notifying us, never someone asking to buy our work.',
  'Pressing for a price, or impatience at the wait for one, on a job still being scoped (first_contact, scoping or ready, no quote sent yet) is that case\'s new_enquiry and never a complaint: "so is it a price or not?", "I\'ve been waiting ages", "how much longer?", "just give me a price", "too many questions". They want the quote; nothing of ours has failed.',
  'Shock at a price or pushing back on it, and haggling, are never a complaint and never anger_at_us: "£219???? Are you mad?", "that\'s way too much", "you\'re having a laugh", "can you do it any cheaper?" are a quote_followup on the case with that quote (new_enquiry before one is sent), a confident reading. Nothing of ours has failed; the price is ours to explain.',
  'A question or remark about whether they are talking to AI, a bot or a real person ("didn\'t realise this was AI", "am I talking to a robot?") is the case\'s own business at its stage, never a complaint and never anger_at_us.',
  'urgency: none for ordinary work, even when they say asap or want it soon; urgent when they cannot use their home safely until it is fixed (locked out, no heating or hot water, a leak they cannot isolate, a door or window that will not lock); emergency when there is water pouring or flooding, a smell of gas, smoke, sparking, or something about to fall. Ordinary fallen or damaged fence panels, including storm damage from last night, are none only when there is no ongoing danger. This exception never applies to active danger: a structure leaning over a pavement or path, about to fall, blocking access, or damaged and near people keeps the urgent or emergency rule above. Something about to fall is emergency. Cannot secure the home means a broken front door, lock or window, not ordinary fence damage.',
  'case_id: when the sender has open cases, the one this message is about, by its reference exactly as listed. With one open case and a message that carries on with it, that case. A new job from a known sender is null. When it could be more than one and the words do not say which, null with a low confidence.',
  'A message that carries on with the only open case is a confident reading, at whatever stage the case is listed: the open case gives short words their meaning, and the words say what the message is about where the stage does not. A yes or a go-ahead to the work is a quote_followup on it; asking whether or when the handyman is coming is a booked_job on it.',
  'A message about their quote or its link (it has expired, it will not open, they meant to book it, can they still book) is a quote_followup on the case with that quote, however long ago it was sent, and a confident reading: never new work.',
  'Details about a job already being scoped (first_contact or scoping), such as sizes, materials, the wall, what they are supplying, an answer to our question or a correction ("two shelves not three"), belong to that case: a new_enquiry on it, and a confident reading. They are not a new job and not unclear.',
  'An open case may list its latest messages, oldest first, ending with ours. Read the message as the reply to our last one: an answer to our question on that case is about that case, however it reads on its own. A part they have ordered, a delivery day, a make or a model number in answer to our question is the customer telling us about their job, never a supplier, a delivery notice or spam.',
  'confidence: 0 to 1, how sure you are of the intent and the case together. Below 0.5 when the message gives almost nothing to go on.',
  'entities: the job, the location and any time they name, in their own words, each null when they name none.',
  'danger: the danger to people or the home happening now that this message reports, by its kind: gas (a smell of gas, a gas leak), carbon_monoxide (a CO alarm going off, CO symptoms), electrical (sparking, smoking, burning or melting at a socket, switch, plug or fuse box, bare live wires, someone getting a shock), water (water pouring, flooding, coming through a ceiling, a burst pipe, a leak they cannot stop or isolate), structural (a ceiling, wall or chimney that has come down, is collapsing or is about to fall, or anything about to fall onto people, a path or a road), injury (someone hurt). none for everything else: a drip, a slow or contained leak, a leak they have isolated, damage that has settled (a gate, door, fence panel, shed or gutter that is down, broken or hanging off, storm damage from last night with nothing still falling), a door, lock or window fault, no heating or hot water, a lock-out, gas work or a boiler they want serviced or say is fine, a question about whether we do emergency work, a danger they say is over or denied ("not sparking", "nobody was hurt"), and a follow-up to a danger already answered on this case (the open case\'s latest messages carry our safety advice) that reports nothing new.',
  'anger_at_us: true when the sender is angry with us: our work, our handyman, our service, being kept waiting or chased, or how we have treated them (swearing at us, "this is a joke", "useless", "fuming with you"). false for anger at someone or something else (a landlord, a neighbour, another firm, the weather, the job itself), for stress or worry, for a plain complaint said calmly, and for a customer who is only blunt or impatient for their price while the job is still being scoped ("is it a price or not?", "I\'ve been waiting ages") with no swearing, insult or say-so that they are angry.',
  'questions: each question the message asks us, in the sender\'s own words, one item per question, with or without a question mark ("can you also do the gate", "how much roughly"). Empty when it asks nothing: an answer, a statement, a thanks or ok, a greeting alone, or a rhetorical question ("you know?", "what can you do eh").',
  'Reply with the JSON object only.',
].join('\n');
/** The stable prompt, for the cache pre-warm at deploy (`../../models/prewarm.ts`). */
export const CASE_ROUTER_SYSTEM = SYSTEM;

const ago = (from: Date | null, at: Date): string => {
  if (!from) return 'unknown';
  const hours = Math.max(0, Math.round((at.getTime() - from.getTime()) / 3_600_000));
  return hours < 48 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`;
};

/** What the model is shown: the channel, who the sender is to us, their open cases and the message. */
export function caseRouterUser(input: CaseRouterInput): string {
  const cases = input.openCases.length
    ? input.openCases.flatMap((c) => [
        `- ${c.ref}: ${c.label}, ${c.stage}, last message ${ago(c.lastActivityAt, input.at)}`,
        ...(c.recent?.length
          ? [
              `  Latest on ${c.ref}, oldest first:`,
              ...c.recent.map((m) => `  - ${m.from}: ${JSON.stringify(m.words)}`),
            ]
          : []),
      ])
    : ['- none'];
  const finished = (input.finishedCases ?? []).map(
    (c) => `- ${c.ref}: ${c.label}, ${c.stage}, finished, last message ${ago(c.lastActivityAt, input.at)}`,
  );
  return [
    `Channel: ${input.channel}.`,
    `Sender: ${
      input.contact.kind === 'landlord'
        ? 'a landlord whose homes we hold on record'
        : input.contact.known
          ? 'known to the business'
          : 'not known to the business'
    }.`,
    'Open cases:',
    ...cases,
    ...(finished.length ? ['Finished jobs, still under our guarantee:', ...finished] : []),
    input.mediaCount ? `The message carries ${input.mediaCount} photo or video attachment(s).` : '',
    'Message:',
    input.text.trim() || '[no words]',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The case a reading names, as it is listed. The model sometimes names a case by its bare id, without
 * the `case:` it was shown (the live golden 220, 26 Nov 2026: "4bb8c0c7-..." for "case:4bb8c0c7-..."),
 * and a name that matches no listed case is read as a new job: her extra tap opened a second case
 * beside her quoted one. A bare id, or one in other capitals, is the listed case it names.
 */
export function listedRef(caseId: string | null, openCases: readonly Pick<OpenCase, 'ref'>[]): string | null {
  const named = caseId?.trim();
  if (!named) return caseId;
  if (openCases.some((c) => c.ref === named)) return named;
  const bare = named.replace(/^case:\s*/i, '').toLowerCase();
  return openCases.find((c) => c.ref.replace(/^case:/, '').toLowerCase() === bare)?.ref ?? named;
}

export interface ReadResult {
  reading: CaseReading | null;
  call: ModelCallRecord;
  error: string | null;
}

/**
 * The output budget of one reading. Thinking is adaptive and spends from the same budget as the
 * answer, so a budget sized for the JSON alone is cut off mid-object when the model thinks first:
 * at 400, about one reading in 26 on the bench of 22 Oct 2026 came back truncated and unparseable.
 */
export const CASE_READING_MAX_TOKENS = 2000;

/**
 * The model's reading of one message. An answer that came back unusable (cut off, or not the
 * schema) is asked for once more; a refusal or a provider failure is not. A reading that still
 * fails is null with the error, and the caller treats it as no confidence.
 */
export async function readCase(input: CaseRouterInput, client: ModelClient): Promise<ReadResult> {
  const read = () =>
    client.structured({
      role: 'router',
      model: ROUTER_MODEL,
      effort: 'low',
      system: SYSTEM,
      user: caseRouterUser(input),
      schema: caseReadingSchema,
      maxTokens: CASE_READING_MAX_TOKENS,
    });
  let res = await read();
  if (!res.output && !res.refused && (res.failure ?? 'output') === 'output') res = await read();
  const reading = res.output
    ? {
        ...res.output,
        case_id: listedRef(res.output.case_id, [...input.openCases, ...(input.finishedCases ?? [])]),
        confidence: Math.min(
          1,
          Math.max(0, Number.isFinite(res.output.confidence) ? res.output.confidence : 0),
        ),
      }
    : null;
  return {
    reading,
    call: res.record,
    error: reading ? null : (res.error ?? (res.refused ? 'the model declined the request' : 'no reading')),
  };
}
