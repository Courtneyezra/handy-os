import { and, desc, eq, gt, gte, notInArray, notLike } from 'drizzle-orm';
import { putsOff, writeQuoteFollowUp, type ModelClient } from '@handy-os/agents';
import {
  conversationOf,
  customerInputSequence,
  customerWhatsappWindowEnds,
  liveJobsOf,
  notOnWhatsApp,
  resolveApprovedTemplate,
  sendMessage,
  sendResultOf,
  nextTryKey,
  type GateDeps,
  type OutboundMessage,
  type PreparedThrough,
  type SendResult,
} from '@handy-os/comms';
import {
  greetingFirstName,
  QUOTE_REMINDER_TEMPLATE,
  systemActor,
  type QuoteFollowUpLine,
  type QuoteFollowUpStep,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  inStandardVersion,
  quoteFollowUpWords,
  upgradeCaseFile,
  withQuoteLink,
  type CaseFile,
  type UrgencyReading,
} from '@handy-os/desk';
import {
  addressesOfParty,
  hasMarketingConsent,
  marketingNeedsConsent,
  optOutsExceptReminderRefusals,
  optOutsOfParty,
  reminderOfferedOnForm,
  reminderOptOutOffered,
  reminderRefusedOnEnquiry,
} from '@handy-os/identity';
import {
  BEFORE_BOOKING,
  customerWroteAfter,
  dayThreeFollowUpDue,
  findQuoteLinkForJob,
  loadQuoteVersion,
  loadSecondFollowUpEnabled,
  firstFollowUpDue,
  cueKeysOfVersion,
  followUpOffersCall,
  urgencyOfCases,
  FOLLOW_UP_DEFERRAL_MS,
  FOLLOW_UP_LATE_LIMIT_MS,
  FOLLOW_UP_WINDOW_MARGIN_MS,
  nextSociable,
  publicSiteOriginOf,
  quoteFollowUpJobKey,
  quoteFollowUpsSent,
  quoteLink,
  quoteLinkStandingOf,
  quotePageStepsOf,
  quoteReachOf,
  RECENT_MESSAGE_FROM_US_MS,
  RECENT_PAGE_STEP_MS,
  waitingRevision,
  secondFollowUpDue,
  shownPrice,
} from '@handy-os/quoting';
import { CUE_LINES, type CueKey } from '@handy-os/domain';
import { ukDay, ukInstant, ukParts } from '@handy-os/scheduling';
import { LostQueueClaimError } from './claim';
import type { QueueWork } from './queue';

const { caseFiles, conversations, events, jobs, parties, turns } = schema;

export interface QuoteFollowUpDeps {
  gate: GateDeps;
  /** Writes the first and second follow-up for the customer; without it the approved fixed words go. */
  writer?: ModelClient;
  publicSiteOrigin?: string;
}

/** What a follow-up that may go now is sent with. */
interface Due {
  partyId: string;
  conversationId: string;
  anchorAt: Date;
  channel: 'whatsapp' | 'sms' | 'email';
  line: QuoteFollowUpLine;
  message: Pick<OutboundMessage, 'body' | 'subject' | 'template'> & { preparedThrough: PreparedThrough };
  /** Set where the desk writes the words: what it is given, and the link that goes under them. */
  write?: {
    line: Exclude<QuoteFollowUpLine, 'day_three'>;
    firstName: string | null;
    urgency: UrgencyReading;
    theirWords: string[];
    link: string;
    byText: boolean;
    cue?: CueKey;
  };
}

const senderOf = (step: QuoteFollowUpStep) =>
  step === 'day_three'
    ? ({ sender: 'system.lead_followup', approver: systemActor('lead_followup') } as const)
    : ({ sender: 'system.quote_followup', approver: systemActor('quote_followup') } as const);

/** One send per version, step and anchor, however often the job runs. */
const sendKey = ({ versionId, step, anchorTurnId }: QueueWork<'quote.follow_up'>['payload']) =>
  quoteFollowUpJobKey(versionId, step, anchorTurnId);

/**
 * One follow-up to a customer who has a quote link and has not booked. The desk writes the words
 * for the customer (`writeQuoteFollowUp`); words that fail its checks, or no writer, send the approved
 * fixed ones, a text always gets the approved words, and the day-3 reminder is always its approved template. Every check is made as the job runs, and whether they have paid or booked is read again as it is sent. It goes on the channel the message it is timed from went on. It
 * queues itself again when its time has moved, and sends nothing once the customer has written,
 * booked or said stop, a person holds the thread, the quote no longer stands or waits to be revised,
 * WhatsApp has refused the number it would go to, or the customer has had a follow-up that UK day.
 * Proved by ./quote-follow-up.test.ts.
 */
export async function sendQuoteFollowUp(
  db: Database,
  work: QueueWork<'quote.follow_up'>,
  now: Date,
  deps: QuoteFollowUpDeps,
): Promise<void> {
  if (!work.claim) throw new LostQueueClaimError();
  const claim = work.claim;
  const context = { businessId: work.businessId };
  let key = sendKey(work.payload);
  const due = await withBusiness(db, context, async (scope) => {
    await claim.assertCurrent(scope);
    // A handback's restart goes under the next numbered key only when every earlier try at this
    // reminder was stopped or refused with no delivery id, so no provider took it; a try that may have
    // gone, or is still going, keeps its key.
    if (work.payload.clockFrom) key = await nextTryKey(scope, key, true);
    // A retry after the send was put on the record only has the follow-up left to record.
    const prior = await sendResultOf(scope, key);
    if (prior) {
      if (prior.outcome === 'sent') await recordFollowUp(scope, work.payload, prior, now);
      return null;
    }
    return followUpDue(scope, work.payload, now, deps.publicSiteOrigin);
  });
  if (!due) return;
  // A text goes only in the approved words: the gate refuses any other from this sender.
  // The model is asked outside the transaction. Words that fail a check never go: the approved
  // fixed words, already in the message, go instead.
  let variant: 'approved' | 'desk_written' | undefined =
    due.write || work.payload.step === 'day_three' ? 'approved' : undefined;
  if (due.write && deps.writer && due.channel !== 'sms') {
    const written = await writeQuoteFollowUp(deps.writer, due.write);
    if (written) {
      due.message.body = withQuoteLink(written, due.write.link, due.write.byText);
      variant = 'desk_written';
    }
  }
  const from = senderOf(work.payload.step);
  let result: SendResult;
  try {
    result = await sendMessage(
      db,
      context,
      {
        ...due.message,
        ...from,
        toPartyId: due.partyId,
        channel: due.channel,
        jobId: work.payload.jobId,
        idempotencyKey: key,
        // The first check-in is a service message: the gate lets it past a refusal of quote reminders.
        // The others are reminders, which the gate sends only where the offer to refuse them went; the
        // second names its switch, so a text carrying it after WhatsApp fails later is held to it too.
        ...(work.payload.step === 'first'
          ? { firstQuoteCheckIn: true }
          : {
              quoteReminder: {
                quoteVersionId: work.payload.versionId,
                ...(work.payload.step === 'second'
                  ? { switchKey: 'quoting.second_follow_up.enabled' as const }
                  : {}),
              },
            }),
      },
      {
        ...deps.gate,
        now: () => now,
        // The payment can land while the words are written: the send reads it again before it goes.
        assertCurrent: async (scope: BusinessScope, own) => {
          await claim.assertCurrent(scope);
          if (!(await mayStillSend(scope, due.partyId, work.payload))) throw new FollowUpStoppedError();
          if (await paidOrBooked(scope, work.payload.jobId, work.payload.versionId))
            throw new FollowUpStoppedError();
          // Read once the send is under way, where the contact is held, never at the reservation.
          if (own && (await handedBackSince(scope, due.conversationId, work.payload, due.anchorAt)))
            throw new FollowUpStoppedError();
        },
      },
    );
  } catch (error) {
    if (error instanceof FollowUpStoppedError) return;
    throw error;
  }
  if (result.outcome === 'sent')
    await withBusiness(db, context, (scope) =>
      recordFollowUp(scope, work.payload, result, now, due.line, variant),
    );
}

/**
 * Whether the second follow-up's words end with a way to refuse reminders. They do not: until they do,
 * only a delivered offer line releases that step, and a web form's box releases the day-3 reminder alone.
 */
const SECOND_FOLLOW_UP_WORDS_CARRY_REFUSAL = false;

/**
 * Whether the customer's wishes and the business's switch still let this step go. Any stop ends the
 * first follow-up as ever, except a refusal of reminders, which it leaves alone (HAO-1956). The second
 * follow-up and the day-3 reminder read as marketing. The second goes only while the business has it
 * switched on (`quoting.second_follow_up.enabled`): it shares the first's sender, so that sender's
 * switch cannot hold it back alone. The day-3 reminder has a sender of its own, which the gate
 * switches. Both also need the refusal to have been offered, in a message delivered before the quote
 * went to the channel and address they go to: the channel of the message they are timed from, and the
 * address the gate sends that channel to (an offer seen on another channel or number says nothing
 * about this one), or in the unticked box of the routed web form that made this customer and that
 * address, once that enquiry was really answered (HAO-1997). The second follow-up's own words carry
 * no refusal, so only the delivered line releases it until they do (HAO-2180). A box ticked on the
 * enquiry this job began from holds both back, and so does consent where the business asks for it.
 * The gate asks the same of whatever finally carries them (`quoteReminder`). Read at the send
 * boundary again, so a refusal or a switch
 * turned off while the words are written wins.
 */
async function mayStillSend(
  scope: BusinessScope,
  partyId: string,
  {
    step,
    anchorTurnId,
    versionId,
    jobId,
  }: Pick<QueueWork<'quote.follow_up'>['payload'], 'step' | 'anchorTurnId' | 'versionId' | 'jobId'>,
): Promise<boolean> {
  if (step === 'second' && !(await loadSecondFollowUpEnabled(scope))) return false;
  const stops = (
    step === 'first'
      ? await optOutsExceptReminderRefusals(scope, partyId)
      : await optOutsOfParty(scope, partyId)
  ).filter((optOut) => optOut.scope !== 'call');
  if (stops.length) return false;
  if (step === 'first') return true;
  const [timedFrom] = await scope.tx
    .select({ channel: turns.channel })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, anchorTurnId)));
  const channel = timedFrom?.channel;
  if (channel !== 'whatsapp' && channel !== 'sms' && channel !== 'email') return false;
  // The message they are timed from may have gone to another address than theirs (an email in a
  // WhatsApp reply's place keeps the phone's record): the reminder goes where the gate sends it.
  const address = (await addressesOfParty(scope, partyId)).find(
    (a) => a.kind === (channel === 'email' ? 'email' : 'phone_e164'),
  );
  if (!address) return false;
  if (await reminderRefusedOnEnquiry(scope, jobId)) return false;
  const to = { channel, identifierId: address.identifierId };
  const byLine = await reminderOptOutOffered(scope, partyId, to, versionId);
  const byForm = !byLine && (await reminderOfferedOnForm(scope, partyId, to, jobId));
  if (!byLine && !byForm) return false;
  // A form's box is the offer, but the second follow-up's own words carry no refusal yet (HAO-2180).
  if (step === 'second' && !byLine && !SECOND_FOLLOW_UP_WORDS_CARRY_REFUSAL) return false;
  return !(await marketingNeedsConsent(scope)) || (await hasMarketingConsent(scope, partyId));
}

/**
 * Whether the chat was handed back after this schedule's own clock began. A restart's jobs carry
 * `clockFrom`, so a Release before a reminder is due, or a second one after a restart, leaves the
 * older clock stopped: a restart's clock is its release's own time, so only a later release counts.
 * It is read again at the send boundary, so a handback while the words were written wins.
 */
async function handedBackSince(
  scope: BusinessScope,
  conversationId: string,
  payload: QueueWork<'quote.follow_up'>['payload'],
  anchorAt: Date,
): Promise<boolean> {
  const clockStarted = payload.clockFrom ? new Date(payload.clockFrom) : anchorAt;
  const [handedBack] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, conversationId),
        eq(events.type, 'human.released_thread'),
        // The rollback of a send that failed hands nothing back.
        notLike(events.idempotencyKey, 'human.released_thread:undo:%'),
        gt(events.occurredAt, clockStarted),
      ),
    )
    .limit(1);
  return !!handedBack;
}

class FollowUpStoppedError extends Error {
  constructor() {
    super(
      'the customer paid, booked, asked for no more, or had the chat handed back, before the follow-up went',
    );
    this.name = 'FollowUpStoppedError';
  }
}

/**
 * Whether the job has been paid for, booked or closed since the follow-up was found due. The gate
 * runs this in the transaction that records the send, and again in the one that hands the words to
 * the provider. A payment moves the job's stage before the page's paid step is kept, in a
 * transaction of its own, so the stage is read too. The job row is read locked, and the second
 * transaction holds it until the provider has the words: a payment that moves the job either did so
 * before this read, or waits until the follow-up has gone.
 */
async function paidOrBooked(scope: BusinessScope, jobId: string, versionId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job || job.closedAt || !BEFORE_BOOKING.includes(job.stage)) return true;
  return (await quotePageStepsOf(scope, versionId)).names.has('paid');
}

async function recordFollowUp(
  scope: BusinessScope,
  { jobId, versionId, anchorTurnId, step }: QueueWork<'quote.follow_up'>['payload'],
  sent: { turnId: string; channel: 'whatsapp' | 'sms' | 'email' },
  now: Date,
  line?: QuoteFollowUpLine,
  variant?: 'approved' | 'desk_written',
): Promise<void> {
  const [recorded] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.followed_up'),
        eq(events.subjectId, sent.turnId),
      ),
    );
  if (recorded) return;
  // A retry no longer knows which of the first follow-up's lines went: the words are on the turn.
  const said = line ?? (step === 'first' ? await firstLineOf(scope, versionId) : step);
  await appendEvent(scope, {
    type: 'quote.followed_up',
    actor: senderOf(step).approver,
    subjectId: sent.turnId,
    payload: {
      jobId,
      quoteVersionId: versionId,
      anchorTurnId,
      step,
      line: said,
      channel: sent.channel,
      ...(variant ? { variant } : {}),
    },
    idempotencyKey: `quote.followed_up:${sent.turnId}`,
    occurredAt: now,
    jobId,
  });
}

async function firstLineOf(scope: BusinessScope, versionId: string): Promise<QuoteFollowUpLine> {
  return quoteReachOf((await quotePageStepsOf(scope, versionId)).names);
}

/** The customer's latest run of messages, whatever we have said since. */
async function latestFromCustomer(scope: BusinessScope, conversationId: string): Promise<string[]> {
  const rows = await scope.tx
    .select({ direction: turns.direction, body: turns.body })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.conversationId, conversationId)))
    .orderBy(desc(turns.occurredAt), desc(turns.createdAt))
    .limit(50);
  const from = rows.findIndex((row) => row.direction === 'inbound');
  if (from < 0) return [];
  const until = rows.findIndex((row, i) => i > from && row.direction !== 'inbound');
  return rows.slice(from, until < 0 ? undefined : until).map((row) => row.body);
}

/** Whether any quote follow-up, for any of their quotes, has gone to the customer on `now`'s UK day. */
async function followedUpToday(scope: BusinessScope, partyId: string, now: Date): Promise<boolean> {
  const [sent] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.followed_up'),
        eq(conversations.partyId, partyId),
        gte(turns.occurredAt, ukInstant(ukDay(now), '00:00')),
      ),
    )
    .limit(1);
  return !!sent;
}

/**
 * Whether the follow-up may go now. Null when it may not: it is then either queued for its new time
 * or left unsent for good.
 */
async function followUpDue(
  scope: BusinessScope,
  payload: QueueWork<'quote.follow_up'>['payload'],
  now: Date,
  configuredOrigin: string | undefined,
): Promise<Due | null> {
  const { jobId, versionId, anchorTurnId, step } = payload;
  const [anchor] = await scope.tx
    .select({
      conversationId: turns.conversationId,
      channel: turns.channel,
      at: turns.occurredAt,
      partyId: conversations.partyId,
      seq: events.seq,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, anchorTurnId)));
  if (!anchor || (anchor.channel !== 'whatsapp' && anchor.channel !== 'sms' && anchor.channel !== 'email'))
    return null;
  const { partyId, channel } = anchor;
  // The reminder is a WhatsApp marketing template: a text or an email has no approved words for it.
  if (step === 'day_three' && channel !== 'whatsapp') return null;
  if (channel === 'whatsapp') {
    const phone = (await addressesOfParty(scope, partyId)).find((a) => a.kind === 'phone_e164');
    // The gate would send a refused number nothing and leave the follow-up as unsent for Ben.
    if (phone && (await notOnWhatsApp(scope, phone.identifierId))) return null;
  }

  // At most one of each for a version, and no first after the second: it would ask whether the quote
  // came through after we have said it is still there.
  const sent = await quoteFollowUpsSent(scope, jobId, versionId);
  if (sent.has(step) || (step === 'first' && sent.has('second'))) return null;

  const [job] = await scope.tx
    .select({ closedAt: jobs.closedAt, customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt || job.customerPartyId !== partyId) return null;
  const quote = await quoteLinkStandingOf(scope, jobId, now);
  // The day-3 words promise no price, so a lapsed hold does not stop them: the link offers a refresh.
  const stands = quote.standing === 'open' || (step === 'day_three' && quote.standing === 'expired');
  if (!stands || quote.versionId !== versionId) return null;
  // The quote on the link can still be booked, but a change they asked for waits for a person.
  if (await waitingRevision(scope, jobId)) return null;
  const page = await quotePageStepsOf(scope, versionId);
  if (page.names.has('paid')) return null;

  if (await customerWroteAfter(scope, partyId, anchor)) return null;
  // A chat handed back after this schedule's own clock began is timed again from that handback.
  if (await handedBackSince(scope, anchor.conversationId, payload, anchor.at)) return null;

  if (!(await mayStillSend(scope, partyId, { step, anchorTurnId, versionId, jobId }))) return null;
  const conversation = await conversationOf(scope, partyId);
  if (conversation?.control === 'human' || conversation?.humanHoldsThread) return null;
  // The gate's own reading of a handyman holding the thread, so a quote given back to the desk is followed up.
  if (
    conversation?.control === 'handyman' &&
    (await liveJobsOf(scope, partyId)).some((live) => live.jobId === jobId)
  )
    return null;
  const cases = (
    await scope.tx
      .select({ record: caseFiles.record })
      .from(caseFiles)
      .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)))
  ).map((row) => upgradeCaseFile(row.record as unknown as CaseFile));
  // A held message is a person's to answer: nothing goes over the top of it.
  if (cases.some((file) => file.held.some((item) => !file.releases.some((r) => r.itemId === item.id))))
    return null;
  // Newest first, as the thread reads; the writer is given them the other way round.
  const theirWords = await latestFromCustomer(scope, anchor.conversationId);
  if (putsOff(theirWords, cases[0]?.job.type)) return null;

  const windowEndsAt = channel === 'whatsapp' ? await customerWhatsappWindowEnds(scope, partyId) : null;
  const again = async (runAt: Date, deferred: boolean, movedTo = payload.movedTo) => {
    await enqueueJob(
      scope,
      {
        type: 'quote.follow_up',
        payload: {
          jobId,
          versionId,
          anchorTurnId,
          step,
          ...(deferred ? { deferred: true as const } : {}),
          ...(movedTo ? { movedTo } : {}),
          ...(payload.clockFrom ? { clockFrom: payload.clockFrom } : {}),
        },
        dedupeKey: `${sendKey(payload)}:${runAt.toISOString()}${deferred ? ':deferred' : ''}`,
        runAt,
      },
      now,
    );
    return null;
  };

  // After a chat staff held went back, the wait counts from then, so a long hold cannot make a reminder late before it starts.
  const clockAt = payload.clockFrom ? new Date(payload.clockFrom) : anchor.at;
  const urgency = urgencyOfCases(cases);
  let at: Date | null;
  if (step === 'first') at = firstFollowUpDue(clockAt, page.lastAt, urgency, windowEndsAt);
  else if (step === 'second') {
    const first = firstFollowUpDue(clockAt, page.lastAt, urgency, windowEndsAt);
    // When the first went, or when it is still to go; one that never went holds nothing back.
    at = secondFollowUpDue(
      clockAt,
      sent.get('first')?.at ?? (first.getTime() >= now.getTime() ? first : null),
      windowEndsAt,
    );
  } else at = dayThreeFollowUpDue(clockAt);
  if (!at) return null;
  if (now.getTime() < at.getTime()) return again(at, !!payload.deferred);
  if (step === 'day_three') {
    // The reminder is for day 3: one that missed it does not go later.
    if (ukDay(now) !== ukDay(at) || now.getTime() >= ukInstant(ukDay(at), '20:00').getTime()) return null;
  } else {
    // Lateness runs from the morning it was moved to, so a night's wait does not drop it.
    const expected = Math.max(at.getTime(), payload.movedTo ? Date.parse(payload.movedTo) : 0);
    if (now.getTime() - expected > FOLLOW_UP_LATE_LIMIT_MS) return null;
    const open = nextSociable(now);
    if (open.getTime() !== now.getTime()) return again(open, !!payload.deferred, open.toISOString());
  }
  // The captain found some follow-ups repetitive and annoying (6 Dec 2026), so no customer has two on
  // one day: the later one is dropped, not moved.
  if (await followedUpToday(scope, partyId, now)) return null;

  const [fromUs] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(conversations.partyId, partyId),
        eq(turns.direction, 'outbound'),
        notInArray(turns.status, ['failed']),
        gt(turns.occurredAt, new Date(now.getTime() - RECENT_MESSAGE_FROM_US_MS)),
      ),
    )
    .limit(1);
  const onThePage = !!page.lastAt && now.getTime() - page.lastAt.getTime() < RECENT_PAGE_STEP_MS;
  if (!payload.deferred && (fromUs || onThePage))
    return again(new Date(now.getTime() + FOLLOW_UP_DEFERRAL_MS), true);

  // Free text on WhatsApp needs the margin left in the window; the template needs no window.
  if (
    step !== 'day_three' &&
    channel === 'whatsapp' &&
    (!windowEndsAt || windowEndsAt.getTime() - now.getTime() < FOLLOW_UP_WINDOW_MARGIN_MS)
  )
    return null;

  const link = await findQuoteLinkForJob(scope, jobId);
  const origin = await publicSiteOriginOf(scope, configuredOrigin);
  if (!link || !origin) return null;
  const address = quoteLink(link.token, origin);
  const [customer] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  const firstName = greetingFirstName(customer?.name ?? '');
  const preparedThrough = await customerInputSequence(scope, partyId);
  if (step === 'day_three') {
    const template = { id: QUOTE_REMINDER_TEMPLATE, variables: { '1': firstName ?? '', '2': address } };
    // Until the approved template is configured there is nothing to send: the words never go as text.
    if (!(await resolveApprovedTemplate(scope, template, partyId))) return null;
    return {
      partyId,
      conversationId: anchor.conversationId,
      anchorAt: anchor.at,
      channel,
      line: 'day_three',
      message: { body: '', template, preparedThrough },
    };
  }
  let line: QuoteFollowUpLine = step === 'first' ? await firstLineOf(scope, versionId) : 'second';
  // The customer has opened the quote and not booked: from the call threshold, one who has not
  // spoken to us is offered a call, once, in place of the plain offer of help.
  if (step === 'first' && line !== 'unopened') {
    const version = await loadQuoteVersion(scope, versionId);
    if (
      version &&
      (await followUpOffersCall(scope, {
        partyId,
        totalPence: (await shownPrice(scope, version)).totalPence,
        declinedCall: cases.some((file) => file.callOffer?.state === 'declined'),
      }))
    )
      line = 'call';
  }
  const byText = channel === 'sms';
  // A stated cue the quote message has not said, on the first reminder only (a text keeps the fixed words).
  const cue =
    step === 'first' && !cases.some(inStandardVersion) && channel !== 'sms'
      ? await unsaidCue(scope, versionId, anchor.conversationId)
      : undefined;
  return {
    partyId,
    conversationId: anchor.conversationId,
    anchorAt: anchor.at,
    channel,
    line,
    message: {
      body: quoteFollowUpWords(line as Exclude<QuoteFollowUpLine, 'day_three'>, {
        firstName,
        link: address,
        morning: ukParts(now).hour < 12,
        byText,
      }),
      ...(channel === 'email' ? { subject: 'Your quote' } : {}),
      preparedThrough,
    },
    // A customer in the standard version gets the founder's fixed words, not words written from theirs.
    ...(cases.some(inStandardVersion)
      ? {}
      : {
          write: {
            line: line as Exclude<QuoteFollowUpLine, 'day_three'>,
            firstName,
            urgency,
            theirWords: [...theirWords].reverse(),
            link: address,
            byText,
            ...(cue ? { cue } : {}),
          },
        }),
  };
}

/**
 * The first cue the customer's quote page answers that no message of ours in this chat has said yet.
 * The quote message says the lead cue as written (`CUE_LINES`), so seeing those words in a sent
 * message is how a cue counts as said: once in chat, never again.
 */
async function unsaidCue(
  scope: BusinessScope,
  versionId: string,
  conversationId: string,
): Promise<CueKey | undefined> {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version) return undefined;
  const cues = await cueKeysOfVersion(scope, version);
  if (!cues.length) return undefined;
  const sent = await scope.tx
    .select({ body: turns.body })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'outbound'),
        notInArray(turns.status, ['failed']),
      ),
    );
  const plain = (text: string) => text.replace(/['\u2019]/g, "'");
  const said = sent.map((row) => plain(row.body ?? ''));
  return cues.find((key) => !said.some((body) => body.includes(plain(CUE_LINES[key].message))));
}
