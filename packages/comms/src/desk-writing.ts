/**
 * Ben's own typed words to a customer, from a card or an opened job. They carry his authority and no
 * content checks (rulings 43, 145, 185); the channel rules still apply. They leave only through the
 * gate, as `desk.human_reply`.
 *
 * Typed words go by WhatsApp inside its 24 hours, or by email. A text carries only approved copy, so
 * a customer a text would be the only way to reach is not written to (ruling 34), unless an email
 * address stands in.
 */
import {
  greetingFirstName,
  partyActor,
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
  type StoredCaseFile,
} from '@handy-os/desk';
import { addressesOfParty } from '@handy-os/identity';
import { and, desc, eq } from 'drizzle-orm';
import { sendMessage, type SendResult } from './gate';
import { fileFor, reachOf } from './handyman-thread';
import type { Providers } from './providers/types';

const { caseFiles, conversations, jobs, parties } = schema;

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

type Decided = { ok: true; writing: Writing } | { ok: false; blocked: string };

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
  const blocked = (why: string): Decided => ({ ok: false, blocked: why });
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
      ...(input.jobId ? { jobId: input.jobId } : {}),
    },
    { providers: deps.providers, now: () => now },
  );
  if (sent.outcome !== 'sent') return fromGate(sent);
  // A repeated send lands again: the first may have been lost before this, and the case refuses a second.
  if (writing.stored) {
    const land = (scope: BusinessScope) =>
      loadCaseFile(scope, writing.stored!.file.id).then(async (held) => {
        if (!held) return;
        const channel = sent.channel === 'email' ? 'email' : writing.channel;
        const landed = landPersonMessage(
          {
            file: held.file,
            partyId: writing.customerPartyId,
            approver,
            channel,
            window: writing.window,
            bubbles: writing.bubbles,
            turnId: sent.turnId,
            sendId: idempotencyKey,
          },
          { now: () => now },
        );
        if (landed.ok) await saveCaseFile(scope, held, { by: approver, now });
      });
    await withBusiness(db, context, land).catch(async (error: unknown) => {
      if (!(error instanceof CaseFileConflictError)) throw error;
      await withBusiness(db, context, land);
    });
  }
  return { outcome: 'sent', turnId: sent.turnId, channel: writing.channel };
}
