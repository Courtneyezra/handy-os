/**
 * The follow-ups to a quote link a customer has not booked, as the founder asked for them
 * (30 Nov 2026): two in free text inside WhatsApp's 24 hours, then a day-3 reminder on the
 * approved marketing template, none once the customer writes, books or says stop, or while a person
 * or the handyman holds the thread. The captain asked for follow-ups on every channel that are not
 * repetitive or annoying (6 Dec 2026): a link that went by text is followed up by text, and no
 * customer has two follow-ups on one day. The link is delivered by the real quoting delivery and each
 * follow-up goes through the real queue consumer and gate, on a driven clock. Every expected time
 * and line is typed here, worked out from the day and time given; UK time is UTC on these dates.
 *
 * The embedded test Postgres with its two seeded businesses and the fake providers: no key is read
 * and nothing is spent. Everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  conversationOf,
  customerInputSequence,
  deliveryReported,
  keepInboundForRetry,
  sendDeskMessage,
  receiveEmail,
  receiveForm,
  receiveMessage,
  sendMessage,
  setConversationControl,
  attributeTurnToJob,
  recordClassifiedOptOut,
} from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  APPROVED_TEMPLATE_SETTING,
  agentActor,
  APPROVED_TEMPLATES,
  partyActor,
  QUOTE_PAGE_BASELINE,
  QUOTE_REMINDER_TEMPLATE,
  systemActor,
  type QuotePageInteractionDetail,
  type QuotePageInteractionName,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  refuseInserts,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  holdItem,
  loadCaseFile,
  missingFor,
  queueStaffReturnNow,
  recordCustomerPicture,
  releaseThread,
  takeThread,
  threadHold,
  transitionJobStage,
} from '@handy-os/desk';
import { COMMUNICATION_SYSTEM, FakeModelClient, type ModelClient } from '@handy-os/agents';
import { routerReading } from '@handy-os/agents/testing';
import { openConversation } from '@handy-os/desk/testing';
import { PresentationDirectives } from '@handy-os/contracts';
import {
  addIdentifier,
  addressesOfParty,
  recordOptOut,
  MARKETING_CONSENT_SETTING,
  reminderOfferedOnForm,
  replaceIdentifier,
} from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { assignByOperator } from '@handy-os/orchestration';
import {
  approveForPicks,
  deliverQuoteNow,
  draftAgentQuote,
  followUpOffersCall,
  loadQuoteForJob,
  loadQuoteVersion,
  quoteQuietness,
  recordQuotePageInteraction,
  requeueQuoteFollowUps,
  requeueRefusedQuoteLink,
  reviewQuoteScope,
  retryApprovedQuoteLink,
  setQuotingSetting,
  unbookedQuotesSent,
} from '@handy-os/quoting';
import { holdAsBefore, priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { deskFor, PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { leadScopedTurn, startApprovedReplyNudges } from './lead-agent';
import { createWorker } from './queue';

const ORIGIN = 'https://quotes.example.invalid';
const TEMPLATE_SID = `HX${'3'.repeat(32)}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let offerProviders: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  offerProviders = createFakeProviders('offer');
  // Most tests here time the second follow-up, so the business has it on; the switch's own tests turn it off.
  await switchSecondFollowUp(true);
});
afterAll(() => t.close());

let clock = 0;
const now = () => new Date(clock);
let serial = 600;
const mobile = () => `+447700900${serial++}`;

/** The template a message went on, where it went on one: only WhatsApp has them. */
const templateOf = (message: FakeProviders['messaging']['sent'][number]) =>
  message.channel === 'whatsapp' ? message.template : undefined;

/** Each customer is quoted on their own day, far enough on that no earlier one is still due. */
let nextDay = Date.parse('2027-11-01T00:00:00Z');
/** UK clocks go forward: from here the typed times would no longer be UK times. */
let summerTime = Date.parse('2028-03-26T00:00:00Z');
/** Each winter's first day (the day after the clocks go back) and the last day before they go forward. */
const WINTERS = [
  ['2028-10-30', '2029-03-25'],
  ['2029-10-29', '2030-03-31'],
] as const;
let winter = 0;
function freshDay(): string {
  if (nextDay + 7 * DAY > summerTime) {
    const next = WINTERS[winter++];
    if (!next) throw new Error('out of winter days for another customer');
    nextDay = Date.parse(`${next[0]}T00:00:00Z`);
    summerTime = Date.parse(`${next[1]}T00:00:00Z`);
  }
  const day = new Date(nextDay).toISOString().slice(0, 10);
  nextDay += 4 * DAY;
  return day;
}
const at = (day: string, time: string, daysOn = 0) =>
  new Date(Date.parse(`${day}T${time}:00Z`) + daysOn * DAY);

/** The model that writes follow-ups, where a test gives one; none sends the approved words. */
let writer: ModelClient | undefined;
afterEach(() => {
  writer = undefined;
});

async function queuePass() {
  await createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
      webBaseUrl: ORIGIN,
      ...(writer ? { quoteFollowUps: writer } : {}),
    }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
  }).runDue();
}

/** The clock walks to each queued job's own time, as a running worker's would, and stops at `until`. */
async function runUntil(until: Date) {
  for (;;) {
    const [due] = await t.admin<{ run_at: Date | string | null }>(
      "select min(run_at) as run_at from queue.jobs where business_id=$1 and status='pending' and run_at>$2 and run_at<=$3",
      [business.businessId, now(), until],
    );
    if (!due?.run_at) break;
    clock = new Date(due.run_at).getTime();
    await queuePass();
  }
  clock = Math.max(clock, until.getTime());
  await queuePass();
  const failed = await t.admin(
    "select last_error from queue.jobs where business_id=$1 and type='quote.follow_up' and last_error is not null",
    [business.businessId],
  );
  expect(failed).toEqual([]);
}

async function writesIn(phone: string, body: string, profileName: string | null = 'Alex Example') {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      profileName,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

/**
 * They write, and the webhook keeps it as it does when storing the turn fails, until `lift`. The
 * kept row's words go once it is taken in, so its status is read by the provider's id.
 */
async function writesUnrecorded(phone: string, body: string) {
  const message = {
    channel: 'whatsapp' as const,
    from: `whatsapp:${phone}`,
    to: `whatsapp:${business.businessPhone}`,
    body,
    profileName: 'Alex Example',
    providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
  };
  const lift = await refuseInserts(t, 'turns', `new.body = '${body}'`);
  const failure = await receiveMessage(t.db, business, message, { now }).then(
    () => null,
    (error: unknown) => error,
  );
  if (!failure) throw new Error('intake recorded the message');
  await keepInboundForRetry(t.db, business, message, failure, { now });
  const kept = async () =>
    (
      await t.admin<{ status: string }>(
        'select status from inbound_receipts where business_id=$1 and provider_message_id=$2',
        [business.businessId, message.providerMessageId],
      )
    ).map((row) => row.status);
  return { lift, kept };
}

async function newJob(customerPartyId: string) {
  return withBusiness(t.db, business, async (scope) => {
    const by = systemActor('test');
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Dripping tap',
      requestedByPartyId: customerPartyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    return jobId;
  });
}

/**
 * A job of this customer's, priced through the engine and approved as Handy's price. The customer was
 * offered the refusal of reminders when they first wrote, as the desk's first reply does, unless
 * `offered` is false: a chat begun before the offer existed (HAO-1956). `accepted` leaves the offer
 * taken by the provider with no delivery reported.
 */
async function approvedQuote(
  customerPartyId: string,
  minutes = 60,
  offered: boolean | 'email' | 'accepted' = true,
) {
  if (offered)
    await offerRefusalTo(customerPartyId, offered === 'email' ? 'email' : undefined, offered !== 'accepted');
  const jobId = await newJob(customerPartyId);
  return withBusiness(t.db, business, async (scope) => {
    await priceTestJob(scope, jobId, minutes);
    const quote = (await loadQuoteForJob(scope, jobId))!;
    const versionId = quote.current!.id;
    if (!(await approveForPicks(scope, versionId, now()))) throw new Error('the quote was not approved');
    return { jobId, versionId, quoteId: quote.quoteId };
  });
}

/** The business's switch for the second follow-up (HAO-1956): off until it is set. */
const switchSecondFollowUp = (on: boolean) =>
  withBusiness(t.db, business, (scope) =>
    setQuotingSetting(scope, 'quoting.second_follow_up.enabled', on, partyActor(business.parties.operator)),
  );

/**
 * The router's greeting to this customer, which the gate gives the offer of the refusal of reminders
 * (HAO-2015): the record that they were shown it is the sent message itself.
 */
async function offerRefusalTo(partyId: string, on?: 'email', delivered = true) {
  // On the channel they wrote on, a minute before the quote, through providers of their own (their
  // own delivery ids, which the table keeps unique) so the
  // follow-ups' own sends stay the only ones the tests count.
  const [wrote] = await t.admin<{ channel: 'whatsapp' | 'sms' | 'email' }>(
    `select turn.channel from turns turn join conversations c on c.business_id=turn.business_id and c.id=turn.conversation_id
      where c.party_id=$1 and turn.direction='inbound' order by turn.occurred_at desc limit 1`,
    [partyId],
  );
  if (on === 'email')
    await withBusiness(t.db, business, (scope) =>
      addIdentifier(scope, {
        partyId,
        address: { kind: 'email', value: `alex.${randomUUID().slice(0, 8)}@example.invalid` },
        source: 'staff',
        by: systemActor('test'),
      }),
    );
  const earlier = () => new Date(now().getTime() - MINUTE);
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'system.case_router',
      approver: systemActor('case_router'),
      toPartyId: partyId,
      channel: on ?? wrote!.channel,
      body: 'Hi, what work do you need?',
      reminderOffer: true,
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, partyId)),
      idempotencyKey: `test:offer:${randomUUID()}`,
    },
    { providers: offerProviders, now: earlier },
  );
  if (sent.outcome !== 'sent') throw new Error(`the offer: ${JSON.stringify(sent)}`);
  // A second quote to the same customer: the offer made with the first is not made again (HAO-2015).
  if (sent.duplicate || !sent.offer || !delivered) return sent;
  // Only a delivered message counts as the offer shown: on WhatsApp, its greeting and the offer's bubble.
  for (const part of [...offerProviders.messaging.sent, ...offerProviders.email.sent].filter(
    (m) => m.turnId === sent.turnId,
  )) {
    const reported = await deliveryReported(
      t.db,
      business,
      { deliveryId: part.id, status: 'delivered' },
      { providers: offerProviders, now: earlier },
    );
    if (reported.outcome !== 'delivered' && reported.outcome !== 'accepted')
      throw new Error(`the offer's delivery: ${reported.outcome}`);
  }
  const [status] = await t.admin<{ status: string }>('select status from turns where id = $1', [sent.turnId]);
  if (status?.status !== 'delivered') throw new Error(`the offer's turn is ${status?.status}`);
  return sent;
}

/** The desk's reply to a web enquiry, through the gate as any message goes, on the number the form gave. */
async function weAnswerTheEnquiry(
  partyId: string,
  enquiryTurnId: string,
  reads: 'delivered' | 'accepted' | 'failed' | 'other' | 'byEmail' = 'delivered',
) {
  await configureReminder(true);
  if (reads === 'byEmail')
    await withBusiness(t.db, business, (scope) =>
      addIdentifier(scope, {
        partyId,
        address: { kind: 'email', value: `alex.${randomUUID().slice(0, 8)}@example.invalid` },
        source: 'staff',
        by: systemActor('test'),
      }),
    );
  const sent = await sendMessage(
    t.db,
    business,
    {
      // The desk's own sender, whose words may go by email when WhatsApp does not carry them.
      sender: reads === 'byEmail' ? 'system.case_router' : 'desk.human_reply',
      approver: reads === 'byEmail' ? systemActor('case_router') : partyActor(business.parties.operator),
      toPartyId: partyId,
      channel: 'whatsapp',
      // A customer the form made has never written on WhatsApp, so the desk's first reply is the web enquiry's approved template.
      body: 'Hi Alex, thanks for getting in touch.',
      template: { id: 'web_enquiry_ack_no_call_v1', variables: { '1': 'Alex', '2': 'a dripping tap' } },
      // A reply that does not name the enquiry acknowledges nothing, however it is received.
      ...(reads === 'other' ? {} : { answersEnquiry: enquiryTurnId }),
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, partyId)),
      idempotencyKey: `test:enquiry-reply:${randomUUID()}`,
    },
    { providers: offerProviders, now },
  );
  if (sent.outcome !== 'sent') throw new Error(`the reply to the enquiry: ${JSON.stringify(sent)}`);
  // Only a reply that reads delivered was seen; a reservation or a failed send shows nothing.
  if (reads === 'accepted') return;
  if (reads === 'byEmail') {
    // The number is not on WhatsApp: the same acknowledgement goes by email and it is the email that is delivered.
    const moved = await deliveryReported(
      t.db,
      business,
      { deliveryId: sent.deliveryId!, status: 'failed', code: 63024 },
      { providers: offerProviders, now },
    );
    if (moved.outcome !== 'fell_back') throw new Error(`the fallback: ${JSON.stringify(moved)}`);
    await deliveryReported(
      t.db,
      business,
      { deliveryId: moved.deliveryId, status: 'delivered' },
      { providers: offerProviders, now },
    );
    return;
  }
  const report = reads === 'other' ? 'delivered' : reads;
  await deliveryReported(
    t.db,
    business,
    { deliveryId: sent.deliveryId!, status: report, ...(report === 'failed' ? { code: 30008 } : {}) },
    { providers: offerProviders, now },
  );
}

const tapDraft = (jobId: string, minutes: number, attempt: string) => ({
  jobId,
  pricedForPartyId: business.parties.contractor,
  lines: [
    {
      lineKey: 'line-1',
      description: 'Fix the dripping tap',
      category: 'plumbing_minor' as const,
      minutes,
      materials: [],
      confidence: 0.9,
      assumptions: [],
    },
  ],
  openQuestions: [],
  explanation: 'We will fix your dripping tap.',
  flexDays: {},
  attemptKey: `test:${jobId}:${attempt}`,
});

const operator = () => ({
  businessId: business.businessId,
  partyId: business.parties.operator,
  roles: ['operator' as const],
});

/** Handy's price on a job a handyman holds, with the thread handed back to the desk. */
async function heldJobQuote(customerPartyId: string) {
  const jobId = await newJob(customerPartyId);
  await withBusiness(t.db, business, (scope) =>
    assignByOperator(scope, { jobId, contractorPartyId: business.parties.contractor, by: operator() }, now()),
  );
  const drafted = await draftAgentQuote(t.db, business, tapDraft(jobId, 60, 'first'), now());
  const { versionId } = drafted;
  await withBusiness(t.db, business, async (scope) =>
    setConversationControl(scope, {
      conversationId: (await conversationOf(scope, customerPartyId))!.conversationId,
      control: 'desk',
      by: partyActor(business.parties.contractor),
      at: now(),
    }),
  );
  const { quoteId } = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId)))!;
  return { jobId, versionId, quoteId };
}

async function deliver(
  quote: { jobId: string; quoteId: string; versionId: string },
  compose?: Parameters<typeof deliverQuoteNow>[2]['compose'],
) {
  const delivered = await deliverQuoteNow(t.db, business, {
    ...quote,
    compose,
    providers,
    publicSiteOrigin: ORIGIN,
    now: now(),
  });
  if (delivered.outcome !== 'sent') throw new Error(`the quote link was ${delivered.outcome}`);
  // A link token is base64url: the text's words end the link with a full stop.
  const link = /https:\/\/quotes\.example\.invalid\/q\/[\w-]+/.exec(delivered.sent!.body)?.[0];
  if (!link) throw new Error('the message carried no link');
  return { anchorTurnId: delivered.sent!.turnId, link };
}

/** A customer who asked at five to, and had their quote link on the hour or the time given. */
async function quotedCustomer(
  options: {
    time?: string;
    name?: string | null;
    approve?: typeof approvedQuote;
    /** Messages they send after the first, before the quote. */
    also?: string[];
    /** The web form they used, before or after they first write: its reminder box, and whether they were on record already. */
    form?: {
      noReminders: boolean;
      knownFirst?: boolean;
      reply?: boolean | 'accepted' | 'failed' | 'other' | 'byEmail';
      lateTick?: boolean;
    };
    compose?: Parameters<typeof deliver>[1];
  } = {},
) {
  const day = freshDay();
  const quotedAt = at(day, options.time ?? '10:00');
  clock = quotedAt.getTime() - 5 * MINUTE;
  const phone = mobile();
  const formTurns = new Set<string>();
  const sendForm = async (submissionId: string = randomUUID(), noReminders = options.form!.noReminders) => {
    const form = await receiveForm(
      t.db,
      business,
      {
        submissionId,
        name: options.name ?? 'Alex Example',
        phone,
        message: 'Can you fix a dripping tap?',
        noReminders,
      },
      { now },
    );
    if (form.outcome !== 'recorded' && form.outcome !== 'duplicate')
      throw new Error(`the form was ${form.outcome}`);
    if (form.outcome === 'recorded') formTurns.add(form.turnId);
    return form;
  };
  if (options.form && !options.form.knownFirst) {
    clock = quotedAt.getTime() - 8 * MINUTE;
    const submissionId = randomUUID();
    const form = await sendForm(submissionId);
    if (form.outcome !== 'recorded') throw new Error('the form was not recorded');
    // A lost answer: the customer ticks the box and sends the same submission again.
    if (options.form.lateTick) await sendForm(submissionId, true);
    // The desk answers the enquiry, and then they write back from the number.
    if (options.form.reply !== false) {
      clock += MINUTE;
      await weAnswerTheEnquiry(
        form.partyId,
        form.turnId,
        options.form.reply === true || options.form.reply === undefined ? 'delivered' : options.form.reply,
      );
    }
    clock = quotedAt.getTime() - 6 * MINUTE;
  }
  const arrived = await writesIn(phone, 'Can you fix a dripping tap?', options.name);
  if (options.form?.knownFirst) {
    const submissionId = randomUUID();
    await sendForm(submissionId);
    if (options.form.lateTick) await sendForm(submissionId, true);
  }
  for (const more of options.also ?? []) await writesIn(phone, more, options.name);
  clock = quotedAt.getTime();
  const quote = await (options.approve ?? approvedQuote)(arrived.partyId);
  const sent = await deliver(quote, options.compose);
  // A running worker takes the delivery's other work (the Feed post and its clocks) at once.
  await queuePass();
  // The desk routes the enquiry to the job it quoted.
  await withBusiness(t.db, business, async (scope) => {
    for (const turnId of formTurns)
      await attributeTurnToJob(scope, { turnId, jobId: quote.jobId, by: systemActor('test') });
  });
  const before = providers.messaging.sent.filter((m) => m.to === phone).length;
  return {
    day,
    phone,
    partyId: arrived.partyId,
    /** Another enquiry from the same number, sent after the quote went. */
    sendLaterForm: (noReminders: boolean) => sendForm(undefined, noReminders),
    ...quote,
    ...sent,
    /** The follow-ups they were sent: what carries the link again, in words or on the reminder. */
    heard: () =>
      providers.messaging.sent
        .filter((m) => m.to === phone)
        .slice(before)
        .filter((m) => templateOf(m)?.id === TEMPLATE_SID || m.body.includes('See your quote')),
  };
}
type Customer = Awaited<ReturnType<typeof quotedCustomer>>;

/** A message from us that is not a follow-up, through the gate as any desk message goes. */
async function weSay(customer: Customer, body: string) {
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'system.greeting_followup',
      approver: systemActor('greeting_followup'),
      toPartyId: customer.partyId,
      channel: 'whatsapp',
      body,
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, customer.partyId),
      ),
      idempotencyKey: `test:said:${randomUUID()}`,
    },
    { providers, now },
  );
  if (sent.outcome !== 'sent') throw new Error(`our message: ${JSON.stringify(sent)}`);
  return sent;
}

/** The follow-ups on the event record, with when each message went. */
async function followedUp(customer: { jobId: string }) {
  const rows = await t.admin<{
    payload: { step: string; line: string; channel: string; quoteVersionId: string };
    actor: string;
    occurred_at: Date | string;
  }>(
    `select e.payload, e.actor, turn.occurred_at from events e
       join turns turn on turn.business_id=e.business_id and turn.id=e.subject_id
      where e.business_id=$1 and e.job_id=$2 and e.type='quote.followed_up' order by e.seq`,
    [business.businessId, customer.jobId],
  );
  return rows.map((row) => ({
    step: row.payload.step,
    line: row.payload.line,
    channel: row.payload.channel,
    version: row.payload.quoteVersionId,
    by: row.actor,
    at: new Date(row.occurred_at),
  }));
}

async function onThePage(
  customer: Customer,
  name: QuotePageInteractionName,
  detail: QuotePageInteractionDetail = {},
) {
  await withBusiness(t.db, business, (scope) =>
    recordQuotePageInteraction(
      scope,
      {
        versionId: customer.versionId,
        name,
        detail,
        variation: QUOTE_PAGE_BASELINE,
        by: partyActor(customer.partyId),
      },
      now(),
    ),
  );
}

const closeJob = (jobId: string) =>
  withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'cancelled', closedAt: now() })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: 'scoping', to: 'cancelled' },
      idempotencyKey: `test:closed:${jobId}`,
      jobId,
      occurredAt: now(),
    });
  });

/** Ben configures the reminder once Meta has approved it. */
const configureReminder = (approved: boolean) =>
  withBusiness(t.db, business, (scope) =>
    writeSetting(scope, {
      key: APPROVED_TEMPLATE_SETTING,
      value: {
        ...APPROVED_TEMPLATES,
        ...(approved ? { quote_reminder_day3_v1: { approved: true, id: TEMPLATE_SID } } : {}),
      },
      by: partyActor(business.parties.operator),
      at: now(),
    }),
  );

const words = {
  unopened: (greeting: string, link: string) =>
    `${greeting}, just checking your quote came through OK. It's all on the link, and you can book it there.\n\n👉 See your quote: ${link}`,
  opened: (greeting: string, link: string) =>
    `${greeting}, any questions about your quote? Just reply here and we'll help.\n\n👉 See your quote: ${link}`,
  book: (greeting: string, link: string) =>
    `${greeting}, if anything got in the way of booking, just reply here and we'll help.\n\n👉 See your quote: ${link}`,
  call: (greeting: string, link: string) =>
    `${greeting}, if it would help to talk your quote through, just reply here and we'll give you a ring.\n\n👉 See your quote: ${link}`,
  second: (greeting: string, link: string) =>
    `${greeting}, your quote's still there whenever you're ready. Just reply if you need us.\n\n👉 See your quote: ${link}`,
};

// HAO-1956 engineering call: the second follow-up reads as marketing and shares the first's sender, so it
// has a switch of its own, and the first check-in goes whatever it says.
describe('the second follow-up’s own switch (HAO-1956)', () => {
  it('sends the first check-in and no second follow-up while the business has it off', async () => {
    const customer = await quotedCustomer();
    await switchSecondFollowUp(false);
    try {
      await runUntil(at(customer.day, '12:00', 6));
    } finally {
      await switchSecondFollowUp(true);
    }
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '12:00')],
    ]);
    expect(customer.heard().map((m) => m.body)).toEqual([words.unopened('Hi Alex', customer.link)]);
  });

  it('stops a queued second follow-up that is switched off after the first has gone', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '12:00'));
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
    await switchSecondFollowUp(false);
    try {
      await runUntil(at(customer.day, '12:00', 6));
    } finally {
      await switchSecondFollowUp(true);
    }
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
  });

  it('stops a second follow-up switched off while the desk is still writing its words', async () => {
    const customer = await quotedCustomer();
    const asked = new FakeModelClient({
      specialist: async ({ n }) => {
        // The first follow-up is written first; the switch goes off once the second has been found due.
        if (n === 2) await switchSecondFollowUp(false);
        return { text: 'Hi Alex, your quote is still there. Just reply if you need us.' };
      },
    });
    writer = asked;
    try {
      await runUntil(at(customer.day, '12:00', 6));
    } finally {
      await switchSecondFollowUp(true);
    }
    expect(asked.calls).toHaveLength(2);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
    expect(customer.heard()).toHaveLength(1);
  });
});

// HAO-1956 (the captain's route "offer the opt-out when we take the number"): the day-3 reminder and the
// second follow-up read as marketing, so they go only where the refusal was offered and not taken up.
describe('the refusal of reminders (HAO-1956)', () => {
  it('sends the day-3 reminder and the second follow-up to a customer who was offered the refusal and did not take it', async () => {
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first', 'second', 'day_three']);
    // HAO-2015: the second and the reminder go as reminders about this quote, which the gate sends only
    // to a channel and address the offer reached before it, a fallback included; the first check-in is not one.
    const marked = await t.admin<{ step: string; reminder: string | null }>(
      `select f.payload->>'step' as step, r.payload->'quoteReminder'->>'quoteVersionId' as reminder from events f
         join events r on r.business_id=f.business_id and r.subject_id=f.subject_id and r.type='turn.recorded'
        where f.business_id=$1 and f.job_id=$2 and f.type='quote.followed_up' order by f.seq`,
      [business.businessId, customer.jobId],
    );
    expect(marked).toEqual([
      { step: 'first', reminder: null },
      { step: 'second', reminder: customer.versionId },
      { step: 'day_three', reminder: customer.versionId },
    ]);
  });

  // HAO-1956 engineering call: the offer counts only where the reminder would go.
  it('sends no second follow-up or reminder to a customer whose offer was delivered by email when their quote went by WhatsApp', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 60, 'email') });
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
  });

  it('sends no second follow-up or reminder to a customer whose offer the provider took but never delivered', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 60, 'accepted') });
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
  });

  // HAO-2015: the refusal is offered before the reminders it lets go, so an offer that arrived only
  // after the quote went lets none go about that quote.
  it('sends no second follow-up or reminder to a customer whose offer was delivered only after their quote went', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 60, 'accepted') });
    for (const part of offerProviders.messaging.sent.filter((m) => m.to === customer.phone))
      await deliveryReported(
        t.db,
        business,
        { deliveryId: part.id, status: 'delivered' },
        { providers: offerProviders, now },
      );
    expect(
      await t.admin(
        `select status from turns where business_id=$1 and lines @> '[{"kind":"reminder_opt_out"}]'::jsonb
           and party_identifier_id in (select id from party_identifiers where business_id=$1 and party_id=$2)`,
        [business.businessId, customer.partyId],
      ),
    ).toEqual([{ status: 'delivered' }]);
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
  });

  it('sends no second follow-up or reminder when the offer went to another of their WhatsApp numbers', async () => {
    const other = mobile();
    const customer = await quotedCustomer({
      approve: async (party) => {
        const quote = await approvedQuote(party);
        await withBusiness(t.db, business, (scope) =>
          addIdentifier(scope, {
            partyId: party,
            address: { kind: 'phone_e164', value: other },
            source: 'staff',
            by: systemActor('test'),
          }),
        );
        // Writing from it proves the second number last, so the quote and its follow-ups go there.
        await writesIn(other, 'It is the kitchen tap');
        return quote;
      },
    });
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    const rows = await followedUp(customer);
    expect(rows.map((row) => row.step)).toEqual(['first']);
    expect(
      providers.messaging.sent.filter((m) => m.to === other && m.body.includes(customer.link)),
    ).not.toEqual([]);
  });

  it('sends a chat begun before the offer existed only the first follow-up, and no reminder', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 60, false) });
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
    expect(customer.heard().map((m) => m.body)).toEqual([words.unopened('Hi Alex', customer.link)]);
  });
});

describe('a refusal of reminders keeps the first follow-up (HAO-1956)', () => {
  const refuse = (customer: Customer, turnId: string) =>
    withBusiness(t.db, business, (scope) =>
      recordClassifiedOptOut(scope, {
        partyId: customer.partyId,
        turnIds: [turnId],
        kind: 'marketing_only',
        at: now(),
      }),
    );

  it('stops the second follow-up and the day-3 reminder but still sends the first check-in', async () => {
    const customer = await quotedCustomer();
    const [asked] = await t.admin<{ id: string }>(
      `select id from turns where direction = 'inbound' and party_identifier_id in
         (select id from party_identifiers where party_id = $1)`,
      [customer.partyId],
    );
    await refuse(customer, asked!.id);
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
    expect(customer.heard().map((m) => m.body)).toEqual([words.unopened('Hi Alex', customer.link)]);
  });

  it('is not the same as any other marketing withdrawal, which still ends every follow-up', async () => {
    const customer = await quotedCustomer();
    await withBusiness(t.db, business, async (scope) => {
      const [identifier] = await scope.tx
        .select({ id: schema.partyIdentifiers.id })
        .from(schema.partyIdentifiers)
        .where(eq(schema.partyIdentifiers.partyId, customer.partyId));
      await recordOptOut(scope, {
        partyId: customer.partyId,
        identifierId: identifier!.id,
        scope: 'marketing',
        by: partyActor(customer.partyId),
      });
    });
    await runUntil(at(customer.day, '12:00', 6));
    expect(await followedUp(customer)).toEqual([]);
  });

  it('stops a reminder that a refusal lands on while the desk is still writing its words', async () => {
    const customer = await quotedCustomer();
    const [asked] = await t.admin<{ id: string }>(
      `select id from turns where direction = 'inbound' and party_identifier_id in
         (select id from party_identifiers where party_id = $1)`,
      [customer.partyId],
    );
    writer = new FakeModelClient({
      specialist: ({ n }) => {
        // The first follow-up is asked first; the refusal arrives while the second's words are written.
        if (n === 2) void refuse(customer, asked!.id);
        return { text: 'Hi Alex, your quote is still there. Just reply if you need us.' };
      },
    });
    await runUntil(at(customer.day, '12:00', 6));
    expect((await followedUp(customer)).map((row) => row.step)).not.toContain('second');
  });

  it('holds the second follow-up and the day-3 reminder to the business’s marketing consent setting', async () => {
    const customer = await quotedCustomer();
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, {
        key: MARKETING_CONSENT_SETTING,
        value: true,
        by: partyActor(business.parties.operator),
        at: now(),
      }),
    );
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, {
        key: MARKETING_CONSENT_SETTING,
        value: false,
        by: partyActor(business.parties.operator),
        at: now(),
      }),
    );
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first']);
  });
});

describe('a quote that goes quiet', () => {
  it('is followed up two hours on and at 9 AM next day, and no more without the template', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '11:59'));
    expect(customer.heard()).toEqual([]);

    await runUntil(at(customer.day, '12:00', 6));
    expect(customer.heard().map((m) => m.body)).toEqual([
      words.unopened('Hi Alex', customer.link),
      words.second('Morning Alex', customer.link),
    ]);
    expect(customer.heard().map(templateOf)).toEqual([undefined, undefined]);
    const common = { channel: 'whatsapp', version: customer.versionId, by: 'system:quote_followup' };
    expect(await followedUp(customer)).toEqual([
      { ...common, step: 'first', line: 'unopened', at: at(customer.day, '12:00') },
      { ...common, step: 'second', line: 'second', at: at(customer.day, '09:00', 1) },
    ]);
  });

  it('gets the day-3 reminder at 10 AM on the approved marketing template, with its link and way to stop', async () => {
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '09:59', 2));
    expect(customer.heard()).toHaveLength(2);

    await runUntil(at(customer.day, '12:00', 6));
    expect(customer.heard()).toHaveLength(3);
    expect(customer.heard()[2]).toMatchObject({
      channel: 'whatsapp',
      template: { id: TEMPLATE_SID, variables: { '1': 'Alex', '2': customer.link } },
    });
    expect((await followedUp(customer))[2]).toEqual({
      step: 'day_three',
      line: 'day_three',
      channel: 'whatsapp',
      version: customer.versionId,
      by: 'system:lead_followup',
      at: at(customer.day, '10:00', 2),
    });
    const [turn] = await t.admin<{ body: string }>(
      `select turn.body from events e join turns turn on turn.business_id=e.business_id and turn.id=e.subject_id
        where e.business_id=$1 and e.job_id=$2 and e.type='quote.followed_up' and e.payload->>'step'='day_three'`,
      [business.businessId, customer.jobId],
    );
    expect(turn!.body).toBe(
      `Hi Alex, if you still need your job doing, your quote is on this link: ${customer.link} Any questions, just reply here. Reply STOP and we won't message you again.`,
    );
    await configureReminder(false);
  });

  it('says "there" to a customer whose name we do not have', async () => {
    const customer = await quotedCustomer({ name: null });
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    expect(customer.heard()[0]!.body).toBe(words.unopened('Hi there', customer.link));
    expect(templateOf(customer.heard()[2]!)).toEqual({
      id: TEMPLATE_SID,
      variables: { '1': 'there', '2': customer.link },
    });
    await configureReminder(false);
  });

  it('keeps to 8 AM to 8 PM: an evening quote is followed up the next morning, and only then', async () => {
    const customer = await quotedCustomer({ time: '19:00' });
    await runUntil(at(customer.day, '07:59', 1));
    expect(customer.heard()).toEqual([]);
    await runUntil(at(customer.day, '20:00', 3));
    // The second would share the first's day, and by 9 AM the day after WhatsApp's 24 hours from
    // their 6:55 PM message are over, so it is dropped, not brought forward.
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '08:00', 1)],
    ]);
    // Only the second opens with "Morning": the first says "Hi" at any hour.
    expect(customer.heard()[0]!.body).toBe(words.unopened('Hi Alex', customer.link));
  });

  // The approved plan for quotes to send themselves (December 2026): a send stopped only because a
  // customer message is unread is tried again once it is read, and nobody is asked.
  it('waits while their message is unread, and goes once it is read', async () => {
    const day = freshDay();
    clock = at(day, '09:55').getTime();
    const phone = mobile();
    const arrived = await writesIn(phone, 'Can you hang a mirror?');
    clock = at(day, '10:00').getTime();
    const quote = await approvedQuote(arrived.partyId);
    clock = at(day, '10:05').getTime();
    const asked = await writesIn(phone, 'Does that include the fixings?');
    await withBusiness(t.db, business, (scope) =>
      attributeTurnToJob(scope, { turnId: asked.turnId, jobId: quote.jobId, by: systemActor('test') }),
    );
    const send = () =>
      retryApprovedQuoteLink(t.db, business, { ...quote, providers, publicSiteOrigin: ORIGIN, now: now() });
    const links = () =>
      providers.messaging.sent.filter((m) => m.to.endsWith(phone) && m.body.includes('/q/'));

    expect(await send()).toBe('unread');
    expect(links()).toEqual([]);
    expect(
      await t.admin(`select status from queue.jobs where business_id = $1 and dedupe_key like $2`, [
        business.businessId,
        `quote.send_link:${quote.versionId}:unread:%`,
      ]),
    ).toEqual([{ status: 'pending' }]);
    expect(
      await t.admin('select reason from exceptions where business_id = $1 and job_id = $2', [
        business.businessId,
        quote.jobId,
      ]),
    ).toEqual([]);

    const { file } = openConversation(
      { personId: arrived.partyId, text: 'Does that include the fixings?' },
      { newId: () => randomUUID(), now },
    );
    file.turns[0]!.id = asked.turnId;
    file.turns[0]!.handledBy = 'service';
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: asked.conversationId,
        partyId: arrived.partyId,
        jobId: quote.jobId,
        by: systemActor('test'),
      }),
    );
    expect(await send()).toBe('sent');
    expect(links()).toHaveLength(1);
  });

  it('queues them from a link that only went on its retry', async () => {
    const day = freshDay();
    clock = at(day, '09:55').getTime();
    const phone = mobile();
    const arrived = await writesIn(phone, 'Can you hang a mirror?');
    clock = at(day, '10:00').getTime();
    const quote = await approvedQuote(arrived.partyId);
    const outcome = await retryApprovedQuoteLink(t.db, business, {
      ...quote,
      providers,
      publicSiteOrigin: ORIGIN,
      now: now(),
    });
    expect(outcome).toBe('sent');
    await runUntil(at(day, '12:00', 1));
    expect((await followedUp(quote)).map((row) => row.step)).toEqual(['first', 'second']);
  });
});

describe('a quote sent by email', () => {
  it('is followed up by email twice, with no day-3 reminder', async () => {
    const day = freshDay();
    clock = at(day, '09:55').getTime();
    const id = randomUUID();
    const address = 'sam.example@example.invalid';
    providers.email.inbox.set(id, {
      id,
      from: address,
      to: [business.businessEmail],
      subject: 'Loose shelf',
      text: 'Can you refit a shelf?',
      html: null,
      headers: { From: `"Sam Example" <${address}>` },
      messageId: `<${id}@mail.example.invalid>`,
      attachments: [],
    });
    const arrived = await receiveEmail(t.db, business, { emailId: id }, { email: providers.email, now });
    if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
    clock = at(day, '10:00').getTime();
    const quote = await approvedQuote(arrived.partyId);
    const { link } = await deliver(quote);
    await queuePass();
    await configureReminder(true);
    await runUntil(at(day, '12:00', 6));
    await configureReminder(false);

    expect((await followedUp(quote)).map((row) => [row.step, row.channel, row.at])).toEqual([
      ['first', 'email', at(day, '12:00')],
      ['second', 'email', at(day, '09:00', 1)],
    ]);
    const mail = providers.email.sent.filter((m) => m.to === address).slice(-2);
    expect(mail).toMatchObject([
      { subject: expect.stringContaining('Your quote') },
      { subject: expect.stringContaining('Your quote') },
    ]);
    expect(mail.map((m) => m.text)).toEqual([
      expect.stringContaining(words.unopened('Hi Sam', link)),
      expect.stringContaining(words.second('Morning Sam', link)),
    ]);
  });

  // Review of HAO-611 piece 11: the writer runs on every channel but text, so email carries it too.
  it('goes in the desk’s words under the link when a writer is configured, and the record says so', async () => {
    writer = new FakeModelClient({
      specialist: ({ n }) => ({
        text:
          n === 1
            ? "Hi Sam, anything unclear about the quote? Just reply here and we'll help."
            : "Hi Sam, we're here when you're ready. Just reply if you need us.",
      }),
    });
    const day = freshDay();
    clock = at(day, '09:55').getTime();
    const id = randomUUID();
    const address = 'sam.written@example.invalid';
    providers.email.inbox.set(id, {
      id,
      from: address,
      to: [business.businessEmail],
      subject: 'Loose shelf',
      text: 'Can you refit a shelf?',
      html: null,
      headers: { From: `"Sam Example" <${address}>` },
      messageId: `<${id}@mail.example.invalid>`,
      attachments: [],
    });
    const arrived = await receiveEmail(t.db, business, { emailId: id }, { email: providers.email, now });
    if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
    clock = at(day, '10:00').getTime();
    const quote = await approvedQuote(arrived.partyId);
    const { link } = await deliver(quote);
    await queuePass();
    await configureReminder(true);
    await runUntil(at(day, '12:00', 6));
    await configureReminder(false);

    const mail = providers.email.sent.filter((m) => m.to === address).slice(-2);
    expect(mail.map((m) => m.text)).toEqual([
      expect.stringContaining("Hi Sam, anything unclear about the quote? Just reply here and we'll help."),
      expect.stringContaining("Hi Sam, we're here when you're ready. Just reply if you need us."),
    ]);
    expect(mail.map((m) => m.text)).toEqual([expect.stringContaining(link), expect.stringContaining(link)]);
    expect(await variantsOf(quote)).toEqual([
      ['first', 'desk_written'],
      ['second', 'desk_written'],
    ]);
  });
});

describe('a quote sent by text', () => {
  // A review of the follow-ups found a customer who texted us reached booking, then heard nothing for days.
  it('is followed up by text twice, in the approved words without the pointing hand, with no day-3 reminder', async () => {
    // A writer is configured: by text the gate lets only the approved words go, so it is never asked.
    const asked = new FakeModelClient({
      specialist: () => ({ text: "Hi there, we'd love to help. Just reply here and we'll sort it." }),
    });
    writer = asked;
    const day = freshDay();
    clock = at(day, '09:55').getTime();
    const phone = mobile();
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: business.businessPhone,
        body: 'Can you fix a dripping tap?',
        profileName: null,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the text was ${arrived.outcome}`);
    clock = at(day, '10:00').getTime();
    const quote = await approvedQuote(arrived.partyId);
    const { link } = await deliver(quote);
    await queuePass();
    await configureReminder(true);
    await runUntil(at(day, '12:00', 6));
    await configureReminder(false);

    expect((await followedUp(quote)).map((row) => [row.step, row.channel, row.at])).toEqual([
      ['first', 'sms', at(day, '12:00')],
      ['second', 'sms', at(day, '09:00', 1)],
    ]);
    const texts = providers.messaging.sent.filter((m) => m.to === phone);
    expect(texts.map((m) => m.channel)).toEqual(['sms', 'sms', 'sms']);
    expect(texts.slice(1).map((m) => m.body)).toEqual([
      `Hi there, just checking your quote came through OK. It's all on the link, and you can book it there.\n\nSee your quote: ${link}`,
      `Hi there, your quote's still there whenever you're ready. Just reply if you need us.\n\nSee your quote: ${link}`,
    ]);
    expect(asked.calls).toEqual([]);
  });
});

describe('the standard version of the tailoring test (HAO-1096 Part 1)', () => {
  const scripted = () =>
    new FakeModelClient({
      specialist: () => ({ text: "Hi Alex, anything unclear? Just reply here and we'll help." }),
    });
  /** The customer's conversation kept as the desk keeps it, with the version they were placed in. */
  const place = async (customer: { partyId: string; jobId: string }, version: 'tailored' | 'standard') => {
    const [conversation] = await t.admin<{ id: string }>(
      'select id from conversations where business_id = $1 and party_id = $2',
      [business.businessId, customer.partyId],
    );
    const { file } = openConversation(
      { personId: customer.partyId, text: 'Can you fix a dripping tap?' },
      { newId: () => randomUUID(), now },
    );
    file.tailoring = { version, at: now().toISOString() };
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: conversation!.id,
        partyId: customer.partyId,
        jobId: customer.jobId,
        by: systemActor('test'),
      }),
    );
  };

  it('sends the founder’s fixed words and never asks the writer', async () => {
    const asked = scripted();
    writer = asked;
    const customer = await quotedCustomer();
    await place(customer, 'standard');
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    // The third message is the day-3 template, the same in both versions.
    expect(
      customer
        .heard()
        .slice(0, 2)
        .map((m) => m.body.split('\n')[0]),
    ).toEqual([
      "Hi Alex, just checking your quote came through OK. It's all on the link, and you can book it there.",
      "Morning Alex, your quote's still there whenever you're ready. Just reply if you need us.",
    ]);
    expect(asked.calls).toEqual([]);
  });

  it('goes at the same times as for a tailored customer, whose words the writer does write', async () => {
    const asked = scripted();
    writer = asked;
    const sentAfterQuote = async (version: 'tailored' | 'standard') => {
      const customer = await quotedCustomer();
      await place(customer, version);
      await configureReminder(true);
      await runUntil(at(customer.day, '12:00', 6));
      await configureReminder(false);
      const quotedAt = at(customer.day, '10:00').getTime();
      return {
        steps: (await followedUp(customer)).map((row) => [row.step, row.at.getTime() - quotedAt]),
        words: customer
          .heard()
          .slice(0, 2)
          .map((m) => m.body.split('\n')[0]),
      };
    };
    const standard = await sentAfterQuote('standard');
    expect(asked.calls).toEqual([]);
    const tailored = await sentAfterQuote('tailored');
    expect(asked.calls.length).toBeGreaterThan(0);
    expect(tailored.steps).toEqual(standard.steps);
    expect(tailored.words).toEqual([
      "Hi Alex, anything unclear? Just reply here and we'll help.",
      "Hi Alex, anything unclear? Just reply here and we'll help.",
    ]);
  });
});

// Intent: card-e63af4b7-cue-plan part 3 - a stated cue is said once in chat: the quote message carries
// it, and the first reminder says it in its own words only where the message could not.
describe('a stated cue across the quote message and the first reminder (HAO-1096 Part 3)', () => {
  const REFUND = 'Your quote shows what happens if we ever have to cancel.';
  const scripted = () =>
    new FakeModelClient({
      specialist: () => ({ text: "Hi Alex, anything unclear? Just reply here and we'll help." }),
    });
  /** Keeps the version's quote directives as the desk keeps them, with the customer's worry that we may cancel. */
  const askedAboutCancelling = async (partyId: string, jobId: string, versionId: string) => {
    const [conversation] = await t.admin<{ id: string }>(
      'select id from conversations where business_id = $1 and party_id = $2',
      [business.businessId, partyId],
    );
    const { file } = openConversation(
      { personId: partyId, text: 'Can you fix a dripping tap?' },
      { newId: () => randomUUID(), now },
    );
    file.tailoring = { version: 'tailored', at: now().toISOString() };
    file.context = {
      signals: [],
      reading: null,
      marks: [],
      presentations: [
        {
          id: 'presentation:test',
          purpose: 'quote',
          sourceTurnId: null,
          pictureVersion: 1,
          quoteVersionId: versionId,
          at: now().toISOString(),
          directives: PresentationDirectives.parse({
            version: 1,
            pictureVersion: 1,
            leadWith: 'standard',
            detail: 'standard',
            tone: 'plain',
            channel: 'current',
            showProof: [],
            concernAnswers: ['reliability'],
            payerNote: 'none',
            evidenceIds: [],
          }),
        },
      ],
    };
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: conversation!.id,
        partyId,
        jobId,
        by: systemActor('test'),
      }),
    );
  };
  const withCue = async (compose: Parameters<typeof deliver>[1]) => {
    const customer = await quotedCustomer({
      compose,
      approve: async (partyId) => {
        const quote = await approvedQuote(partyId);
        await askedAboutCancelling(partyId, quote.jobId, quote.versionId);
        return quote;
      },
    });
    return customer;
  };
  const asksForCue = (calls: { user: string }[]) =>
    calls.map((call) => JSON.parse(call.user).alsoSayInAFewWords as string | undefined);

  it('says it in the message once, and the first reminder does not say it again', async () => {
    const asked = scripted();
    writer = asked;
    const customer = await withCue(async (facts) =>
      [`Hi Alex 👋`, facts.cueLine, `👉 See your quote: ${facts.link}`, 'Handy Services'].join('\n\n'),
    );
    expect(
      providers.messaging.sent.filter((m) => m.to === customer.phone).some((m) => m.body.includes(REFUND)),
    ).toBe(true);
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect(asked.calls.length).toBeGreaterThan(0);
    expect(asksForCue(asked.calls)).toEqual(asked.calls.map(() => undefined));
  });

  it('has the first reminder say it, in its own words, when the message was the short fixed one', async () => {
    const asked = scripted();
    writer = asked;
    const customer = await withCue(async () => {
      throw new Error('no composed message');
    });
    expect(
      providers.messaging.sent.filter((m) => m.to === customer.phone).some((m) => m.body.includes(REFUND)),
    ).toBe(false);
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    const [first, second] = asksForCue(asked.calls);
    expect(first).toContain('if we ever have to cancel');
    expect(second).toBeUndefined();
  });
});

describe('which first line goes', () => {
  it('asks about questions once the quote has been opened', async () => {
    const customer = await quotedCustomer();
    clock += 20 * MINUTE;
    await onThePage(customer, 'quote_opened');
    await runUntil(at(customer.day, '12:00'));
    expect(customer.heard().map((m) => m.body)).toEqual([words.opened('Hi Alex', customer.link)]);
    expect((await followedUp(customer))[0]!.line).toBe('opened');
  });

  // Approved plan: with no `quote_opened` the quote counts as never opened.
  it('does not say they have looked when the page recorded a step but never an opening', async () => {
    const customer = await quotedCustomer();
    clock = at(customer.day, '10:05').getTime();
    await onThePage(customer, 'skeleton_ms', { ms: 900 });
    await runUntil(at(customer.day, '12:30'));
    expect(customer.heard().map((m) => m.body)).toEqual([words.unopened('Hi Alex', customer.link)]);
  });

  it('offers help to a customer who tapped Book and stopped, an hour after that tap', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '11:30'));
    await onThePage(customer, 'quote_opened');
    await onThePage(customer, 'book_tapped');
    await runUntil(at(customer.day, '12:29'));
    expect(customer.heard()).toEqual([]);
    await runUntil(at(customer.day, '13:00'));
    expect((await followedUp(customer)).map((row) => [row.line, row.at])).toEqual([
      ['book', at(customer.day, '12:30')],
    ]);
    expect(customer.heard()[0]!.body).toBe(words.book('Hi Alex', customer.link));
  });
});

describe('the first follow-up from the call threshold', () => {
  const setThreshold = (pence: number) =>
    withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: 'calls.offer_threshold_pence', value: pence, by: systemActor('test') }),
    );
  const opened = async (customer: Customer) => {
    clock += 20 * MINUTE;
    await onThePage(customer, 'quote_opened');
    await runUntil(at(customer.day, '12:00'));
  };
  const total = async (customer: Customer) =>
    withBusiness(
      t.db,
      business,
      async (scope) => (await loadQuoteVersion(scope, customer.versionId))!.totalPence,
    );

  it('offers a call once to a customer who opened a quote of that price and has not spoken to us', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 240) });
    await setThreshold(10_000);
    expect(await total(customer)).toBeGreaterThanOrEqual(10_000);
    await opened(customer);
    expect(customer.heard().map((m) => m.body)).toEqual([words.call('Hi Alex', customer.link)]);
    expect((await followedUp(customer))[0]!.line).toBe('call');
    await runUntil(at(customer.day, '12:00', 1));
    expect(customer.heard().map((m) => m.body)[1]).toBe(words.second('Morning Alex', customer.link));
  });

  it('keeps the plain offer of help just under the threshold', async () => {
    const customer = await quotedCustomer();
    await setThreshold(200_000);
    expect(await total(customer)).toBeLessThan(200_000);
    await opened(customer);
    expect(customer.heard().map((m) => m.body)).toEqual([words.opened('Hi Alex', customer.link)]);
  });

  it('offers no call to a customer who has already spoken to us', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 240) });
    await setThreshold(10_000);
    expect(await total(customer)).toBeGreaterThanOrEqual(10_000);
    await withBusiness(t.db, business, async (scope) => {
      const bridgeId = randomUUID();
      await scope.tx.insert(schema.bridgeCalls).values({
        id: bridgeId,
        businessId: scope.businessId,
        direction: 'outbound',
        status: 'completed',
        whisper: '',
        customerPartyId: customer.partyId,
        durationSeconds: 45,
      });
      await appendEvent(scope, {
        type: 'bridge.noted',
        actor: systemActor('test'),
        subjectId: bridgeId,
        payload: {},
        idempotencyKey: `test-call:${bridgeId}`,
      });
    });
    await opened(customer);
    expect(customer.heard().map((m) => m.body)).toEqual([words.opened('Hi Alex', customer.link)]);
  });
});

describe('a call turned down', () => {
  it('is never offered again by a follow-up (ruling 250)', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 240) });
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: 'calls.offer_threshold_pence', value: 10_000, by: systemActor('test') }),
    );
    const offered = (declinedCall: boolean) =>
      withBusiness(t.db, business, (scope) =>
        followUpOffersCall(scope, { partyId: customer.partyId, totalPence: 24_000, declinedCall }),
      );
    expect(await offered(false)).toBe(true);
    expect(await offered(true)).toBe(false);
  });
});

describe('a follow-up that finds the customer busy', () => {
  it('waits half an hour, once, when they are on the quote page', async () => {
    const customer = await quotedCustomer({ time: '14:00' });
    await runUntil(at(customer.day, '08:45', 1));
    await onThePage(customer, 'quote_opened');
    // Still there when the half hour is up: it goes then all the same.
    await runUntil(at(customer.day, '09:15', 1));
    await onThePage(customer, 'pay_option', { payOption: 'full' });
    await runUntil(at(customer.day, '12:00', 1));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '16:00')],
      ['second', at(customer.day, '09:30', 1)],
    ]);
  });

  // Approved plan: a follow-up goes between 8 AM and 8 PM, "otherwise 8 AM next".
  it('goes at 8 AM next day when its half hour runs past 8 PM', async () => {
    const customer = await quotedCustomer({ time: '17:45' });
    await runUntil(at(customer.day, '19:30'));
    await weSay(customer, 'Your handyman is based nearby.');
    await runUntil(at(customer.day, '07:59', 1));
    expect(await followedUp(customer)).toEqual([]);
    await runUntil(at(customer.day, '08:00', 1));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '08:00', 1)],
    ]);
  });

  it('waits half an hour when we have sent them something else in the last hour', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '11:45'));
    await weSay(customer, 'Your photos arrived.');
    await runUntil(at(customer.day, '16:00'));
    expect((await followedUp(customer)).map((row) => row.at)).toEqual([at(customer.day, '12:30')]);
  });
});

describe('no follow-up goes', () => {
  /** Quote a customer, do something at 11 AM, and run the clock past all three follow-ups. */
  async function after(act: (customer: Customer) => Promise<unknown>) {
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '11:00'));
    await act(customer);
    const said = customer.heard().length;
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect(await followedUp(customer)).toEqual([]);
    expect(customer.heard()).toHaveLength(said);
  }

  const optOut = (scope: 'all' | 'marketing') => async (customer: Customer) =>
    withBusiness(t.db, business, async (db) => {
      const [identifier] = await db.tx
        .select({ id: schema.partyIdentifiers.id })
        .from(schema.partyIdentifiers)
        .where(
          and(
            eq(schema.partyIdentifiers.businessId, db.businessId),
            eq(schema.partyIdentifiers.partyId, customer.partyId),
          ),
        );
      await recordOptOut(db, {
        partyId: customer.partyId,
        identifierId: identifier!.id,
        scope,
        by: partyActor(customer.partyId),
      });
    });

  it('once the customer has written', () =>
    after((customer) => writesIn(customer.phone, 'Does that include the parts?')));

  it('once they have said stop to everything', () => after(optOut('all')));

  it('once they have said stop to marketing', () => after(optOut('marketing')));

  it('while Ben holds the thread', () =>
    after((customer) =>
      withBusiness(t.db, business, async (scope) =>
        takeThread(scope, {
          conversationId: (await conversationOf(scope, customer.partyId))!.conversationId,
          by: partyActor(business.parties.operator),
          at: now(),
          idempotencyKey: `test:take:${customer.jobId}`,
        }),
      ),
    ));

  it('while Ben controls the conversation', () =>
    after((customer) =>
      withBusiness(t.db, business, async (scope) =>
        setConversationControl(scope, {
          conversationId: (await conversationOf(scope, customer.partyId))!.conversationId,
          control: 'human',
          by: partyActor(business.parties.operator),
          at: now(),
        }),
      ),
    ));

  it('while a handyman holds the job', () =>
    after((customer) =>
      withBusiness(t.db, business, (scope) =>
        assignByOperator(
          scope,
          {
            jobId: customer.jobId,
            contractorPartyId: business.parties.contractor,
            by: { businessId: business.businessId, partyId: business.parties.operator, roles: ['operator'] },
          },
          now(),
        ),
      ),
    ));

  it('once the payment has landed on the quote page', () =>
    after((customer) => onThePage(customer, 'paid', { amountPence: 5000, mode: 'deposit' })));

  it('once a newer quote has replaced the one sent', () =>
    after((customer) =>
      withBusiness(t.db, business, async (scope) => {
        await reviewQuoteScope(scope, {
          jobId: customer.jobId,
          turnId: customer.anchorTurnId,
          by: systemActor('test'),
        });
        await priceTestJob(scope, customer.jobId, 120);
        const newer = (await loadQuoteForJob(scope, customer.jobId))!.current!.id;
        expect(newer).not.toBe(customer.versionId);
        expect(await approveForPicks(scope, newer, now())).toBe(true);
      }),
    ));

  it('once the job is closed', () => after((customer) => closeJob(customer.jobId)));

  it('over a message held for a person', () =>
    after((customer) =>
      withBusiness(t.db, business, async (scope) => {
        const { file } = openConversation(
          { personId: customer.partyId, text: 'Can someone fix a tap?' },
          { newId: () => randomUUID() },
        );
        const held = holdItem(file, {
          approver: { kind: 'human', id: 'ben' },
          asked: 'Can someone fix a tap?',
          reason: 'the ready draft is uncovered: come back to the customer',
          missing: missingFor('lead_turn_failed'),
        });
        if (!held.ok) throw new Error(held.reason);
        await createCaseFile(scope, {
          file,
          conversationId: (await conversationOf(scope, customer.partyId))!.conversationId,
          partyId: customer.partyId,
          jobId: customer.jobId,
          by: systemActor('test'),
        });
      }),
    ));

  it('late, once the worker has been away past each one', async () => {
    const customer = await quotedCustomer();
    await configureReminder(true);
    clock = at(customer.day, '12:00', 3).getTime();
    await queuePass();
    await configureReminder(false);
    expect(await followedUp(customer)).toEqual([]);
    expect(customer.heard()).toEqual([]);
  });

  it('in free text once the WhatsApp window has under half an hour left', async () => {
    const customer = await quotedCustomer();
    // The worker was down until 9:30 next day: the window opened at 9:55 the day before.
    clock = at(customer.day, '09:30', 1).getTime();
    await queuePass();
    expect(customer.heard()).toEqual([]);
  });

  it('on day 3 to a customer who has said stop since the second', async () => {
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '18:00', 1));
    await optOut('marketing')(customer);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first', 'second']);
  });
});

// Rule A10 (docs/desk-rulebook.md): the follow-ups stop once the customer pays. The desk's writer
// takes seconds, and a payment can land inside them. A payment moves the job on first and keeps the
// quote page's paid step after it, in a transaction of its own, so each is landed alone here.
describe('a payment that lands while the desk writes the follow-up', () => {
  const pays: Record<string, (customer: Customer) => Promise<unknown>> = {
    'the job is moved on to accepted': (customer) =>
      withBusiness(t.db, business, (scope) =>
        transitionJobStage(scope, {
          jobId: customer.jobId,
          to: 'accepted',
          by: systemActor('payment-provider'),
          evidence: `payment.received:${randomUUID()}`,
          at: now(),
        }),
      ),
    'the quote page keeps the paid step': (customer) =>
      onThePage(customer, 'paid', { amountPence: 5000, mode: 'deposit' }),
  };

  /** What went into the customer's thread after the quote link, sent or failed. */
  const ourTurnsAfterLink = async (customer: Customer) =>
    (
      await t.admin<{ body: string }>(
        `select turn.body from turns turn
           join turns link on link.business_id=turn.business_id and link.conversation_id=turn.conversation_id
          where turn.business_id=$1 and link.id=$2 and turn.direction='outbound'
            and turn.id<>link.id and turn.occurred_at>=link.occurred_at`,
        [business.businessId, customer.anchorTurnId],
      )
    ).map((row) => row.body);

  it.each(Object.entries(pays))('stops it, and those after it, when %s', async (_how, pay) => {
    const customer = await quotedCustomer();
    const client = new FakeModelClient({
      specialist: async () => {
        await pay(customer);
        return { text: "Hi Alex, anything unclear about the quote? Just reply here and we'll help." };
      },
    });
    writer = client;
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    // The first follow-up's words were written, and the payment landed while they were.
    expect(client.calls).toHaveLength(1);
    expect(customer.heard()).toEqual([]);
    expect(await followedUp(customer)).toEqual([]);
    // Nothing is in the thread, so no unsent message waits for Ben either.
    expect(await ourTurnsAfterLink(customer)).toEqual([]);
  });
});

// The approved plan's rule that nothing goes once the customer has written since, for writing
// intake could not record: kept for its next try, or given up on and left on Ben's card.
describe('a message intake could not record', () => {
  const firstFollowUpJobs = (customer: Customer) =>
    t.admin<{ status: string }>(
      `select status from queue.jobs where business_id=$1 and type='quote.follow_up'
          and payload->>'anchorTurnId'=$2 and payload->>'step'='first'`,
      [business.businessId, customer.anchorTurnId],
    );

  it('stops them while it waits to be taken in again, and once it is', async () => {
    const body = 'Does the price include a new washer?';
    const customer = await quotedCustomer();
    await configureReminder(true);
    // Kept at 11:58:45, it is tried at 11:59:15 and 11:59:45, and next at 12:00:45: at noon it waits.
    await runUntil(new Date(at(customer.day, '11:58').getTime() + 45_000));
    const { lift, kept } = await writesUnrecorded(customer.phone, body);
    await runUntil(at(customer.day, '12:00'));
    expect(await firstFollowUpJobs(customer)).toEqual([{ status: 'done' }]);
    expect(await kept()).toEqual(['pending']);
    await lift();
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect(await kept()).toEqual(['recorded']);
    expect(await followedUp(customer)).toEqual([]);
    expect(customer.heard()).toEqual([]);
  });

  it('stops them once its tries are given up on', async () => {
    const body = 'Is the tap itself extra?';
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '11:00'));
    const { lift, kept } = await writesUnrecorded(customer.phone, body);
    try {
      // Five tries from 11:00:30, at doubling pauses from 30 seconds, end by 11:08.
      await runUntil(at(customer.day, '11:10'));
      expect(await kept()).toEqual(['failed']);
      await runUntil(at(customer.day, '12:00', 6));
    } finally {
      await lift();
    }
    await configureReminder(false);
    expect(await followedUp(customer)).toEqual([]);
    expect(customer.heard()).toEqual([]);
  });
});

// The founder's follow-up cadence (30 Nov 2026) goes only while the quote sent is the one they await.
describe('a quote with a change waiting for Ben', () => {
  it('is not followed up from the desk’s answer, nor reminded', async () => {
    const customer = await quotedCustomer({ approve: heldJobQuote });
    await configureReminder(true);
    await runUntil(at(customer.day, '11:00'));
    const asked = 'Can you look at the other tap too? Are you insured?';
    const arrived = await writesIn(customer.phone, asked);
    clock += 2 * MINUTE;
    // The changed price waits for Ben, as one held from before big prices went by themselves.
    const changed = await draftAgentQuote(
      t.db,
      business,
      {
        ...tapDraft(customer.jobId, 240, 'change'),
        sourceVersionId: customer.versionId,
        keepIfUnchanged: true,
        awaitingAnswers: true,
      },
      now(),
    );
    await holdAsBefore(t.db, business, changed.versionId, now());
    const answer = await weSay(customer, 'Yes, we are insured. Your updated quote is on its way.');
    // With their message covered by the reply, the quote on the link stands open beside the change.
    const { file } = openConversation(
      { personId: customer.partyId, text: asked },
      { newId: () => randomUUID() },
    );
    file.turns[0]!.id = arrived.turnId;
    file.turns.push({ ...file.turns[0]!, id: answer.turnId, direction: 'outbound' });
    await withBusiness(t.db, business, async (scope) => {
      await createCaseFile(scope, {
        file,
        conversationId: (await conversationOf(scope, customer.partyId))!.conversationId,
        partyId: customer.partyId,
        jobId: customer.jobId,
        by: systemActor('test'),
      });
      await requeueQuoteFollowUps(scope, { jobId: customer.jobId, anchorTurnId: answer.turnId }, now());
    });
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect(await followedUp(customer)).toEqual([]);
    expect(customer.heard()).toEqual([]);
  });
});

// The founder's follow-up cadence (30 Nov 2026): on the channel that reached them, the reminder on
// WhatsApp only.
describe('a number WhatsApp has refused', () => {
  const refuse = async (deliveryId: string) => {
    const report = await deliveryReported(
      t.db,
      business,
      { deliveryId, status: 'failed', code: 63003 },
      { providers, now },
    );
    if (report.outcome !== 'failed' && report.outcome !== 'fell_back') throw new Error(report.outcome);
    return report;
  };

  it('is followed up by text, with no WhatsApp reminder and no unsent message for Ben, once the link has gone by text', async () => {
    // Composed words may not go by text as they are, so a refused link is queued to be sent again.
    const customer = await quotedCustomer({ compose: async ({ link }) => `Your quote is here: ${link}` });
    const channels = () =>
      providers.messaging.sent.filter((m) => m.to === customer.phone).map((m) => m.channel);
    expect(channels()).toEqual(['whatsapp']);
    const report = await refuse(providers.messaging.sent.findLast((m) => m.to === customer.phone)!.id);
    if (report.outcome !== 'failed') throw new Error('something else carried the link');
    await withBusiness(t.db, business, (scope) =>
      requeueRefusedQuoteLink(scope, {
        turnId: report.turnId,
        idempotencyKey: report.idempotencyKey,
        at: now(),
      }),
    );
    // A running worker sends it again at once.
    await queuePass();
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    // The refusal was offered on WhatsApp, which this customer's number has refused, so the second
    // follow-up by text has no offer delivered to where it would go and stays withheld (HAO-1956).
    expect(channels()).toEqual(['whatsapp', 'sms', 'sms']);
    expect((await followedUp(customer)).map((row) => [row.step, row.channel, row.at])).toEqual([
      ['first', 'sms', at(customer.day, '12:00')],
    ]);
    expect(
      await t.admin(
        "select 1 from exceptions where business_id=$1 and job_id=$2 and reason='message_unsent' and resolved_at is null",
        [business.businessId, customer.jobId],
      ),
    ).toEqual([]);
  });

  /** The customer asks after the quote, and the desk's answer on WhatsApp goes by email once WhatsApp refuses the number. */
  async function answeredByEmail(customer: Customer) {
    await runUntil(at(customer.day, '11:00'));
    await writesIn(customer.phone, 'Does that include the parts?');
    clock += 2 * MINUTE;
    const answer = await sendMessage(
      t.db,
      business,
      {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: randomUUID(),
        toPartyId: customer.partyId,
        jobId: customer.jobId,
        channel: 'whatsapp',
        body: 'Yes, parts are included.',
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, customer.partyId),
        ),
        idempotencyKey: `test:answer:${randomUUID()}`,
      },
      { providers, now },
    );
    if (answer.outcome !== 'sent') throw new Error(`our answer: ${JSON.stringify(answer)}`);
    await withBusiness(t.db, business, (scope) =>
      requeueQuoteFollowUps(scope, { jobId: customer.jobId, anchorTurnId: answer.turnId }, now()),
    );
    expect((await refuse(answer.deliveryId!)).outcome).toBe('fell_back');
  }

  it('is followed up by email, with no reminder, when email carried the desk’s refused answer', async () => {
    const customer = await quotedCustomer();
    await withBusiness(t.db, business, (scope) =>
      addIdentifier(scope, {
        partyId: customer.partyId,
        address: { kind: 'email', value: 'alex.refused@example.invalid' },
        source: 'staff',
        by: systemActor('test'),
      }),
    );
    await configureReminder(true);
    await answeredByEmail(customer);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    // The offer went to their WhatsApp, not their email, so no second follow-up goes there (HAO-1956).
    expect((await followedUp(customer)).map((row) => [row.step, row.channel])).toEqual([['first', 'email']]);
  });

  // HAO-2015: the follow-ups are timed from the answer, and go to the email address that carried it,
  // so the offer that counts is the one delivered to that address.
  it('is sent the second follow-up by email when the offer reached that email before the quote', async () => {
    const customer = await quotedCustomer({ approve: (party) => approvedQuote(party, 60, 'email') });
    await configureReminder(true);
    await answeredByEmail(customer);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect((await followedUp(customer)).map((row) => [row.step, row.channel])).toEqual([
      ['first', 'email'],
      ['second', 'email'],
    ]);
  });
});

describe('after the desk has answered a question', () => {
  /** The customer asks, the desk answers in the quoted stage, and the follow-ups queue from that answer. */
  async function askedAndAnswered(
    customer: Customer,
    asked = 'Does that include the parts?',
    answered = 'Yes, parts are included.',
  ) {
    await writesIn(customer.phone, asked);
    clock += 2 * MINUTE;
    const answer = await weSay(customer, answered);
    await withBusiness(t.db, business, (scope) =>
      requeueQuoteFollowUps(scope, { jobId: customer.jobId, anchorTurnId: answer.turnId }, now()),
    );
  }

  // Ruling 8: a customer who is not ready is acknowledged and not chased.
  it('none goes, nor the reminder, once the customer has said they are not ready', async () => {
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '11:00'));
    await askedAndAnswered(customer, "I'm not ready to go ahead yet.", 'No problem at all.');
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect(await followedUp(customer)).toEqual([]);
    expect(customer.heard()).toEqual([]);
  });

  it('they run again from the answer', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '11:00'));
    await askedAndAnswered(customer);
    await runUntil(at(customer.day, '12:00', 1));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '13:02')],
      ['second', at(customer.day, '09:00', 1)],
    ]);
  });

  // The founder's follow-up cadence (30 Nov 2026): an approved answer is the desk's answer.
  it('they run again from an approved reply that answered them, and from no other approved reply', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '11:00'));
    await writesIn(customer.phone, 'Does that include the parts?');
    clock += 2 * MINUTE;
    const answer = await weSay(customer, 'Yes, parts are included.');
    const { file } = openConversation(
      { personId: customer.partyId, text: 'Does that include the parts?' },
      { newId: () => randomUUID() },
    );
    file.turns.push({ ...file.turns[0]!, id: answer.turnId, direction: 'outbound' });
    await withBusiness(t.db, business, async (scope) => {
      const conversation = await conversationOf(scope, customer.partyId);
      await createCaseFile(scope, {
        file,
        conversationId: conversation!.conversationId,
        partyId: customer.partyId,
        jobId: customer.jobId,
        by: systemActor('test'),
      });
    });
    const none = (): never => {
      throw new Error('the quoted stage has no nudge');
    };
    const nudges = { start: async () => none(), cancel: async () => none(), handle: none };
    const approved = { caseFileId: file.id, fromTurnId: answer.turnId };
    const timedFromIt = async () =>
      (
        await t.admin(
          "select 1 from queue.jobs where business_id=$1 and type='quote.follow_up' and payload->>'anchorTurnId'=$2",
          [business.businessId, answer.turnId],
        )
      ).length;

    await startApprovedReplyNudges(t.db, business, approved, nudges, now());
    expect(await timedFromIt()).toBe(0);

    await startApprovedReplyNudges(t.db, business, { ...approved, answers: true }, nudges, now());
    await runUntil(at(customer.day, '13:30'));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '13:02')],
    ]);
  });

  it('never more than two go for one version, nor a first after the second', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '12:30'));
    await askedAndAnswered(customer);
    await runUntil(at(customer.day, '10:00', 1));
    await askedAndAnswered(customer);
    await runUntil(at(customer.day, '12:00', 6));
    expect((await followedUp(customer)).map((row) => row.step)).toEqual(['first', 'second']);
    expect(customer.heard().filter((m) => m.body.includes('See your quote'))).toHaveLength(2);
  });
});

// The captain, 6 Dec 2026, found some follow-ups repetitive and annoying: two on one day are ruled out.
describe('a customer with two quotes out', () => {
  it('is followed up at most once a day', async () => {
    const customer = await quotedCustomer();
    clock = at(customer.day, '10:30').getTime();
    const other = await approvedQuote(customer.partyId);
    await deliver(other);
    await queuePass();
    await runUntil(at(customer.day, '12:00', 6));
    // The other's first falls at 12:30, and both seconds at 9 AM: one of each day's goes.
    const went = [...(await followedUp(customer)), ...(await followedUp(other))]
      .map((row) => row.at)
      .sort((a, b) => a.getTime() - b.getTime());
    expect(went).toEqual([at(customer.day, '12:00'), at(customer.day, '09:00', 1)]);
  });
});

/** What Ben's desk reads about this customer's quote at the clock's time; null once it reads none. */
const onTheDesk = (
  customer: Pick<Customer, 'jobId' | 'day'>,
  from = at(customer.day, '00:00'),
  until?: Date,
) =>
  withBusiness(t.db, business, async (scope) => {
    const sent = await unbookedQuotesSent(scope, { from, until: until ?? new Date(clock + 1) });
    const quote = sent.find((one) => one.jobId === customer.jobId);
    if (!quote) return null;
    const { reach, stop } = quote;
    return { reach, stop, ...(await quoteQuietness(scope, quote, now())) };
  });

// The approved plan for Ben's view (follow-ups part 2): a quote is watched once follow-up 2 has gone,
// or its time has passed, with no booking and no reply.
describe("the quiet-quote watch on Ben's desk", () => {
  it('starts when follow-up 2 goes, and ends when the customer writes', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '08:59', 1));
    const unopened = { reach: 'unopened', stop: null };
    expect(await onTheDesk(customer)).toEqual({ ...unopened, quiet: false, followUps: ['first'] });

    await runUntil(at(customer.day, '09:00', 1));
    expect(await onTheDesk(customer)).toEqual({ ...unopened, quiet: true, followUps: ['first', 'second'] });

    clock += MINUTE;
    await writesIn(customer.phone, 'Which day could you come?');
    expect(await onTheDesk(customer)).toMatchObject({ quiet: false });
  });

  // As the follow-ups stop for it: a message intake kept and has not recorded is a reply.
  it('ends when intake keeps a message of theirs it cannot record, waiting or given up on', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '09:00', 1));
    expect(await onTheDesk(customer)).toMatchObject({ quiet: true, followUps: ['first', 'second'] });

    clock += MINUTE;
    const { lift, kept } = await writesUnrecorded(customer.phone, 'Could you come on Saturday instead?');
    try {
      expect(await kept()).toEqual(['pending']);
      expect(await onTheDesk(customer)).toMatchObject({ quiet: false });
      // Kept at 09:01, its five tries end by 09:09.
      await runUntil(at(customer.day, '09:10', 1));
      expect(await kept()).toEqual(['failed']);
      expect(await onTheDesk(customer)).toMatchObject({ quiet: false });
    } finally {
      await lift();
    }
  });

  it('does not start at follow-up 2’s time when a kept message of theirs stopped it', async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '12:30'));
    const { lift } = await writesUnrecorded(customer.phone, 'Is the washer included in that?');
    try {
      await runUntil(at(customer.day, '09:00', 1));
    } finally {
      await lift();
    }
    expect(await onTheDesk(customer)).toMatchObject({ quiet: false, followUps: ['first'] });
  });

  it('waits while follow-up 2 is moved to a later time', async () => {
    // Quoted at 11 AM, so the half hour's wait still falls inside WhatsApp's window.
    const customer = await quotedCustomer({ time: '11:00' });
    await runUntil(at(customer.day, '08:45', 1));
    await onThePage(customer, 'quote_opened');
    // Due at 09:00, it waits half an hour for a customer who is on the page.
    await runUntil(at(customer.day, '09:29', 1));
    expect(await onTheDesk(customer)).toMatchObject({ quiet: false, followUps: ['first'] });

    await runUntil(at(customer.day, '09:30', 1));
    expect(await onTheDesk(customer)).toMatchObject({
      reach: 'opened',
      quiet: true,
      followUps: ['first', 'second'],
    });
  });

  it("starts at follow-up 2's time when a person holds the thread and it never goes", async () => {
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '13:00'));
    await withBusiness(t.db, business, async (scope) =>
      setConversationControl(scope, {
        conversationId: (await conversationOf(scope, customer.partyId))!.conversationId,
        control: 'human',
        by: partyActor(business.parties.operator),
        at: now(),
      }),
    );
    await runUntil(at(customer.day, '08:59', 1));
    expect(await onTheDesk(customer)).toMatchObject({ quiet: false, followUps: ['first'] });
    await runUntil(at(customer.day, '09:00', 1));
    expect(await onTheDesk(customer)).toMatchObject({ quiet: true, followUps: ['first'] });
  });

  it('starts when the second follow-up goes by text, for a link that went by text', async () => {
    const day = freshDay();
    clock = at(day, '09:55').getTime();
    const phone = mobile();
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: business.businessPhone,
        body: 'Can you fix a dripping tap?',
        profileName: null,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the text was ${arrived.outcome}`);
    clock = at(day, '10:00').getTime();
    const quote = { day, ...(await approvedQuote(arrived.partyId)) };
    await deliver(quote);
    expect(providers.messaging.sent.filter((m) => m.to === phone).map((m) => m.channel)).toContain('sms');

    await runUntil(at(day, '08:59', 1));
    expect(await onTheDesk(quote)).toMatchObject({ quiet: false, followUps: ['first'] });
    await runUntil(at(day, '09:00', 1));
    expect(await onTheDesk(quote)).toMatchObject({ quiet: true, followUps: ['first', 'second'] });
  });

  it('says how far they got, and why they stopped until a later step passes it', async () => {
    const customer = await quotedCustomer();
    const reads = async () => {
      const { reach, stop } = (await onTheDesk(customer))!;
      return { reach, stop };
    };
    await onThePage(customer, 'quote_opened');
    expect(await reads()).toEqual({ reach: 'opened', stop: null });
    await onThePage(customer, 'book_tapped');
    await onThePage(customer, 'book_blocked', { reason: 'early_start' });
    expect(await reads()).toEqual({ reach: 'book', stop: { step: 'book_blocked', reason: 'early_start' } });
    await onThePage(customer, 'review_shown');
    expect(await reads()).toEqual({ reach: 'book', stop: null });
    await onThePage(customer, 'pay_tapped');
    await onThePage(customer, 'card_declined', { reason: 'insufficient_funds' });
    expect(await reads()).toEqual({
      reach: 'book',
      stop: { step: 'card_declined', reason: 'insufficient_funds' },
    });
  });

  it('reads nothing once they have paid or the job is closed', async () => {
    const paid = await quotedCustomer();
    expect(await onTheDesk(paid)).not.toBeNull();
    await onThePage(paid, 'paid', { amountPence: 3000, mode: 'deposit' });
    expect(await onTheDesk(paid)).toBeNull();

    const closed = await quotedCustomer();
    expect(await onTheDesk(closed)).not.toBeNull();
    await closeJob(closed.jobId);
    expect(await onTheDesk(closed)).toBeNull();
  });

  it('counts a link from the first moment of the dates asked for, up to and not including the last', async () => {
    const customer = await quotedCustomer();
    const sentAt = at(customer.day, '10:00');
    const justAfter = new Date(sentAt.getTime() + 1);
    expect(await onTheDesk(customer, sentAt, justAfter)).not.toBeNull();
    expect(await onTheDesk(customer, justAfter, at(customer.day, '12:00'))).toBeNull();
    expect(await onTheDesk(customer, at(customer.day, '00:00'), sentAt)).toBeNull();
  });
});

/** What the desk read of the customer's own words: a case file for their job holding the one picture fact. */
async function readsAs(
  customer: { partyId: string; jobId: string },
  urgency: 'urgent' | 'none',
  words: string,
) {
  const { file, turn } = openConversation(
    { personId: customer.partyId, text: words },
    { newId: () => randomUUID() },
  );
  recordCustomerPicture(file, [
    {
      turnId: turn.id,
      dimension: 'urgency',
      value: urgency,
      quote: words,
      basis: 'said',
      polarity: 'asserted',
      speaker: 'customer',
      message: 1,
    },
  ]);
  await withBusiness(t.db, business, async (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: (await conversationOf(scope, customer.partyId))!.conversationId,
      partyId: customer.partyId,
      jobId: customer.jobId,
      by: systemActor('test'),
    }),
  );
}

/** A quote whose customer has been read before it is sent, as the desk reads them while scoping. */
const readAs =
  (urgency: 'urgent' | 'none', words: string): typeof approvedQuote =>
  async (partyId) => {
    const quote = await approvedQuote(partyId);
    await readsAs({ partyId, jobId: quote.jobId }, urgency, words);
    return quote;
  };

const variantsOf = async (customer: { jobId: string }) =>
  (
    await t.admin<{ payload: { step: string; variant?: string } }>(
      `select payload from events where business_id=$1 and job_id=$2 and type='quote.followed_up' order by seq`,
      [business.businessId, customer.jobId],
    )
  ).map((row) => [row.payload.step, row.payload.variant]);

// The captain, 7 Dec 2026 (HAO-611 piece 11): the desk writes each follow-up inside the rules.
describe('a follow-up the desk writes', () => {
  it('goes in the desk’s words under the link, and the record says whose words went', async () => {
    writer = new FakeModelClient({
      specialist: ({ n }) => ({
        text:
          n === 1
            ? "Hi Alex, anything unclear about the quote? Just reply here and we'll help."
            : "Hi Alex, we're here when you're ready. Just reply if you need us.",
      }),
    });
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '12:00', 6));
    expect(customer.heard().map((m) => m.body)).toEqual([
      `Hi Alex, anything unclear about the quote? Just reply here and we'll help.\n\n👉 See your quote: ${customer.link}`,
      `Hi Alex, we're here when you're ready. Just reply if you need us.\n\n👉 See your quote: ${customer.link}`,
    ]);
    expect(await variantsOf(customer)).toEqual([
      ['first', 'desk_written'],
      ['second', 'desk_written'],
    ]);
  });

  it('gives the model what the customer said and how far they got, and the day-3 reminder stays the template', async () => {
    const client = new FakeModelClient({
      specialist: () => ({
        text: "Hi Alex, anything unclear about the quote? Just reply here and we'll help.",
      }),
    });
    writer = client;
    const customer = await quotedCustomer();
    clock += 20 * MINUTE;
    await onThePage(customer, 'quote_opened');
    await configureReminder(true);
    await runUntil(at(customer.day, '23:59', 2));
    const asked = JSON.parse(client.calls[0]!.user);
    expect(asked.theirMessages).toEqual(['Can you fix a dripping tap?']);
    expect(asked.point).toContain('opened their quote and did not book');
    // The first and the second were written; the third is the approved template, which no model touches.
    expect(client.calls).toHaveLength(2);
    expect(customer.heard().map(templateOf).filter(Boolean)).toHaveLength(1);
    await configureReminder(false);
  });

  it('gives the model their latest messages oldest first, so the newest is last', async () => {
    const client = new FakeModelClient({
      specialist: () => ({
        text: "Hi Alex, anything unclear about the quote? Just reply here and we'll help.",
      }),
    });
    writer = client;
    const customer = await quotedCustomer({
      also: ['The shower is leaking again', 'I need it done before Friday'],
    });
    await runUntil(at(customer.day, '12:00'));
    expect(JSON.parse(client.calls[0]!.user).theirMessages).toEqual([
      'Can you fix a dripping tap?',
      'The shower is leaking again',
      'I need it done before Friday',
    ]);
  });

  it('records the approved variant on the day-3 template', async () => {
    writer = new FakeModelClient({
      specialist: () => ({
        text: "Hi Alex, anything unclear about the quote? Just reply here and we'll help.",
      }),
    });
    const customer = await quotedCustomer();
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    expect(await variantsOf(customer)).toEqual([
      ['first', 'desk_written'],
      ['second', 'desk_written'],
      ['day_three', 'approved'],
    ]);
  });

  it.each([
    ['a figure', { text: 'Hi Alex, we can do it for £90. Just reply here.' }],
    ['a handyman’s name', { text: "Hi Alex, Dave can help. Just reply here and we'll sort it." }],
    ['a model that fails', { error: 'provider down' }],
  ])('sends the approved words when the model gives %s', async (_name, scripted) => {
    writer = new FakeModelClient({ specialist: () => scripted });
    const customer = await quotedCustomer();
    await runUntil(at(customer.day, '12:00'));
    expect(customer.heard().map((m) => m.body)).toEqual([words.unopened('Hi Alex', customer.link)]);
    expect(await variantsOf(customer)).toEqual([['first', 'approved']]);
  });
});

describe('the first follow-up by how urgent they read', () => {
  // The captain, 7 Dec 2026: an early writer's window shuts before 9 AM next day, so it goes the evening before.
  it('goes at 7:59 PM the same day for a no-rush customer whose window would shut before 9 AM', async () => {
    const customer = await quotedCustomer({
      time: '08:30',
      approve: readAs('none', 'Whenever suits you is fine with us'),
    });
    await runUntil(at(customer.day, '19:58'));
    expect(await followedUp(customer)).toEqual([]);
    await runUntil(at(customer.day, '19:59'));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '19:59')],
    ]);
  });

  it('goes an hour after the link for a customer who needs it soon', async () => {
    const customer = await quotedCustomer({
      approve: readAs('urgent', 'Our boiler is off and we need someone asap'),
    });
    await runUntil(at(customer.day, '10:59'));
    expect(customer.heard()).toEqual([]);
    await runUntil(at(customer.day, '11:00'));
    expect(customer.heard().map((m) => m.body)).toEqual([words.unopened('Hi Alex', customer.link)]);
  });

  it('goes at 9 AM next day for a customer with no rush', async () => {
    const customer = await quotedCustomer({
      approve: readAs('none', 'Whenever suits you is fine with us'),
    });
    await runUntil(at(customer.day, '08:59', 1));
    expect(await followedUp(customer)).toEqual([]);
    await runUntil(at(customer.day, '09:00', 1));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '09:00', 1)],
    ]);
  });
});

// HAO-952 part 4, the quoted chat: the captain's rule that the quote follow-up clock restarts when the
// AI takes the chat back, not on the staff message. Ben's Send is the real desk send; his Release is the
// route's own three steps (the thread, the customer left waiting, the reminders), as `deskReleaseThread`
// runs them.
describe('a quoted customer Ben writes to (staff keep the chat)', () => {
  it('goes quiet while Ben holds the chat and is reminded two hours after he hands it back', async () => {
    const customer = await quotedCustomer();
    const conversationId = (await withBusiness(t.db, business, (scope) =>
      conversationOf(scope, customer.partyId),
    ))!.conversationId;
    await readsAs(customer, 'none', 'Can you fit a shelf?');
    clock = at(customer.day, '10:30').getTime();
    const sent = await sendDeskMessage(
      t.db,
      business,
      {
        conversationId,
        operatorPartyId: business.parties.operator,
        words: 'Ben here: I will fit it on your first visit.',
        requestId: randomUUID(),
        jobId: customer.jobId,
      },
      { providers, now },
    );
    expect(sent.outcome).toBe('sent');
    const held = await withBusiness(t.db, business, (scope) => threadHold(scope, conversationId));
    expect(held).toMatchObject({ held: true, by: partyActor(business.parties.operator) });
    // The first reminder was due at noon: held, none goes that day (the quiet-quote rule for a held chat).
    await runUntil(at(customer.day, '15:00'));
    expect(customer.heard()).toEqual([]);
    expect(await followedUp(customer)).toEqual([]);
    // Ben hands the chat back at 3 PM: nobody waits, so the reminders start from that moment.
    await withBusiness(t.db, business, async (scope) => {
      await releaseThread(scope, {
        conversationId,
        by: partyActor(business.parties.operator),
        at: now(),
        idempotencyKey: `test:release:${customer.jobId}`,
      });
      const back = await queueStaffReturnNow(scope, { conversationId, at: now() });
      expect(back.queued).toBe(0);
      for (const anchor of back.followUps) await requeueQuoteFollowUps(scope, anchor, now(), now());
    });
    await runUntil(at(customer.day, '16:59'));
    expect(customer.heard()).toEqual([]);
    await runUntil(at(customer.day, '17:00'));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '17:00')],
    ]);
    expect(customer.heard()).toHaveLength(1);
  });
});

describe('a quoted customer who writes while Ben holds the chat', () => {
  // The waiting-customer branch of the plan's journey: Ben's Release queues the AI's return for the
  // message left waiting, and the quote reminders neither go on the old clock nor restart before that
  // answer: the AI's reply restarts them from the handback (`quoteAnswered`, `returnedBefore`).
  it('is answered by the return, not by a reminder, and no reminder restarts from the Release itself', async () => {
    const customer = await quotedCustomer();
    const conversationId = (await withBusiness(t.db, business, (scope) =>
      conversationOf(scope, customer.partyId),
    ))!.conversationId;
    clock = at(customer.day, '10:15').getTime();
    await sendDeskMessage(
      t.db,
      business,
      {
        conversationId,
        operatorPartyId: business.parties.operator,
        words: 'Ben here: I will fit it on your first visit.',
        requestId: randomUUID(),
      },
      { providers, now },
    );
    clock = at(customer.day, '10:20').getTime();
    await writesIn(customer.phone, 'Can that be a Friday?');
    clock = at(customer.day, '10:30').getTime();
    const back = await withBusiness(t.db, business, async (scope) => {
      await releaseThread(scope, {
        conversationId,
        by: partyActor(business.parties.operator),
        at: now(),
        idempotencyKey: `test:release-waiting:${customer.jobId}`,
      });
      return queueStaffReturnNow(scope, { conversationId, at: now() });
    });
    expect(back.queued).toBe(1);
    expect(back.followUps).toEqual([]);
    // Nothing restarts the reminders until the AI has answered, and the original noon reminder is gone.
    await runUntil(at(customer.day, '14:00'));
    expect(customer.heard()).toEqual([]);
    expect(await followedUp(customer)).toEqual([]);
  });
});

describe('a chat handed back twice before the first reminder is due', () => {
  it('sends nothing at the old time or on the first handback’s clock, only on the second’s', async () => {
    const customer = await quotedCustomer();
    const conversationId = (await withBusiness(t.db, business, (scope) =>
      conversationOf(scope, customer.partyId),
    ))!.conversationId;
    await readsAs(customer, 'none', 'Can you fit a shelf?');
    const handBack = async (time: string) => {
      clock = at(customer.day, time).getTime();
      await withBusiness(t.db, business, async (scope) => {
        await releaseThread(scope, {
          conversationId,
          by: partyActor(business.parties.operator),
          at: now(),
          idempotencyKey: `test:release:${time}:${customer.jobId}`,
        });
        const back = await queueStaffReturnNow(scope, { conversationId, at: now() });
        for (const anchor of back.followUps) await requeueQuoteFollowUps(scope, anchor, now(), now());
      });
    };
    const send = async (time: string, words: string) => {
      clock = at(customer.day, time).getTime();
      await sendDeskMessage(
        t.db,
        business,
        {
          conversationId,
          operatorPartyId: business.parties.operator,
          words,
          requestId: randomUUID(),
          jobId: customer.jobId,
        },
        { providers, now },
      );
    };
    await send('10:15', 'Ben here: I will fit it on your first visit.');
    await handBack('10:30');
    await send('10:50', 'Ben here: one more thing.');
    await handBack('11:00');
    // The 12:30 reminder belongs to the first handback, which the second one replaced.
    await runUntil(at(customer.day, '12:59'));
    expect(customer.heard()).toEqual([]);
    await runUntil(at(customer.day, '13:00'));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '13:00')],
    ]);
  });
});

describe('a chat handed back while the reminder is being written', () => {
  // The review's race: the schedule's checks pass, staff take and hand back the chat while the model
  // writes, and the gate then finds a free chat. The send boundary reads the handback again.
  it('sends nothing on the old clock', async () => {
    const customer = await quotedCustomer();
    const conversationId = (await withBusiness(t.db, business, (scope) =>
      conversationOf(scope, customer.partyId),
    ))!.conversationId;
    await readsAs(customer, 'none', 'Can you fit a shelf?');
    let wrote = false;
    const inner = new FakeModelClient({
      specialist: () => ({
        text: "Hi Sam, anything unclear about the quote? Just reply here and we'll help.",
      }),
    });
    writer = {
      structured: async (call) => {
        await withBusiness(t.db, business, async (scope) => {
          const by = partyActor(business.parties.operator);
          await takeThread(scope, {
            conversationId,
            by,
            at: now(),
            idempotencyKey: `test:race-take:${customer.jobId}`,
          });
          await releaseThread(scope, {
            conversationId,
            by,
            at: new Date(now().getTime() + 1000),
            idempotencyKey: `test:race-release:${customer.jobId}`,
          });
        });
        wrote = true;
        return inner.structured(call);
      },
    };
    await runUntil(at(customer.day, '12:00'));
    expect(wrote).toBe(true);
    expect(customer.heard()).toEqual([]);
    expect(await followedUp(customer)).toEqual([]);
    // The stopped send's record must not spend the replacement: a handback's restart goes at its own due time.
    clock = at(customer.day, '12:05').getTime();
    await withBusiness(t.db, business, async (scope) => {
      const back = await queueStaffReturnNow(scope, { conversationId, at: now() });
      for (const anchor of back.followUps) await requeueQuoteFollowUps(scope, anchor, now(), now());
    });
    await runUntil(at(customer.day, '14:04'));
    expect(customer.heard()).toEqual([]);
    await runUntil(at(customer.day, '14:05'));
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([
      ['first', at(customer.day, '14:05')],
    ]);
  });
});

// HAO-952 part 4, the quoted waiting-customer journey on one fictional chat, run twice: Ben's Release, and
// the customer's ten-minute wait. The model is scripted and the provider a recorder, so this shows what the
// host queues, answers and keeps, not a real model's wording. Each run shows, for that customer: the answer
// that keeps to Ben's two visits, the durable settlement of the waiting message, the saved note citing
// Ben's own Send, and the reminder going two hours after the handback against the answer, no sooner.
// Each journey first reads the turns earlier tests left unread, a pass of 25 at a time.
const JOURNEY_TIMEOUT = 180_000;
describe('a quoted customer who waited while Ben held the chat', () => {
  const TWO_VISITS = 'Ben here: I will fit it in two visits.';
  const ANSWER = 'Yes, as Ben said it is two visits.';
  const journey = async (via: 'release' | 'timed') => {
    const customer = await quotedCustomer();
    const conversationId = (await withBusiness(t.db, business, (scope) =>
      conversationOf(scope, customer.partyId),
    ))!.conversationId;
    await readsAs(customer, 'none', 'Can you fix a dripping tap?');
    const client = new FakeModelClient({
      router: (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : routerReading({ continuity: 'continue', intent: 'question', asks: [], turnKind: 'question' }),
      specialist: () => ({}),
      lead: ({ messages, user }) => {
        if (messages?.at(-1)?.role === 'tool_results')
          return { final: { rationale: 'Answered the customer.', outcome: 'replied', declined: false } };
        const staff = /(\d+)\. ben: \\"Ben here: I will fit it in two visits/.exec(user)?.[1];
        return {
          tools: [
            ...(staff
              ? [
                  {
                    name: 'update_brief',
                    input: {
                      category: null,
                      fields: [],
                      typed_notes: [
                        {
                          fact: 'staff_promise',
                          value: 'two visits',
                          confidence: 0.95,
                          evidence_message: Number(staff),
                        },
                      ],
                    },
                  },
                ]
              : []),
            { name: 'send_message', input: { text: ANSWER, template: null } },
          ],
        };
      },
    });
    const deskDeps: DeskWorkerDeps = { providers, now, desk: { client }, ...PRODUCTION_DESK_FLAGS };
    const pass = () =>
      createWorker({
        db: t.db,
        clock: now,
        handlers: queueHandlers({
          db: t.db,
          providers,
          comms: { providers, now },
          payments: createFakePaymentProvider(),
          webBaseUrl: ORIGIN,
          scopedCase: () => async (context, caseFileId, releasedItemId) =>
            leadScopedTurn(
              t.db,
              context,
              (assertCurrent) => deskFor(t.db, context, { ...deskDeps, assertCurrent }),
              now,
            )(caseFileId, releasedItemId),
        }),
        deadHandlers: deadQueueHandlers({ db: t.db }),
      }).runDue();
    // A pass reads at most 25 turns, and the customers before this one left theirs unread.
    const work = async () => {
      for (let round = 0; round < 20; round++)
        if (!(await workDeskQueue(t.db, business, deskDeps)).turns.length) return;
      throw new Error('the desk queue did not empty');
    };
    const toHer = () =>
      providers.messaging.sent.filter((m) => m.to.endsWith(customer.phone)).map((m) => m.body);
    const before = toHer().length;

    clock = at(customer.day, '10:15').getTime();
    const sent = await sendDeskMessage(
      t.db,
      business,
      {
        conversationId,
        operatorPartyId: business.parties.operator,
        words: TWO_VISITS,
        requestId: randomUUID(),
        jobId: customer.jobId,
      },
      { providers, now },
    );
    if (sent.outcome !== 'sent') throw new Error(sent.outcome);
    expect(await withBusiness(t.db, business, (scope) => threadHold(scope, conversationId))).toMatchObject({
      held: true,
      by: partyActor(business.parties.operator),
    });

    const wroteAt = at(customer.day, '10:20');
    clock = wroteAt.getTime();
    await writesIn(customer.phone, 'Can you do it in one visit?');
    clock += 8_000;
    await work();
    expect(toHer().slice(before)).toEqual([TWO_VISITS]);

    const [waitingTurn] = await t.admin<{ id: string }>(
      `select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound'
          and body = 'Can you do it in one visit?'`,
      [business.businessId, conversationId],
    );
    const settlements = async () =>
      (
        await t.admin<{ id: string }>(
          `select id from events where business_id = $1 and type = 'turn.intake_settled' and subject_id = $2`,
          [business.businessId, waitingTurn!.id],
        )
      ).length;
    // Read once while Ben held the chat; the return reads it again and settles it under its own key.
    const settledWhileHeld = await settlements();
    expect(settledWhileHeld).toBe(1);

    // The handback: Ben's Release, or ten working minutes after she wrote.
    let handedBack: Date;
    if (via === 'release') {
      clock = at(customer.day, '10:30').getTime();
      handedBack = now();
      const back = await withBusiness(t.db, business, async (scope) => {
        await releaseThread(scope, {
          conversationId,
          by: partyActor(business.parties.operator),
          at: handedBack,
          idempotencyKey: `test:journey-release:${customer.jobId}`,
        });
        return queueStaffReturnNow(scope, { conversationId, at: handedBack });
      });
      expect(back.queued).toBe(1);
    } else {
      // Ten working minutes after she wrote, whatever time the queue gave the job.
      handedBack = new Date(wroteAt.getTime() + 10 * MINUTE);
      clock = handedBack.getTime();
    }
    await pass();
    clock += 8_000;
    await work();

    expect(toHer().slice(before)).toEqual([TWO_VISITS, ANSWER]);
    expect(await withBusiness(t.db, business, (scope) => threadHold(scope, conversationId))).toEqual({
      held: false,
      by: null,
    });
    const [answer] = await t.admin<{ id: string; status: string }>(
      `select id, status from turns where business_id = $1 and conversation_id = $2 and direction = 'outbound'
          and body = $3`,
      [business.businessId, conversationId, ANSWER],
    );
    expect(['sent', 'delivered']).toContain(answer!.status);
    const [caseRow] = await t.admin<{ id: string }>(
      'select id from case_files where business_id = $1 and conversation_id = $2 order by created_at limit 1',
      [business.businessId, conversationId],
    );
    const file = (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseRow!.id)))!.file;
    expect(await settlements()).toBe(settledWhileHeld + 1);
    const [staffTurn] = await t.admin<{ id: string }>(
      `select id from turns where business_id = $1 and conversation_id = $2 and body = $3 and job_id = $4`,
      [business.businessId, conversationId, TWO_VISITS, customer.jobId],
    );
    const note = file.facts.find((fact) => fact.key === 'brief_note:staff_promise');
    expect(note).toBeDefined();
    expect(JSON.stringify(note)).toContain(staffTurn!.id);

    // The reminder is timed from the handback against the answer: nothing before two hours, one then.
    const dueAt = new Date(handedBack.getTime() + 2 * HOUR);
    await runUntil(new Date(dueAt.getTime() - MINUTE));
    expect(customer.heard()).toEqual([]);
    await runUntil(dueAt);
    expect((await followedUp(customer)).map((row) => [row.step, row.at])).toEqual([['first', dueAt]]);
    const timed = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2
          and payload->>'step' = 'first'`,
      [business.businessId, answer!.id],
    );
    expect(timed).toEqual([{ step: 'first' }]);
  };

  it(
    'is answered, settled, noted and reminded from the handback after Ben presses Release',
    async () => {
      await journey('release');
    },
    JOURNEY_TIMEOUT,
  );
  it(
    'is answered, settled, noted and reminded from the handback after ten working minutes',
    async () => {
      await journey('timed');
    },
    JOURNEY_TIMEOUT,
  );
});

// HAO-1997 (last in the file: a form turn waits on the desk queue, which the later journeys need empty): the web form's unticked box counts as the offer, at the address it made, once proved.
describe('the reminder box on the web form (HAO-1997)', () => {
  const steps = async (customer: Customer) => {
    await configureReminder(true);
    await runUntil(at(customer.day, '12:00', 6));
    await configureReminder(false);
    return (await followedUp(customer)).map((row) => row.step);
  };
  const withForm = (
    form: {
      noReminders: boolean;
      knownFirst?: boolean;
      lateTick?: boolean;
      reply?: boolean | 'accepted' | 'failed' | 'other' | 'byEmail';
    },
    offered: boolean | 'email' = false,
  ) => quotedCustomer({ form, approve: (party) => approvedQuote(party, 60, offered) });

  it('sends the day-3 reminder, and not the second follow-up whose words carry no refusal, to a new customer whose form showed the box unticked', async () => {
    expect(await steps(await withForm({ noReminders: false }))).toEqual(['first', 'day_three']);
  });

  it('sends only the first follow-up to a new customer who ticked the box', async () => {
    expect(await steps(await withForm({ noReminders: true }))).toEqual(['first']);
  });

  it('sends only the first follow-up when a message arrives from the number that nobody asked for', async () => {
    expect(await steps(await withForm({ noReminders: false, reply: false }))).toEqual(['first']);
  });

  it.each(['accepted', 'failed', 'other', 'byEmail'] as const)(
    'sends only the first follow-up when our reply to the enquiry reads %s, not a delivered acknowledgement of it',
    async (reply) => {
      expect(await steps(await withForm({ noReminders: false, reply }))).toEqual(['first']);
    },
  );

  it('honours the tick of a customer whose unticked enquiry was recorded but whose answer was lost', async () => {
    expect(await steps(await withForm({ noReminders: false, lateTick: true }))).toEqual(['first']);
  });

  it('counts no form for a customer already on record, whose number anyone could have typed', async () => {
    expect(await steps(await withForm({ noReminders: false, knownFirst: true }))).toEqual(['first']);
  });

  it('holds back the reminders of a customer on record who ticked the box on their enquiry, though a reply offered it', async () => {
    expect(await steps(await withForm({ noReminders: true, knownFirst: true }, true))).toEqual(['first']);
  });

  it('honours a tick sent again on a customer on record whose first, unticked answer was lost', async () => {
    expect(
      await steps(await withForm({ noReminders: false, knownFirst: true, lateTick: true }, true)),
    ).toEqual(['first']);
  });

  it('keeps sending to a customer on record whose form left the box unticked and who was offered it in a reply', async () => {
    expect(await steps(await withForm({ noReminders: false, knownFirst: true }, true))).toEqual([
      'first',
      'second',
      'day_three',
    ]);
  });

  it('keeps a quote’s tick when a later unticked enquiry and a reply to it restart its follow-ups', async () => {
    const customer = await withForm({ noReminders: true, knownFirst: true }, true);
    const later = await customer.sendLaterForm(false);
    if (later.outcome !== 'recorded') throw new Error('the later form was not recorded');
    // The desk's reply to that later enquiry is what a restarted schedule is timed from.
    const reply = await sendMessage(
      t.db,
      business,
      {
        sender: 'desk.human_reply',
        approver: partyActor(business.parties.operator),
        toPartyId: customer.partyId,
        channel: 'whatsapp',
        body: 'Thanks, we have your second message too.',
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, customer.partyId),
        ),
        idempotencyKey: `test:later-reply:${randomUUID()}`,
      },
      { providers: offerProviders, now },
    );
    if (reply.outcome !== 'sent') throw new Error(`the reply: ${JSON.stringify(reply)}`);
    await withBusiness(t.db, business, (scope) =>
      requeueQuoteFollowUps(scope, { jobId: customer.jobId, anchorTurnId: reply.turnId }, now()),
    );
    expect(await steps(customer)).toEqual(['first']);
  });

  // HAO-2015 (review of the rebuilt change): the form proves the number it made, at that value, on the
  // channel it was proved on. A number replaced in place keeps its record, so the proof ends there.
  const formProves = (customer: Customer, channel: 'whatsapp' | 'sms') =>
    withBusiness(t.db, business, async (scope) => {
      const phone = (await addressesOfParty(scope, customer.partyId)).find((a) => a.kind === 'phone_e164')!;
      return reminderOfferedOnForm(
        scope,
        customer.partyId,
        { channel, identifierId: phone.identifierId },
        customer.jobId,
      );
    });

  it('counts a proved form no longer once its number is replaced in place, and no day-3 template reaches the new number', async () => {
    const customer = await withForm({ noReminders: false });
    expect(await formProves(customer, 'whatsapp')).toBe(true);
    const newNumber = mobile();
    await withBusiness(t.db, business, (scope) =>
      replaceIdentifier(scope, {
        partyId: customer.partyId,
        address: { kind: 'phone_e164', value: newNumber },
        source: 'staff',
        by: systemActor('test'),
      }),
    );
    expect(await formProves(customer, 'whatsapp')).toBe(false);
    expect(await steps(customer)).not.toContain('day_three');
    // Asked for it directly, the gate sends the day-3 template to the new number no more than the job does.
    await configureReminder(true);
    const direct = await sendMessage(
      t.db,
      business,
      {
        sender: 'system.lead_followup',
        approver: systemActor('lead_followup'),
        toPartyId: customer.partyId,
        channel: 'whatsapp',
        jobId: customer.jobId,
        body: '',
        template: { id: QUOTE_REMINDER_TEMPLATE, variables: { '1': 'Alex', '2': `${ORIGIN}/q/reminder` } },
        quoteReminder: { quoteVersionId: customer.versionId },
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, customer.partyId),
        ),
        idempotencyKey: `test:day-three:${randomUUID()}`,
      },
      { providers, now },
    );
    await configureReminder(false);
    expect(direct).toMatchObject({ outcome: 'refused', reason: 'reminder_not_offered' });
    expect(
      providers.messaging.sent.filter((m) => m.to === newNumber && templateOf(m)?.id === TEMPLATE_SID),
    ).toEqual([]);
  });

  it('still sends the day-3 template to the number the form proved while it is unchanged, and proves nothing for a text there', async () => {
    const customer = await withForm({ noReminders: false });
    // Our acknowledgement and their reply went by WhatsApp: the same number by text is another recipient.
    expect([await formProves(customer, 'whatsapp'), await formProves(customer, 'sms')]).toEqual([
      true,
      false,
    ]);
    expect(await steps(customer)).toEqual(['first', 'day_three']);
    expect(customer.heard().filter((m) => templateOf(m)?.id === TEMPLATE_SID)).toHaveLength(1);
  });
});
