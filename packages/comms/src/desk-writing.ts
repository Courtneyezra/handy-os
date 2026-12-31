/**
 * Ben's own typed words to a customer, from a card or an opened job. They carry his authority and no
 * content checks (rulings 43, 145, 185); the channel rules still apply. They leave only through the
 * gate, as `desk.human_reply`.
 *
 * Typed words go by WhatsApp inside its 24 hours, or by email. A text carries only approved copy, so
 * a customer a text would be the only way to reach is not written to (ruling 34), unless an email
 * address stands in. Where neither carries his words, a paid customer's link to pick a day can still
 * go as its approved WhatsApp template.
 */
import {
  greetingFirstName,
  partyActor,
  PICK_DAY_TEMPLATE,
  PROPOSED_TEMPLATES,
  type Actor,
  type DeskSendResult,
  type DeskWritingView,
} from '@handy-os/contracts';
import {
  jobInvolves,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  allContactStops,
  CaseFileConflictError,
  caseFileOfJob,
  checkPersonMessage,
  landPersonMessage,
  loadCaseFile,
  partyOf,
  saveCaseFile,
  type PersonMessageCheck,
  type PersonMessageSent,
  type StoredCaseFile,
} from '@handy-os/desk';
import { addressesOfParty, isUkNonMobile } from '@handy-os/identity';
import { and, desc, eq } from 'drizzle-orm';
import { resolveApprovedTemplate } from './approved-templates';
import { sendMessage, type SendResult } from './gate';
import { fileFor, reachOf } from './handyman-thread';
import { jobTopic } from './picks-notice';
import type { Providers, TemplateRef } from './providers/types';
import { notOnWhatsApp } from './sms-policy';

const { caseFiles, conversations, jobs, objectives, parties } = schema;

export interface DeskWritingTarget {
  conversationId: string;
  /** The job the words are about, when the card or page has one. */
  jobId?: string;
}

interface Writing {
  customerPartyId: string;
  stored: StoredCaseFile | null;
  channel: 'whatsapp' | 'email';
  window: Extract<PersonMessageCheck, { ok: true }>['window'];
  bubbles: Extract<PersonMessageCheck, { ok: true }>['bubbles'];
}

type Decided = { ok: true; writing: Writing } | { ok: false; blocked: string; chatPartyId: string };

/** The case the words land on: the job's own, else the conversation's latest. */
async function caseOf(scope: BusinessScope, target: DeskWritingTarget): Promise<StoredCaseFile | null> {
  if (target.jobId) {
    const held = await caseFileOfJob(scope, target.jobId);
    if (held?.conversationId === target.conversationId) return held;
  }
  const [row] = await scope.tx
    .select({ id: caseFiles.id })
    .from(caseFiles)
    .where(
      and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.conversationId, target.conversationId)),
    )
    .orderBy(desc(caseFiles.isOpen), desc(caseFiles.openedAt), desc(caseFiles.createdAt))
    .limit(1);
  return row ? loadCaseFile(scope, row.id) : null;
}

/**
 * Whether these words can go and how. Null when the conversation or the job is not that of its
 * customer, or of the tenant who reported it.
 */
async function decide(
  scope: BusinessScope,
  target: DeskWritingTarget,
  words: string,
  approver: Actor,
  now: Date,
): Promise<Decided | null> {
  const [customer] = await scope.tx
    .select({ partyId: conversations.partyId, name: parties.displayName })
    .from(conversations)
    .innerJoin(
      parties,
      and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
    )
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, target.conversationId)));
  if (!customer) return null;
  if (target.jobId) {
    const [job] = await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(eq(jobs.businessId, scope.businessId), eq(jobs.id, target.jobId), jobInvolves(customer.partyId)),
      );
    if (!job) return null;
  }
  const first = greetingFirstName(customer.name);
  const Who = first ?? 'The customer';
  const who = first ?? 'the customer';
  const blocked = (why: string): Decided => ({ ok: false, blocked: why, chatPartyId: customer.partyId });
  if ((await allContactStops(scope, customer.partyId)).length)
    return blocked(`${Who} asked not to be contacted, so nothing can be sent.`);

  const reach = await reachOf(scope, customer.partyId, now);
  if (!reach.channel || !reach.address) return blocked(`There is no number or email for ${who}.`);
  const email = (await addressesOfParty(scope, customer.partyId)).find((a) => a.kind === 'email')?.value;
  const stored = await caseOf(scope, target);
  // The window is read from every message recorded from them: a stored case holds only its own.
  const file = fileFor({
    customerPartyId: customer.partyId,
    customerName: customer.name,
    jobStage: 'enquiry',
    openFile: stored?.file ?? null,
    channel: reach.channel,
    address: reach.address,
    lastWhatsappAt: reach.lastWhatsappAt,
    now,
  });
  const party = file && partyOf(file, customer.partyId);
  if (!file || !party) return blocked(`Nothing can be sent to ${who} from here.`);
  if (email && !party.channels.some((c) => c.kind === 'email'))
    party.channels.push({ kind: 'email', address: email, lastInboundAt: null });

  const check = (channel?: 'whatsapp' | 'email') =>
    checkPersonMessage({
      file,
      partyId: customer.partyId,
      words,
      sender: 'desk.human_reply',
      approver,
      ...(channel ? { channel } : {}),
      now,
    });
  const shut = (checked: PersonMessageCheck) =>
    !checked.ok && checked.failures.some((failure) => failure.includes('window is shut'));
  const cannotCarry = (checked: PersonMessageCheck) =>
    shut(checked) || (checked.ok && checked.channel === 'sms');
  let result = check();
  // The case answers where they last wrote on it, which may be a text or a window since shut.
  if (cannotCarry(result) && reach.channel === 'whatsapp' && reach.state === 'open')
    result = check('whatsapp');
  if (cannotCarry(result) && email) result = check('email');
  if (result.ok) {
    if (result.channel === 'whatsapp' || result.channel === 'email')
      return {
        ok: true,
        writing: {
          customerPartyId: customer.partyId,
          stored,
          channel: result.channel,
          window: result.window,
          bubbles: result.bubbles,
        },
      };
    return blocked(`A text cannot carry your own words. ${Who} has not written on WhatsApp.`);
  }
  if (shut(result))
    return blocked(`WhatsApp is closed until ${who} writes again. Your words cannot go by text instead.`);
  if (result.failures.some((f) => f.includes('too long'))) return blocked('That is too long to send.');
  return blocked(`Nothing can be sent to ${who} from here.`);
}

export async function readDeskWriting(
  scope: BusinessScope,
  target: DeskWritingTarget,
  by: string,
  now: Date,
): Promise<DeskWritingView | null> {
  // Any words: how they would go does not turn on what they say.
  const decided = await decide(scope, target, 'Hello', partyActor(by), now);
  if (!decided) return null;
  return decided.ok
    ? { channel: decided.writing.channel, blocked: null }
    : { channel: null, blocked: decided.blocked };
}

function fromGate(result: Exclude<SendResult, { outcome: 'sent' }>): DeskSendResult {
  if (result.outcome === 'unknown' || result.outcome === 'pending')
    return {
      outcome: 'failed',
      explanation: 'We could not confirm that went. Check the chat before sending it again.',
    };
  if (result.outcome === 'failed')
    return { outcome: 'failed', explanation: 'That did not go through. It was not sent.' };
  const why: Partial<Record<typeof result.reason, string>> = {
    window_shut: 'WhatsApp is closed until they write again. Nothing was sent.',
    opted_out: 'They asked not to be contacted. Nothing was sent.',
    no_address: 'There is no number or email for them. Nothing was sent.',
    personal_contact: 'Your words carry someone else’s phone number or email address, so nothing was sent.',
  };
  return { outcome: 'blocked', explanation: why[result.reason] ?? 'That cannot be sent from here.' };
}

/**
 * Keeps what went on the job's desk record. A repeated send lands again: the first may have been lost
 * before this, and the case refuses a second.
 */
async function landOnCase(
  db: Database,
  context: BusinessContext,
  caseFileId: string,
  now: Date,
  sent: Omit<PersonMessageSent, 'file'>,
): Promise<void> {
  const land = (scope: BusinessScope) =>
    loadCaseFile(scope, caseFileId).then(async (held) => {
      if (!held) return;
      const landed = landPersonMessage({ ...sent, file: held.file }, { now: () => now });
      if (landed.ok) await saveCaseFile(scope, held, { by: sent.approver, now });
    });
  await withBusiness(db, context, land).catch(async (error: unknown) => {
    if (!(error instanceof CaseFileConflictError)) throw error;
    await withBusiness(db, context, land);
  });
}

/**
 * A send that names no job (a conversation-level one with two live jobs, or none) is about no case in
 * particular: its words stay on the send record and are not copied onto a case, where the lead would
 * read them, and a promise in them be saved, as that job's.
 */
async function namesAJob(db: Database, context: BusinessContext, turnId: string): Promise<boolean> {
  return withBusiness(db, context, async (scope) => {
    const [turn] = await scope.tx
      .select({ jobId: schema.turns.jobId })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    return !!turn?.jobId;
  });
}

export interface DeskSendInput extends DeskWritingTarget {
  /** The person at the desk who typed the words. */
  operatorPartyId: string;
  words: string;
  /** The same for a press and its retries, so the words go once. */
  requestId: string;
}

/** Send Ben's words, or say why they cannot go. `absent`: no such conversation for this job. */
export async function sendDeskMessage(
  db: Database,
  context: BusinessContext,
  input: DeskSendInput,
  deps: { providers: Providers; now?: () => Date },
): Promise<DeskSendResult | { outcome: 'absent' }> {
  const now = (deps.now ?? (() => new Date()))();
  const approver = partyActor(input.operatorPartyId);
  const decided = await withBusiness(db, context, (scope) =>
    decide(scope, input, input.words, approver, now),
  );
  if (!decided) return { outcome: 'absent' };
  if (!decided.ok) return { outcome: 'blocked', explanation: decided.blocked };
  const { writing } = decided;
  const body = writing.bubbles.map((bubble) => bubble.text).join('\n');
  const idempotencyKey = `desk.human_reply:desk:${input.conversationId}:${input.requestId}`;
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'desk.human_reply',
      approver,
      toPartyId: writing.customerPartyId,
      channel: writing.channel,
      body,
      idempotencyKey,
      takesChat: true,
      ...(input.jobId ? { jobId: input.jobId } : {}),
    },
    { providers: deps.providers, now: () => now },
  );
  if (sent.outcome !== 'sent') return fromGate(sent);
  if (writing.stored && (await namesAJob(db, context, sent.turnId)))
    await landOnCase(db, context, writing.stored.file.id, now, {
      partyId: writing.customerPartyId,
      approver,
      channel: sent.channel === 'email' ? 'email' : writing.channel,
      window: writing.window,
      bubbles: writing.bubbles,
      turnId: sent.turnId,
      sendId: idempotencyKey,
    });
  return { outcome: 'sent', turnId: sent.turnId, channel: writing.channel };
}

export type PickDayTarget = Required<DeskWritingTarget>;

interface PickDayMessage {
  customerPartyId: string;
  template: TemplateRef;
  /** The message as the customer reads it, without its button. */
  words: string;
  button: string;
}

/**
 * The approved message that carries the pick-a-day link, where Ben's own words cannot go and
 * WhatsApp can still take a template. Only in the paying customer's own chat: a tenant's repair opens
 * the tenant's, who is never sent the link. Whether the job is waiting for a day is the caller's to
 * know.
 */
async function pickDayMessage(
  scope: BusinessScope,
  target: PickDayTarget,
  token: string,
  approver: Actor,
  now: Date,
): Promise<PickDayMessage | null> {
  const typed = await decide(scope, target, 'Hello', approver, now);
  if (!typed || typed.ok) return null;
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId, name: parties.displayName, title: objectives.title })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, target.jobId)));
  if (!job || job.customerPartyId !== typed.chatPartyId) return null;
  if ((await allContactStops(scope, job.customerPartyId)).length) return null;
  const phone = (await addressesOfParty(scope, job.customerPartyId)).find((a) => a.kind === 'phone_e164');
  if (!phone || isUkNonMobile(phone.value) || (await notOnWhatsApp(scope, phone.identifierId))) return null;
  const template = {
    id: PICK_DAY_TEMPLATE,
    variables: { '1': greetingFirstName(job.name) ?? '', '2': jobTopic(job.title) ?? '', '3': token },
  };
  const approved = await resolveApprovedTemplate(scope, template, job.customerPartyId);
  if (!approved?.body) return null;
  return {
    customerPartyId: job.customerPartyId,
    template,
    words: approved.body,
    button: PROPOSED_TEMPLATES[PICK_DAY_TEMPLATE]!.buttons![0]!.text,
  };
}

export async function readPickDayMessage(
  scope: BusinessScope,
  target: PickDayTarget,
  by: string,
  now: Date,
): Promise<{ words: string; button: string } | null> {
  // The words do not hold the link, so none is made to read them.
  const message = await pickDayMessage(scope, target, 'unsent', partyActor(by), now);
  return message && { words: message.words, button: message.button };
}

export interface PickDaySendInput extends PickDayTarget {
  operatorPartyId: string;
  /** The same for a press and its retries, so the message goes once. */
  requestId: string;
  /** The token of the customer's quote link, made only for a message that can go; null without a quote. */
  linkToken: (scope: BusinessScope) => Promise<string | null>;
}

const NO_PICK_DAY_MESSAGE = 'The pick-a-day message cannot be sent now. Check the chat to see what can go.';

/** Send the approved pick-a-day message, once for a press, through the gate in Ben's name. */
export async function sendPickDayMessage(
  db: Database,
  context: BusinessContext,
  input: PickDaySendInput,
  deps: { providers: Providers; now?: () => Date },
): Promise<DeskSendResult> {
  const now = (deps.now ?? (() => new Date()))();
  const approver = partyActor(input.operatorPartyId);
  const prepared = await withBusiness(db, context, async (scope) => {
    if (!(await pickDayMessage(scope, input, 'unsent', approver, now))) return null;
    const token = await input.linkToken(scope);
    const message = token ? await pickDayMessage(scope, input, token, approver, now) : null;
    return message && { message, stored: await caseOf(scope, input) };
  });
  if (!prepared) return { outcome: 'blocked', explanation: NO_PICK_DAY_MESSAGE };
  const { message, stored } = prepared;
  const idempotencyKey = `desk.human_reply:pick-day:${input.conversationId}:${input.requestId}`;
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'desk.human_reply',
      approver,
      toPartyId: message.customerPartyId,
      channel: 'whatsapp',
      body: message.words,
      template: message.template,
      idempotencyKey,
      jobId: input.jobId,
    },
    { providers: deps.providers, now: () => now },
  );
  if (sent.outcome !== 'sent') return fromGate(sent);
  if (stored)
    await landOnCase(db, context, stored.file.id, now, {
      partyId: message.customerPartyId,
      approver,
      channel: 'whatsapp',
      window: { state: 'shut', reason: 'sent as an approved template', opensUntil: null },
      bubbles: [{ text: message.words, gapMs: 0 }],
      turnId: sent.turnId,
      sendId: idempotencyKey,
    });
  return { outcome: 'sent', turnId: sent.turnId, channel: 'whatsapp' };
}
