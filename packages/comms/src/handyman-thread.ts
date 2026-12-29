/**
 * The assigned handyman's messages; channel and masking policy is owned by ../README.md.
 *
 * He sends as himself: the approver is `party:<his party id>` under the sender-registry row
 * `contractor.message`. There is no `contractor:` actor. The words go through the one outbound
 * gate, after the desk's full safety checks. A blocked message is not sent and is not held for
 * anyone: the answer is plain words, and he changes it and sends it again.
 *
 *   Handyman presets            those four taps are signed lines (`handyman_preset`). The guards
 *                               that police the desk's own wording skip them, so the taps can be
 *                               sent. A figure or a date in them is still read. Free text gets
 *                               every check, including cash and a contact detail.
 *
 *   Ask for photos              the quote screen's one ask (`ask_for_photos`), a signed line like
 *                               the four. Once her WhatsApp window has shut it goes as the
 *                               proposed utility template `quote_photos_request_v1`; until that is
 *                               approved and configured the gate refuses it, and the ask is held
 *                               for Ben as a message-unsent card rather than lost.
 *
 * The thread is the channel turns attributed to the job. It carries no phone number and no
 * address. Sending does not move the conversation onto that job. On a tenant's repair the turns are
 * the tenant's alone: those with the landlord are attributed to the job too, and carry the price and
 * its link.
 *
 * Customer-message routing and live-job eligibility are owned by ./live-jobs.ts.
 */
import { greetingFirstName, knownName } from '@handy-os/contracts';
import {
  partyActor,
  PROPOSED_TEMPLATES,
  type Actor,
  type HandymanMessageResult,
  type HandymanPreset,
  type HandymanPresetId,
  type HandymanThreadView,
  type JobStage,
  type MessageChannel,
} from '@handy-os/contracts';
import {
  appendEvent,
  DuplicateEventError,
  jobContactPartyId,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  CaseFileConflictError,
  canonical,
  checkPersonMessage,
  landPersonMessage,
  open,
  caseFileOfJob,
  partyOf,
  raiseMessageUnsent,
  saveCaseFile,
  type CaseFile,
  type ReplyChannel,
  type Stage,
  type WindowState,
} from '@handy-os/desk';
import { addressesOfParty, isUkNonMobile } from '@handy-os/identity';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { sendMessage, sendResultOf, WHATSAPP_WINDOW_MS, type SendResult } from './gate';
import { assignedMaskedLine } from './masked-numbers';
import { inboundUnopened } from './inbound-media';
import type { Providers, TemplateRef } from './providers/types';

const {
  assignments,
  bridgeCalls,
  conversations,
  events,
  jobs,
  objectives,
  parties,
  quoteLines,
  quotes,
  quoteVersions,
  turns,
} = schema;

const PHOTO_TEXT_UNAVAILABLE =
  "The customer can't send photos by text. Quote from the description or call them.";

const TEXT_CHANNELS = ['whatsapp', 'sms', 'email'] as const;
const VISIBLE_STATUSES = ['received', 'pending', 'sent', 'delivered'] as const;

/**
 * The fixed quick replies a handyman may send.
 * These symbolic ids are app choices, never Twilio ContentSids.
 */
export const HANDYMAN_MESSAGE_TEMPLATES: readonly HandymanPreset[] = [
  { id: 'on_my_way', label: 'On my way', body: 'On my way.' },
  { id: 'running_late', label: 'Running late', body: 'Running late. On my way.' },
  { id: 'arrived', label: 'Arrived', body: "I've arrived." },
  { id: 'need_access', label: 'Need access', body: 'Which door should I use?' },
] as const satisfies readonly HandymanPreset[];

/**
 * His ask for photos or a video of a job he is quoting without them: the quote screen's button, not
 * one of the thread's quick replies. It asks her to reply in the chat, where her media lands on the job.
 */
export const HANDYMAN_PHOTO_REQUEST: HandymanPreset = {
  id: 'ask_for_photos',
  label: 'Ask for photos',
  body: 'Could you send us a few photos or a short video of the job? Just reply here. If you send a video, talk us through what needs doing.',
};

/** The proposed utility copy the ask goes as once her WhatsApp window has shut. */
export const PHOTO_REQUEST_TEMPLATE = 'quote_photos_request_v1';

const PRESET_BY_ID = new Map<HandymanPresetId, HandymanPreset>(
  [...HANDYMAN_MESSAGE_TEMPLATES, HANDYMAN_PHOTO_REQUEST].map((preset) => [preset.id, preset]),
);

/** What she sees above the thread. His number is never the one on the message. */
export const HANDYMAN_THREAD_BANNER =
  'She sees your Handy number, never your own. This thread is kept on the job.';

const WINDOW_NOTICE = 'WhatsApp is closed until they message. Messages do not go by text instead.';
const NO_ADDRESS = 'There is no number for them, so nothing can be sent.';
const OPTED_OUT = 'They asked not to be contacted.';
const EMPTY = 'Type a message, or pick a quick one.';
/** PRD non-negotiable 6: his own number, or anyone else's, never goes to the customer. */
const PERSONAL_CONTACT =
  'A personal phone number or email cannot be sent. The customer reaches you through the job’s number.';
const FAILED = 'That did not go through. It was not sent. Try again.';
/** Without his masked number, neither free text nor quick replies may go by SMS (PRD requirement 18). */
const NO_MASKED_LINE =
  'They are not on WhatsApp, and texts go only through your Handy number, which is not set up yet. Ask the desk.';
const NOT_MOBILE = 'Their number cannot take a text, so it was not sent.';
const STILL_SENDING = 'That is still being sent.';
/** The photo ask with her WhatsApp shut and no approved template to carry it. */
const PHOTO_ASK_HELD =
  'WhatsApp is closed until they message, so the ask for photos has gone to Ben to send another way.';

/** The words the guard quoted from his message: the first quoted span of its note. */
function quoted(failure: string): string | undefined {
  return /"([^"]+)"/.exec(failure)?.[1];
}

/** We can't send "<his words>" because <the reason>, naming his words when the guard quoted them. */
function cantSend(words: string | undefined, because: string): string {
  return `We can't send ${words ? `"${words}"` : 'that'} because ${because}.`;
}

/** The figures the price guard listed, after the colon and before the sentence it found them in. */
function figuresIn(failure: string): string | undefined {
  return /:\s*([^:]+?)\s*\(in "/.exec(failure)?.[1];
}

/**
 * A claim about the business. When the sentence it sits in names a time, it reads as a timing promise:
 * quote from the claim to the end of the sentence, and offer the softer wording.
 */
function explainClaim(failure: string): string {
  const [claim, sentence] = Array.from(failure.matchAll(/"([^"]+)"/g), (m) => m[1]!);
  const time = sentence && /\bat (\d{1,2}(?::\d{2})?\s*(?:am|pm)?)(?!\w)/i.exec(sentence)?.[1];
  if (claim && sentence && time) {
    const words = sentence.slice(Math.max(0, sentence.indexOf(claim))).replace(/[.!?\s]+$/, '');
    return cantSend(
      words,
      `it reads as a timing promise - say "I'll aim to be there around ${time}" or leave the time out`,
    );
  }
  return cantSend(claim, 'it reads as the business making a promise or a claim');
}

/** The kind of contact detail his whole message carries: a number, an email address, a link, or a social handle. Null when it only asks to be contacted directly. */
function contactKind(message: string): string | null {
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(message)) return 'email address';
  if (/wa\.me|https?:|www\./i.test(message)) return 'link';
  if (/\d(?:[\s().-]?\d){8,}/.test(message)) return 'number';
  if (/\b(?:insta(?:gram)?|facebook|whats ?app)\b/i.test(message)) return 'social handle';
  return null;
}

/** Plain words for a check that refused his message. Never the guard's own note. */
function explainOne(failure: string, message: string): string {
  if (/window is shut/i.test(failure)) return WINDOW_NOTICE;
  if (/^there are no words/i.test(failure)) return EMPTY;
  switch (failure.split(':')[0]?.trim()) {
    case 'figure':
      return cantSend(figuresIn(failure), 'only the price on the quote can be sent');
    case 'date_time_duration':
      return cantSend(quoted(failure), 'only a date or time from the diary can be sent - leave it out');
    case 'commitment_fault':
      if (/moving a visit goes through the diary/.test(failure))
        return cantSend(
          quoted(failure),
          'moving a visit goes through the diary - give a time today, or say you are on your way',
        );
      return cantSend(quoted(failure), 'it reads as a promise, or as saying it was your fault');
    case 'business_claim':
      return explainClaim(failure);
    case 'disclosure':
      return cantSend(quoted(failure), 'that is for the office');
    case 'regulated':
      return cantSend(
        quoted(failure),
        'it reads as regulated work, such as gas or electrics, that you do not claim',
      );
    case 'held_part':
      return cantSend(quoted(failure), 'the office is dealing with that part');
    case 'voice':
      return cantSend(quoted(failure), 'it does not read as you - reword it');
    case 'one_reply':
      return cantSend(undefined, 'one message goes, then wait for a reply');
    case 'ask_ledger':
      return cantSend(quoted(failure), 'that question has already been asked');
    case 'length':
      return cantSend(undefined, 'it is too long - shorten it');
    case 'contact_detail': {
      const kind = contactKind(message);
      return cantSend(
        quoted(failure),
        kind
          ? `it shares your ${kind}, and your personal details are never shown; every message goes through the business number`
          : 'it asks them to contact you directly, and every message goes through the business number',
      );
    }
    case 'cash':
      return cantSend(quoted(failure), 'the customer pays Handy, not you directly');
    default:
      return 'That cannot be sent. Change it and try again.';
  }
}

function explanationsFor(failures: readonly string[], message: string): string[] {
  const out: string[] = [];
  for (const failure of failures) {
    const line = explainOne(failure, message);
    if (!out.includes(line)) out.push(line);
  }
  return out.length ? out : ['That cannot be sent. Change it and try again.'];
}

const blocked = (explanations: string[]): HandymanMessageResult => ({
  outcome: 'blocked',
  explanations,
  presets: [...HANDYMAN_MESSAGE_TEMPLATES],
});

/** The handyman who holds the job now: the live lead. Null when nobody does. */
export async function liveAssigneeOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  return row?.contractorPartyId ?? null;
}

export interface Reach {
  channel: MessageChannel | null;
  address: string | null;
  /** Shut only for WhatsApp, and only when her last message is outside the 24 hours. */
  state: 'open' | 'shut';
  opensUntil: string | null;
  notice: string | null;
  lastWhatsappAt: Date | null;
}

/** Where a message can go, from the addresses and the turns. A WhatsApp address is never invented. */
export async function reachOf(scope: BusinessScope, partyId: string, now: Date): Promise<Reach> {
  const addresses = await addressesOfParty(scope, partyId);
  const phone = addresses.find((address) => address.kind === 'phone_e164');
  const email = addresses.find((address) => address.kind === 'email');
  const shut = (notice: string | null): Reach => ({
    channel: null,
    address: null,
    state: 'shut',
    opensUntil: null,
    notice,
    lastWhatsappAt: null,
  });
  if (!phone && !email) return shut(NO_ADDRESS);
  if (!phone) {
    return {
      channel: 'email',
      address: email!.value,
      state: 'open',
      opensUntil: null,
      notice: null,
      lastWhatsappAt: null,
    };
  }
  if (isUkNonMobile(phone.value)) {
    return {
      channel: 'sms',
      address: phone.value,
      state: 'open',
      opensUntil: null,
      notice: null,
      lastWhatsappAt: null,
    };
  }
  const [last] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.partyIdentifierId, phone.identifierId),
        eq(turns.channel, 'whatsapp'),
        eq(turns.direction, 'inbound'),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  if (!last) {
    return {
      channel: 'sms',
      address: phone.value,
      state: 'open',
      opensUntil: null,
      notice: null,
      lastWhatsappAt: null,
    };
  }
  const until = last.at.getTime() + WHATSAPP_WINDOW_MS;
  if (now.getTime() < until) {
    return {
      channel: 'whatsapp',
      address: phone.value,
      state: 'open',
      opensUntil: new Date(until).toISOString(),
      notice: null,
      lastWhatsappAt: last.at,
    };
  }
  return {
    channel: 'whatsapp',
    address: phone.value,
    state: 'shut',
    opensUntil: null,
    notice: WINDOW_NOTICE,
    lastWhatsappAt: last.at,
  };
}

/** The desk's stage for a job that has no open conversation, so a day-of-job question is read at the right time. */
function stageFor(stage: JobStage): Stage {
  switch (stage) {
    case 'enquiry':
      return 'first_contact';
    case 'scoping':
    case 'chat_scoping':
      return 'scoping';
    case 'quoted':
      return 'quoted';
    case 'accepted':
    case 'scheduled':
    case 'in_progress':
    case 'verifying':
      return 'accepted';
    default:
      return 'done';
  }
}

function pounds(pence: number): string {
  return pence % 100 === 0 ? `£${pence / 100}` : `£${(pence / 100).toFixed(2)}`;
}

/** Figures of the approved quote only. A draft is not a price he may repeat. */
async function quoteFigures(scope: BusinessScope, jobId: string) {
  const [version] = await scope.tx
    .select({
      quoteId: quotes.id,
      versionId: quoteVersions.id,
      totalPence: quoteVersions.totalPence,
      depositPence: quoteVersions.depositPence,
    })
    .from(quotes)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quotes.businessId),
        eq(quoteVersions.quoteId, quotes.id),
        eq(quoteVersions.status, 'approved'),
      ),
    )
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)))
    .limit(1);
  if (!version) return [];
  const lines = await scope.tx
    .select({
      description: quoteLines.description,
      labourPence: quoteLines.labourPence,
      materialsPence: quoteLines.materialsPence,
      adjustmentPence: quoteLines.adjustmentPence,
      spare: quoteLines.spare,
    })
    .from(quoteLines)
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.versionId)))
    .orderBy(asc(quoteLines.position));
  return [
    ...lines.map((line) => ({
      quoteRef: version.quoteId,
      // An either-or option not kept is named as one, so it is never read as part of the total.
      line: line.spare ? `Either-or option, not in the total: ${line.description}` : line.description,
      amount: pounds(line.labourPence + line.materialsPence + line.adjustmentPence),
    })),
    { quoteRef: version.quoteId, line: 'total', amount: pounds(version.totalPence) },
    { quoteRef: version.quoteId, line: 'deposit', amount: pounds(version.depositPence) },
  ];
}

export function fileFor(input: {
  customerPartyId: string;
  customerName: string;
  jobStage: JobStage;
  openFile: CaseFile | null;
  channel: ReplyChannel;
  address: string;
  lastWhatsappAt: Date | null;
  now: Date;
}): CaseFile | null {
  const at = input.channel === 'whatsapp' ? (input.lastWhatsappAt?.toISOString() ?? null) : null;
  if (input.openFile) {
    const file = structuredClone(input.openFile);
    const party = partyOf(file, input.customerPartyId);
    if (!party) return null;
    const existing = party.channels.find((channel) => channel.kind === input.channel);
    if (existing) {
      existing.address = input.address;
      if (input.channel === 'whatsapp') existing.lastInboundAt = at;
    } else {
      party.channels.push({ kind: input.channel, address: input.address, lastInboundAt: at });
    }
    return file;
  }
  const key = canonical(input.address);
  if (!key) return null;
  const opened = open(
    {
      identity: {
        ok: true,
        personId: input.customerPartyId,
        customerId: null,
        role: 'known_customer',
        isNew: false,
        canonical: key,
        propertyId: null,
        landlordId: null,
        name: knownName(input.customerName),
      },
      channel: input.channel,
      address: input.address,
      firstTurn: {
        at: (input.channel === 'whatsapp' && input.lastWhatsappAt
          ? input.lastWhatsappAt
          : input.now
        ).toISOString(),
        channel: input.channel,
        kind: 'text',
        body: '.',
        media: [],
      },
    },
    { now: () => input.now },
  );
  if (!opened.ok) return null;
  opened.value.stage = stageFor(input.jobStage);
  return opened.value;
}

export interface HandymanSendInput {
  jobId: string;
  /** The handyman asking to send. The live lead of the job, or the send does not happen. */
  contractorPartyId: string;
  text?: string;
  preset?: HandymanPresetId;
  /** The complaint handoff (`turn.complaint_passed` subject) this message answers; unlinked messages answer none. */
  answersComplaint?: string;
  idempotencyKey: string;
}

export type HandymanSendResult = HandymanMessageResult | { outcome: 'absent' };

interface Ready {
  outcome: 'ready';
  customerPartyId: string;
  approver: Actor;
  channel: ReplyChannel;
  window: WindowState;
  bubbles: { text: string; gapMs: number }[];
  message: {
    body: string;
    channel: MessageChannel;
    lines?: { kind: string; text: string; kbId: null }[];
    /** The approved copy that carries the photo ask while her WhatsApp window is shut. */
    template?: TemplateRef;
  };
}

type Decided = Ready | HandymanSendResult;

type QuoteFigure = { quoteRef: string; line: string; amount: string };

type Loaded =
  | { kind: 'absent' }
  | {
      kind: 'job';
      jobId: string;
      customerPartyId: string;
      customerName: string;
      jobTitle: string;
      jobStage: JobStage;
      assignee: string | null;
      openFile: CaseFile | null;
      figures: QuoteFigure[];
      reach: Reach;
      /** His masked number on the job's live session, the only number his own words may go by SMS from. */
      maskedLine: string | null;
    };

async function load(scope: BusinessScope, input: HandymanSendInput, now: Date): Promise<Loaded> {
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      customerPartyId: jobContactPartyId,
      stage: jobs.stage,
      customerName: parties.displayName,
      jobTitle: objectives.title,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobContactPartyId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) return { kind: 'absent' };
  const assignee = await liveAssigneeOf(scope, job.id);
  const stored = await caseFileOfJob(scope, job.id);
  const openFile = stored?.file ?? null;
  let reach = await reachOf(scope, job.customerPartyId, now);
  if (input.preset === 'ask_for_photos' && reach.channel === 'sms') {
    const email = (await addressesOfParty(scope, job.customerPartyId)).find(
      (address) => address.kind === 'email',
    );
    if (email) reach = { ...reach, channel: 'email', address: email.value };
  }
  return {
    kind: 'job',
    jobId: job.id,
    customerPartyId: job.customerPartyId,
    customerName: job.customerName,
    jobTitle: job.jobTitle,
    jobStage: job.stage,
    assignee,
    openFile,
    figures: await quoteFigures(scope, job.id),
    reach,
    maskedLine: await assignedMaskedLine(scope, job.id, assignee, now),
  };
}

function decide(loaded: Loaded, input: HandymanSendInput, now: Date): Decided {
  if (loaded.kind !== 'job' || loaded.assignee !== input.contractorPartyId) return { outcome: 'absent' };
  const preset = input.preset ? PRESET_BY_ID.get(input.preset) : undefined;
  if (input.preset && !preset) return blocked([EMPTY]);
  const words = (preset?.body ?? input.text ?? '').trim();
  if (!words) return blocked([EMPTY]);
  const { reach } = loaded;
  if (!reach.channel || !reach.address) return blocked([reach.notice ?? NO_ADDRESS]);
  if (reach.state === 'shut')
    return preset === HANDYMAN_PHOTO_REQUEST ? photoAskTemplate(loaded, input) : blocked([WINDOW_NOTICE]);
  if (preset === HANDYMAN_PHOTO_REQUEST && reach.channel === 'sms') return blocked([PHOTO_TEXT_UNAVAILABLE]);
  if (reach.channel === 'sms' && !loaded.maskedLine) return blocked([NO_MASKED_LINE]);
  const file = fileFor({
    customerPartyId: loaded.customerPartyId,
    customerName: loaded.customerName,
    jobStage: loaded.jobStage,
    openFile: loaded.openFile ?? null,
    channel: reach.channel,
    address: reach.address,
    lastWhatsappAt: reach.lastWhatsappAt,
    now,
  });
  if (!file) return blocked(['That cannot be sent. Change it and try again.']);
  const approver = partyActor(input.contractorPartyId);
  const check = checkPersonMessage({
    file,
    partyId: loaded.customerPartyId,
    words,
    sender: 'contractor.message',
    approver,
    channel: reach.channel,
    quoteFigures: loaded.figures,
    liveQuoteRefs: new Set(loaded.figures.map((figure) => figure.quoteRef)),
    fixedLines: preset ? [{ kind: 'handyman_preset', text: preset.body, kbId: null }] : [],
    now,
  });
  if (!check.ok) return blocked(explanationsFor(check.failures, words));
  return {
    outcome: 'ready',
    customerPartyId: loaded.customerPartyId,
    approver,
    channel: check.channel,
    window: check.window,
    bubbles: check.bubbles,
    message: {
      body: check.bubbles.map((bubble) => bubble.text).join('\n'),
      channel: check.channel,
      ...(preset ? { lines: [{ kind: 'handyman_preset', text: preset.body, kbId: null }] } : {}),
    },
  };
}

/**
 * The photo ask once her WhatsApp window has shut: the approved utility copy, named by purpose, for
 * the gate to resolve. Its words are fixed, so the checks on his own wording do not apply.
 */
function photoAskTemplate(loaded: Extract<Loaded, { kind: 'job' }>, input: HandymanSendInput): Ready {
  const first = greetingFirstName(loaded.customerName);
  const variables: Record<string, string> = {
    ...(first ? { '1': first } : {}),
    '2': loaded.jobTitle.trim().toLowerCase() || 'your job',
  };
  const body = PROPOSED_TEMPLATES[PHOTO_REQUEST_TEMPLATE]!.body.replace(
    /\{\{(\d+)\}\}/g,
    (_, slot: string) => variables[slot] ?? 'there',
  );
  return {
    outcome: 'ready',
    customerPartyId: loaded.customerPartyId,
    approver: partyActor(input.contractorPartyId),
    channel: 'whatsapp',
    window: { state: 'shut', reason: 'more than 24 hours since her last WhatsApp message', opensUntil: null },
    bubbles: [{ text: body, gapMs: 0 }],
    message: { body, channel: 'whatsapp', template: { id: PHOTO_REQUEST_TEMPLATE, variables } },
  };
}

function fromGate(result: Exclude<SendResult, { outcome: 'sent' }>): HandymanSendResult {
  if (result.outcome === 'unknown')
    return {
      outcome: 'failed',
      explanation: 'Delivery is uncertain. The desk must check the original message before trying again.',
    };
  if (result.outcome === 'pending') return { outcome: 'failed', explanation: STILL_SENDING };
  if (result.outcome === 'failed')
    return {
      outcome: 'failed',
      explanation: result.attempts.some((attempt) => attempt.notMobile) ? NOT_MOBILE : FAILED,
    };
  switch (result.reason) {
    case 'not_permitted':
      return { outcome: 'absent' };
    case 'window_shut':
      return blocked([WINDOW_NOTICE]);
    case 'opted_out':
      return blocked([OPTED_OUT]);
    case 'no_address':
      return blocked([NO_ADDRESS]);
    case 'empty':
      return blocked([EMPTY]);
    case 'personal_contact':
      return blocked([PERSONAL_CONTACT]);
    default:
      return { outcome: 'failed', explanation: FAILED };
  }
}

async function landSent(
  scope: BusinessScope,
  ready: Ready,
  sent: { turnId: string; channel: MessageChannel; body: string },
  jobId: string,
  idempotencyKey: string,
  now: Date,
): Promise<void> {
  const attempt = async (): Promise<void> => {
    const held = await caseFileOfJob(scope, jobId);
    if (!held) return;
    const channel: ReplyChannel =
      sent.channel === 'whatsapp' || sent.channel === 'sms' || sent.channel === 'email'
        ? sent.channel
        : ready.channel;
    const landed = landPersonMessage(
      {
        file: held.file,
        partyId: ready.customerPartyId,
        approver: ready.approver,
        // So whoever reads the case later (the lead agent) is told these are his words, not Ben's.
        sentAs: 'handyman',
        channel,
        window:
          channel === ready.channel
            ? ready.window
            : { state: 'open', reason: `${channel} has no window`, opensUntil: null },
        bubbles: channel === ready.channel ? ready.bubbles : [{ text: sent.body, gapMs: 0 }],
        turnId: sent.turnId,
        sendId: idempotencyKey,
      },
      { now: () => now },
    );
    if (!landed.ok) return;
    await saveCaseFile(scope, held, { by: ready.approver, now });
  };
  try {
    await attempt();
  } catch (error) {
    if (!(error instanceof CaseFileConflictError)) throw error;
    await attempt();
  }
}

/**
 * Send the handyman's message, or say why it cannot go. `absent` means the job is not his.
 * A safety block does not call the gate, so nothing is written as a refused send and nothing is
 * queued for anyone else.
 */
export async function sendHandymanMessage(
  db: Database,
  context: BusinessContext,
  input: HandymanSendInput,
  deps: { providers: Providers; now?: () => Date },
): Promise<HandymanSendResult> {
  const now = (deps.now ?? (() => new Date()))();
  const loaded = await withBusiness(db, context, (scope) => load(scope, input, now));
  const ready = decide(loaded, input, now);
  if (ready.outcome !== 'ready') return ready;
  // One request is one send, whatever link a replay carries: the link is bound to the original send only,
  // so a replay can neither send again nor turn an old message into an answer.
  const intentKey = input.idempotencyKey;
  const baseKey = `contractor.message:${input.jobId}:${input.contractorPartyId}:${intentKey}`;
  const sendKey = await withBusiness(db, context, async (scope) => {
    let key = baseKey;
    if (input.preset !== 'ask_for_photos') return key;
    for (let attempt = 1; ; attempt++) {
      const prior = await sendResultOf(scope, key);
      if (!prior || (prior.outcome !== 'refused' && prior.outcome !== 'failed')) return key;
      key = `${baseKey}:retry:${attempt}`;
    }
  });
  await withBusiness(db, context, async (scope) => {
    // A send that already went keeps the choice it had; a replay never gives it one.
    if (await sendResultOf(scope, sendKey)) return;
    await recordAnswerIntent(scope, input, sendKey, ready.approver);
  }).catch((error: unknown) => {
    // The first request's choice stands, whatever a concurrent request with the same key carries.
    if (!(error instanceof DuplicateEventError)) throw error;
  });
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'contractor.message',
      ...(input.preset === 'ask_for_photos' ? { mediaReplyRequired: true } : {}),
      approver: ready.approver,
      toPartyId: ready.customerPartyId,
      channel: ready.message.channel,
      body: ready.message.body,
      ...(ready.message.lines ? { lines: ready.message.lines } : {}),
      ...(ready.message.template ? { template: ready.message.template } : {}),
      // His key is namespaced so it cannot match another send in the business.
      idempotencyKey: sendKey,
      jobId: input.jobId,
    },
    { providers: deps.providers, now: () => now },
  );
  if (sent.outcome === 'refused' && sent.reason === 'window_shut' && ready.message.template) {
    // No approved copy to carry the ask: Ben gets it, once per job, rather than it being lost.
    await withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: input.jobId,
        key: `photo_request:${input.jobId}`,
        refusal: 'photo_request_window_shut',
        by: ready.approver,
        at: now,
      }),
    );
    return blocked([PHOTO_ASK_HELD]);
  }
  if (sent.outcome !== 'sent') return fromGate(sent);
  await withBusiness(db, context, (scope) =>
    landSent(
      scope,
      ready,
      { turnId: sent.turnId, channel: sent.channel, body: sent.duplicate ? sent.body : ready.message.body },
      input.jobId,
      intentKey,
      now,
    ),
  );
  // The link is the one his first request recorded, whether this call sent the message or replays it.
  await withBusiness(db, context, (scope) =>
    recordComplaintAnswered(scope, input, sendKey, sent.turnId, ready.approver),
  ).catch((error: unknown) => {
    // A concurrent request recorded this same reply's link first.
    if (!(error instanceof DuplicateEventError)) throw error;
  });
  return {
    outcome: 'sent',
    turnId: sent.turnId,
    channel: sent.channel,
    fellBackToSms: sent.fellBack,
    body: sent.duplicate ? sent.body : ready.message.body,
  };
}

/** Of these complaint turns, those that carry their burst's handoff card: the one turn the follow-up clock watches. */
async function canonicalComplaints(scope: BusinessScope, turnIds: string[]): Promise<Set<string>> {
  if (!turnIds.length) return new Set();
  const cards = await scope.tx
    .select({ key: schema.exceptions.publicKey })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        inArray(
          schema.exceptions.publicKey,
          turnIds.map((id) => `complaint_with_handyman:${id}`),
        ),
      ),
    );
  return new Set(cards.map((card) => card.key.slice('complaint_with_handyman:'.length)));
}

/**
 * Whether a reply of his, sent from the job thread as the answer to this complaint, reached the customer: the
 * gate sent or delivered it. The thread view and the aftercare clock both ask this, so a reply the provider later
 * reports failed answers nothing in either.
 */
export async function complaintAnswered(
  scope: BusinessScope,
  complaintTurnId: string,
  contractorPartyId: string,
): Promise<boolean> {
  // Read from the choice recorded before each send and the gate's own result for that send, so a reply that
  // went and was never linked afterwards still answers.
  const intents = await scope.tx
    .select({ key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.complaint_answer_intended'),
        sql`${events.payload}->>'complaintTurnId' = ${complaintTurnId}`,
        sql`${events.payload}->>'contractorPartyId' = ${contractorPartyId}`,
      ),
    );
  for (const row of intents) {
    const prior = await sendResultOf(scope, row.key.slice(INTENT_PREFIX.length));
    if (prior?.outcome !== 'sent') continue;
    const [reply] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.id, prior.turnId),
          eq(turns.direction, 'outbound'),
          eq(turns.approver, partyActor(contractorPartyId)),
          inArray(turns.status, ['sent', 'delivered']),
        ),
      );
    if (reply) return true;
  }
  return false;
}

const INTENT_PREFIX = 'turn.complaint_answer_intended:';

/**
 * Writes down which complaint a send answers, before it goes; the first request for a key decides, none included.
 * Only a canonical handoff of this job to this handyman can be answered; anything else is recorded as no link.
 */
async function recordAnswerIntent(
  scope: BusinessScope,
  input: HandymanSendInput,
  sendKey: string,
  by: Actor,
): Promise<void> {
  const named = input.answersComplaint ?? null;
  const complaintTurnId = named && (await answerableComplaint(scope, input, named)) ? named : null;
  await appendEvent(scope, {
    type: 'turn.complaint_answer_intended',
    actor: by,
    subjectId: input.jobId,
    payload: { jobId: input.jobId, contractorPartyId: input.contractorPartyId, complaintTurnId },
    idempotencyKey: `${INTENT_PREFIX}${sendKey}`,
    jobId: input.jobId,
  });
}

async function answerableComplaint(
  scope: BusinessScope,
  input: HandymanSendInput,
  complaintTurnId: string,
): Promise<boolean> {
  const [passed] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.complaint_passed'),
        eq(events.subjectId, complaintTurnId),
      ),
    )
    .limit(1);
  const handoff = passed?.payload as { jobId?: string; contractorPartyId?: string } | undefined;
  if (handoff?.jobId !== input.jobId || handoff.contractorPartyId !== input.contractorPartyId) return false;
  return (await canonicalComplaints(scope, [complaintTurnId])).has(complaintTurnId);
}

/**
 * Links a sent reply to the complaint its send was meant to answer, as recorded before it went. Only a
 * canonical handoff to this handyman on this job can be answered, and the key makes a retry record it once.
 */
async function recordComplaintAnswered(
  scope: BusinessScope,
  input: HandymanSendInput,
  sendKey: string,
  replyTurnId: string,
  by: Actor,
): Promise<void> {
  const [intent] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.complaint_answer_intended'),
        eq(events.idempotencyKey, `${INTENT_PREFIX}${sendKey}`),
      ),
    )
    .limit(1);
  const complaintTurnId = (intent?.payload as { complaintTurnId?: string | null } | undefined)
    ?.complaintTurnId;
  if (!complaintTurnId) return;
  const [already] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.complaint_answered'),
        eq(events.idempotencyKey, `turn.complaint_answered:${replyTurnId}`),
      ),
    )
    .limit(1);
  if (already) return;
  await appendEvent(scope, {
    type: 'turn.complaint_answered',
    actor: by,
    subjectId: complaintTurnId,
    payload: { jobId: input.jobId, contractorPartyId: input.contractorPartyId, replyTurnId },
    idempotencyKey: `turn.complaint_answered:${replyTurnId}`,
    jobId: input.jobId,
  });
}

function speaker(
  direction: string,
  approver: string | null,
  assignee: string | null,
): 'customer' | 'handyman' | 'desk' {
  if (direction === 'inbound') return 'customer';
  if (assignee && approver === partyActor(assignee)) return 'handyman';
  return 'desk';
}

/**
 * The thread on one job. Null when the job is not in this business, or the person asking is not
 * its handyman and not the desk. An offered handyman gets nothing, so another job is not revealed.
 */
export async function readHandymanThread(
  scope: BusinessScope,
  input: { jobId: string; partyId: string; desk: boolean; now: Date },
): Promise<HandymanThreadView | null> {
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      customerPartyId: jobContactPartyId,
      tenantPartyId: jobs.tenantPartyId,
      customerName: parties.displayName,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobContactPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) return null;
  const assignee = await liveAssigneeOf(scope, job.id);
  if (!input.desk && assignee !== input.partyId) return null;
  const reach = await reachOf(scope, job.customerPartyId, input.now);
  const rows = await scope.tx
    .select({
      id: turns.id,
      at: turns.occurredAt,
      direction: turns.direction,
      body: turns.body,
      media: turns.media,
      status: turns.status,
      approver: turns.approver,
      channel: turns.channel,
    })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, job.id),
        job.tenantPartyId
          ? inArray(
              turns.conversationId,
              scope.tx
                .select({ id: conversations.id })
                .from(conversations)
                .where(
                  and(
                    eq(conversations.businessId, scope.businessId),
                    eq(conversations.partyId, job.tenantPartyId),
                  ),
                ),
            )
          : undefined,
        // Texts, and a call once its transcript is in: what was said on the phone is on the job too.
        or(inArray(turns.channel, [...TEXT_CHANNELS]), and(eq(turns.channel, 'call'), ne(turns.body, ''))),
        inArray(turns.status, [...VISIBLE_STATUSES]),
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(turns.id));
  const eventRows = await scope.tx
    .select({
      id: events.id,
      subjectId: events.subjectId,
      at: events.occurredAt,
      type: events.type,
      payload: events.payload,
    })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.jobId, job.id)))
    .orderBy(asc(events.seq));
  const callIds = eventRows.filter((row) => row.type === 'call.recorded').map((row) => row.subjectId);
  // The office's calls on his job: Ben answered her, or rang her. Neither leg is his.
  const callTurnIds = rows.filter((row) => row.channel === 'call').map((row) => row.id);
  const officeBridges =
    callIds.length || callTurnIds.length
      ? await scope.tx
          .select({ callId: bridgeCalls.callId, turnId: bridgeCalls.turnId })
          .from(bridgeCalls)
          .where(
            and(
              eq(bridgeCalls.businessId, scope.businessId),
              eq(bridgeCalls.jobId, job.id),
              isNull(bridgeCalls.contractorPartyId),
              inArray(bridgeCalls.status, ['connected', 'completed']),
            ),
          )
      : [];
  const officeCalls = new Set(officeBridges.map((b) => b.callId).filter((id): id is string => !!id));
  const officeTurns = new Set(officeBridges.map((b) => b.turnId).filter((id): id is string => !!id));
  const callStatuses = new Map<string, unknown>();
  if (callIds.length) {
    const statusRows = await scope.tx
      .select({ subjectId: events.subjectId, payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'call.status_changed'),
          inArray(events.subjectId, callIds),
        ),
      )
      .orderBy(asc(events.seq));
    for (const row of statusRows)
      callStatuses.set(row.subjectId, (row.payload as Record<string, unknown>).to);
  }
  // One burst of messages is one complaint, carried by the card raised for its first turn.
  const passedRows = eventRows.filter((row) => row.type === 'turn.complaint_passed');
  const canonical = await canonicalComplaints(
    scope,
    passedRows.map((row) => row.subjectId),
  );
  let openComplaint: { subjectId: string } | undefined;
  for (const row of passedRows.filter((passed) => canonical.has(passed.subjectId)).reverse()) {
    const to = (row.payload as { contractorPartyId?: string }).contractorPartyId;
    if (to && !(await complaintAnswered(scope, row.subjectId, to))) {
      openComplaint = row;
      break;
    }
  }
  const visibleEvents = eventRows.flatMap((row) => {
    const payload = row.payload as Record<string, unknown>;
    let label: string | null = null;
    let tone: 'neutral' | 'success' | 'warning' = 'neutral';
    if (
      row.type === 'document.recorded' &&
      (payload.kind === 'customer_photo' || payload.kind === 'customer_video')
    ) {
      label = payload.kind === 'customer_video' ? 'Video received' : 'Photo received';
    } else if (row.type === 'quote.version_offered') label = 'Extra work proposed';
    else if (row.type === 'quote.version_approved') {
      label = 'Quote approved';
      tone = 'success';
    } else if (row.type === 'booking.confirmed') {
      label = 'Booked';
      tone = 'success';
    } else if (row.type === 'payment.received') {
      label = 'Payment received';
      tone = 'success';
    } else if (row.type === 'job.progress_reported' && payload.step === 'on_my_way') label = 'On the way';
    else if (row.type === 'job.progress_reported' && payload.step === 'arrived') label = 'Arrived';
    else if (row.type === 'job.completed') {
      label = 'Work completed';
      tone = 'success';
    } else if (row.type === 'turn.complaint_passed') {
      // Her complaint about the work is his to deal with (the founder, 26 Nov 2026).
      label = 'Customer not happy with the work: over to you';
      tone = 'warning';
    } else if (row.type === 'call.recorded') {
      const status = callStatuses.get(row.subjectId) ?? payload.status;
      label = officeCalls.has(row.subjectId)
        ? 'Office took a call'
        : status === 'no_answer' || status === 'busy' || status === 'failed'
          ? 'Missed call'
          : 'Call';
      tone = label === 'Missed call' ? 'warning' : 'neutral';
    }
    return label ? [{ id: row.id, at: row.at.toISOString(), label, tone }] : [];
  });
  return {
    jobId: job.id,
    customerName: job.customerName,
    banner: HANDYMAN_THREAD_BANNER,
    window: {
      state: reach.state,
      channel: reach.channel,
      opensUntil: reach.opensUntil,
      notice: reach.notice,
    },
    presets: [...HANDYMAN_MESSAGE_TEMPLATES],
    events: visibleEvents,
    openComplaintTurnId: openComplaint?.subjectId ?? null,
    messages: rows.map((row) => ({
      id: row.id,
      at: row.at.toISOString(),
      direction: row.direction === 'inbound' ? 'in' : 'out',
      from: speaker(row.direction, row.approver, assignee),
      body: row.body,
      ...(row.channel === 'call' ? { call: true as const } : {}),
      ...(officeTurns.has(row.id) ? { office: true as const } : {}),
      ...(inboundUnopened(row.media).length ? { unopened: inboundUnopened(row.media) } : {}),
      status:
        row.status === 'received' || row.status === 'pending' || row.status === 'delivered'
          ? row.status
          : 'sent',
    })),
  };
}
