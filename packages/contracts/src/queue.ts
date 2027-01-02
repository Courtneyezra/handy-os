import { z } from 'zod';
import { LANDLORD_PLAN_NOTICES } from './landlord-plan';
import { LANDLORD_REMINDER_STEPS } from './tenant-repair';
import {
  CALL_ALERT_KINDS,
  DIARY_SLOTS,
  HOME_PAPER_NOTICES,
  PICKS_ALERT_KINDS,
  PICKS_CUSTOMER_NOTICE_KINDS,
  QUOTE_FOLLOW_UP_STEPS,
} from './vocabulary';

/**
 * The work the queue can carry: closed, like the event vocabulary.
 *
 * A queue job is something to do later or apart from the request that asked for it: a clock running
 * out, a message to hand to a channel. It is enqueued in the same transaction as the state change
 * that caused it (`enqueueJob` in @handy-os/db), and only apps/worker runs it. It is delivered at
 * least once, so every handler is safe to run twice.
 *
 * A payload carries ids and state, never contact details or words a person wrote: the handler reads
 * the rows the ids point at, inside the business the job belongs to.
 */
export const QUOTE_AVAILABILITY_NOTICES = ['no_handyman', 'no_day', 'day_open', 'tenant_days'] as const;
export type QuoteAvailabilityNotice = (typeof QUOTE_AVAILABILITY_NOTICES)[number];

export interface QueueJobDefinition {
  readonly payload: z.ZodType;
  /**
   * How many times a job of this type is tried before it is dead and on the console's dead-letter
   * list (TECHNICAL-DECISIONS.md 3). Absent, `DEFAULT_QUEUE_MAX_ATTEMPTS`. A caller may still give a
   * job of its own a different number.
   */
  readonly maxAttempts?: number;
}

/** The attempts a job gets unless its type or its caller says otherwise. */
export const DEFAULT_QUEUE_MAX_ATTEMPTS = 8;

const id = z.uuid();

/** How long after paying a customer with no full address on their job is sent the message about it. */
export const SERVICE_ADDRESS_ASK_AFTER_MS = 2 * 60 * 60_000;

/**
 * Days after the balance invoice is presented. 7, 14 and 21 are the three reminders the customer
 * is sent (rulings 213 and 214). 30 tells the operator and sends nothing: the old cadence's last
 * step, kept as this one list.
 */
const reminderStep = z.union([z.literal(7), z.literal(14), z.literal(21), z.literal(30)]);

export const INVOICE_REMINDER_STEPS = [7, 14, 21, 30] as const satisfies readonly z.infer<
  typeof reminderStep
>[];
export type InvoiceReminderStep = (typeof INVOICE_REMINDER_STEPS)[number];

/** The list and the payload schema are the same set of days. */
type ReminderStepsMatch = [InvoiceReminderStep] extends [z.infer<typeof reminderStep>]
  ? [z.infer<typeof reminderStep>] extends [InvoiceReminderStep]
    ? true
    : never
  : never;
void (true satisfies ReminderStepsMatch);

/** What a `handyman.notify` can tell him. */
export const HANDYMAN_NOTIFY_KINDS = [
  'quote_to_approve',
  'job_change',
  // A night make-safe visit offered to the handyman on call: the address comes only once he accepts.
  'night_visit',
  'date_change',
  'booked',
  // The earlier time he offered a flexible customer: they took it, they did not, or the ask never went.
  'gap_booked',
  'gap_kept',
  'gap_unsent',
  'customer_message',
  'office_took_call',
  'customer_rang',
  'open_days',
  'message_waiting',
  'quote_waiting',
  'review_waiting',
  'completion_returned',
  'message_filed',
  'day_move_sent',
  /** Extra work his customer accepted was given a later visit of its own. */
  'extra_visit_booked',
  /** The customer agreed more or different work with no later visit of its own. */
  'work_changed',
  /** A customer complained about the work he did: her words are on his job thread (the founder, 26 Nov 2026). */
  'complaint',
  /** The desk cancelled a job he held before the work started: his day is free. He no longer holds it. */
  'job_cancelled',
] as const;
export type HandymanNotifyKind = (typeof HANDYMAN_NOTIFY_KINDS)[number];

/**
 * The cards a handyman is given first with no timer of their own to come back on: their backstop is
 * `handyman.backstop`. The others come back on their own clock (the stall watch, `quote.wait_alert`,
 * `assignment.review`).
 */
export const HANDYMAN_BACKSTOP_REASONS = ['completion_validation_failed', 'masked_job_unclear'] as const;
export type HandymanBackstopReason = (typeof HANDYMAN_BACKSTOP_REASONS)[number];

/**
 * How long a problem on a job a handyman holds is his before Ben has the card: two working hours
 * from the nudge that first told him (ruling 248, the founder's decision of 18 Nov 2026).
 */
export const HANDYMAN_FIRST_MINUTES = 120;

export const QUEUE_REGISTRY = {
  'case.released': { payload: z.strictObject({ caseFileId: id, itemId: z.string().min(1) }) },
  /** A turn held because the model could not answer, run again by itself a few minutes later (desk/model-retry.ts). */
  'case.model_retry': { payload: z.strictObject({ caseFileId: id, itemId: z.string().min(1) }) },
  /**
   * A customer has waited on a chat staff hold (or staff handed it back): the chat goes back to the
   * AI, which answers them (desk/staff-return.ts). `turnId` is the customer message that waited.
   */
  'case.staff_return': {
    payload: z.strictObject({
      /** The case the message sat on when queued; absent when the router had not placed it yet. */
      caseFileId: id.optional(),
      /** The chat: names it when no case did (`caseFileId` or this is always set). */
      conversationId: id.optional(),
      turnId: z.string().min(1),
      holdId: id,
      /** Queued by a person's Release (not the clock): it runs only once that release has happened. */
      released: z.literal(true).optional(),
      /** When the release happened: the return and its reminders are dated from it, not from when the job ran. */
      releasedAt: z.string().datetime().optional(),
      /** The messages that one handback owes an answer; a later look at it is confined to these, so a message written after the release is never swept in. */
      turnIds: z.array(z.string().min(1)).optional(),
    }),
  },
  /** The price draft of a ready case the model did not write, run again by itself the same way. */
  'case.draft_retry': { payload: z.strictObject({ caseFileId: id, itemId: z.string().min(1) }) },
  /** Take in again a message whose intake failed. Dead after five tries, which cards Ben. */
  'inbound.message.retry': { payload: z.strictObject({ receiptId: id }), maxAttempts: 5 },
  /**
   * A customer's turn the system is still retrying, or gave up on: the customer gets the signed
   * holding line once and engineering is paged, while Ben is carded only once the retries are spent
   * (answer 288 (5), revisiting 170).
   */
  'desk.holding_line': {
    payload: z.strictObject({ turnId: id, failure: z.enum(['model_failure', 'inbound_exhausted']) }),
  },
  /**
   * An inbound turn whose handling ran out of attempts: Ben's card, two hours on, only if the customer
   * has still had no reply (answer 288 (5), ruling 248's two hours).
   */
  /**
   * A send whose outcome the provider did not give: Ben's card only if no delivery receipt has
   * settled it by now (the founder's decision of 18 Nov 2026).
   */
  'desk.delivery_unknown_due': { payload: z.strictObject({ turnId: id }) },
  'desk.inbound_recovery_due': {
    payload: z.strictObject({
      turnId: id,
      attempts: z.number().int().min(1),
      failureCode: z.string().min(1).max(80),
    }),
  },
  'lead.nudges.start': {
    payload: z.strictObject({
      caseFileId: id,
      fromTurnId: id,
      afterNudge: z.number().int().min(1).max(5).optional(),
      /** The approved reply answers what the customer asked, so the quote's follow-ups run from it. */
      answers: z.literal(true).optional(),
      /** The customer messages the approved reply was drafted for: the pickup that returned it dates the reminders' clock. */
      sourceTurnIds: z.array(id).optional(),
    }),
  },
  'communication.confirm_preference': {
    payload: z.strictObject({
      consentId: id,
      turnId: id,
      contactRevision: z.string(),
      jobId: id.nullable(),
      scopeVersion: z.number().int().nullable(),
    }),
  },
  /**
   * The customer wrote again after a stop: the one question whether they want to keep hearing from
   * us, asked once per stop (ruling 277). `turnId` is the message that prompted it.
   */
  'communication.stop_resume_check': { payload: z.strictObject({ consentId: id, turnId: id }) },
  /**
   * Two hours after the greeting line answered a bare hello on WhatsApp: if nothing has been said
   * since, the one follow-up goes, inside the 24-hour window (ruling 281). `turnId` is the hello.
   */
  'greeting.follow_up': { payload: z.strictObject({ turnId: id }) },
  /** Ben marked the case scoped: the lead agent's turn runs on it, so the gate passes and the draft starts. */
  'case.scoped': { payload: z.strictObject({ caseFileId: id }) },
  /** Unreviewed customer media reached its deadline: escalate to the founder. */
  'media.review_due': { payload: z.strictObject({ caseFileId: id, itemId: z.string().min(1) }) },
  /** A callback the customer booked is due: Ben is rung, or told on his desk where he cannot be. */
  'call.remind': { payload: z.strictObject({ exceptionId: id }) },
  /** The customer did not answer Ben's call for that callback: a minute later he is rung for it once more. */
  'call.follow_up': { payload: z.strictObject({ exceptionId: id }) },
  /** Ben missed a call-first bridge: he is rung once more, then the customer picks a time (ruling 250). */
  'call.ben_missed': { payload: z.strictObject({ bridgeId: id }) },
  /**
   * Two working hours after a call to the business went unanswered and a text could go to the caller:
   * Ben's "Call back now." card only if they have neither written nor been connected since.
   */
  'call.missed_check': { payload: z.strictObject({ bridgeId: id }) },
  /**
   * A call the office should know about now, told by a push alert to Ben and the founder in place of
   * a whisper (the founder, 23 Nov 2026): the office leg has started ringing, a handyman missed his
   * customer's call, or a caller rang while the office was on another call. Ids and a kind only; the
   * words are built when it is sent.
   */
  'call.alert': {
    payload: z.strictObject({
      bridgeId: id,
      kind: z.enum(CALL_ALERT_KINDS),
      /** A heads-up is sent again each time it steps back for a live call: this is which try. */
      attempt: z.number().int().min(0).max(100).optional(),
    }),
  },
  /**
   * A call the system places waits for the office's Ready (the Pushover heads-up acknowledged, or the
   * desk's Ring me now). This reads the heads-up's receipts every few seconds and, once nobody has
   * tapped Ready for the heads-up's length, makes the call a miss. `round` numbers the reads;
   * receipts are Pushover's opaque ids for the heads-up.
   */
  'call.ready_check': {
    payload: z.strictObject({
      bridgeId: id,
      receipts: z.array(z.string().regex(/^[A-Za-z0-9]{1,64}$/)).max(10),
      round: z.number().int().min(0).max(2000),
      /** Which heads-up of the call this reads (0 is the first). */
      attempt: z.number().int().min(0).max(100).optional(),
      /** When the heads-up's wait ends, an ISO time. */
      until: z.string().datetime(),
    }),
  },
  /**
   * The one claim to ring the office for a waiting call: whichever of Ready, Ring me now, an unsent
   * heads-up or the end of the wait enqueues it first (its dedupe key is the bridge) decides whether
   * the phone rings or the call is a miss.
   */
  'call.ring': {
    payload: z.strictObject({
      bridgeId: id,
      via: z.enum(['ready', 'button', 'direct', 'expired', 'back']),
      /** Which heads-up of the call this decides (0 is the first). Absent for the end of the line's wait. */
      attempt: z.number().int().min(0).max(100).optional(),
    }),
  },
  /**
   * A call we place waits its turn in the office's one line: oldest first, and never ahead of a live
   * call. This asks every few seconds whether it is at the front and the line is free, and then sends
   * its heads-up. When the line's wait (`call.line_wait_minutes`) ends it is a miss.
   */
  'call.line_check': {
    payload: z.strictObject({
      bridgeId: id,
      round: z.number().int().min(0).max(2000),
      attempt: z.number().int().min(0).max(100),
    }),
  },
  /** A call has waited in line for two minutes: the customer gets one line saying so. */
  'call.line_notice': { payload: z.strictObject({ bridgeId: id }) },
  'call.recording.store': { payload: z.strictObject({ documentId: id }) },
  /** A call turn's transcript is stored: write its short summary. Dead after three tries, and the call reads without one. */
  'call.summarise': { payload: z.strictObject({ turnId: id }), maxAttempts: 3 },
  /**
   * The customer was told their price is on its way from a handyman (`turnId` is that wait message):
   * if no quote has gone when this falls due, they get the one fixed update. Never after the quote,
   * a hold for Ben, an opt-out or the job closing.
   */
  'quote.wait_update': { payload: z.strictObject({ jobId: id, versionId: id, turnId: id }) },
  /** The same wait, later: with still no quote sent, Ben has a card naming the job and how long they have waited. */
  'quote.wait_alert': { payload: z.strictObject({ jobId: id, versionId: id, turnId: id }) },
  /**
   * The customer is told once for the version: that no handyman fits its standing draft yet, that
   * its sent quote has no free day, or that a day has opened since. A tenant is asked once for the
   * days they are in, where their landlord's approved price waits on them.
   */
  'quote.tell_availability': {
    payload: z.strictObject({ jobId: id, versionId: id, about: z.enum(QUOTE_AVAILABILITY_NOTICES) }),
  },
  /** Regenerate Flex suggestions after the quote's assignee changes. */
  'quote.refresh_flex': { payload: z.strictObject({ versionId: id }) },
  /** Revalidate inherited Flex days against the planner after an edit or reissue. */
  'quote.flex_refresh': { payload: z.strictObject({ versionId: id }) },
  /**
   * A sent quote's Flex and Relax days have gone stale (first opened, or none still in reach):
   * suggest fresh ones from the handyman's diary. Only in-flight renewals are deduplicated.
   */
  'quote.flex_renew': { payload: z.strictObject({ versionId: id }) },
  /** The handyman answered the draft's open questions: the quote agent redrafts from his answer (WP5). */
  'quote.redraft': { payload: z.strictObject({ jobId: id, versionId: id }) },
  /**
   * A person asked for the quote draft of a customer an earlier fault left waiting to be started
   * again (`restartQuoteDraft`). It costs a model request or two, so it is tried twice at most.
   */
  'quote.restart': { payload: z.strictObject({ jobId: id }), maxAttempts: 2 },
  /**
   * A handyman has taken the job, by claiming it, being picked, or Ben placing it with him: tell the customer
   * his first name, once for the assignment (ruling 276).
   */
  'customer.handyman_assigned': { payload: z.strictObject({ assignmentId: id }) },
  /**
   * A text to a handyman's masked number (PRD requirement 18). From a customer of his live job:
   * tell him, with a link to the job's messages in his app, never her words or her number. From his
   * own phone: tell him once, from the same number, that texts reach customers only from the app.
   */
  'masked.relay': { payload: z.strictObject({ turnId: id }) },
  /**
   * A WhatsApp message that is a landlord's join message: confirm the number where its code is live,
   * and reply with the link, or say the code no longer works. The desk never reads it.
   */
  'landlord.join': { payload: z.strictObject({ turnId: id }) },
  /**
   * A job's masked session opened for a new lead (the assignment) after another handyman had it:
   * tell the customer, once, from his number, who has the job now and that he will be in touch.
   */
  'masked.reassigned': { payload: z.strictObject({ assignmentId: id }) },
  /**
   * A card that blocks a customer has waited on the desk: tell Ben (`approver`), or after longer the
   * owner (`owner`), once, with a link to the desk (`sendWaitingNotice` in @handy-os/comms). Nothing
   * is sent once the card is closed.
   */
  'desk.waiting_notice': {
    payload: z.strictObject({ exceptionId: id, step: z.enum(['approver', 'owner']) }),
  },
  /**
   * Handy prices extra work a handyman showed: the video and photos are read, the quote agent drafts
   * what is added, changed or taken off and the price writer stores it. `round` moves on with each
   * correction and with his answers to Handy's questions; an older round does nothing.
   */
  'extra.price': {
    payload: z.strictObject({ extraWorkId: id, round: z.number().int().min(0) }),
    maxAttempts: 3,
  },
  /** Read a room's clip from a home visit and draft the room's state, note, file items and upkeep. */
  'home_visit.room_read': {
    payload: z.strictObject({ checkId: id, videoId: id }),
    maxAttempts: 3,
  },
  /** A finished home visit found something that needs more than it includes: open the repair and price it. */
  'home_visit.finding': { payload: z.strictObject({ checkId: id }), maxAttempts: 3 },
  /** A wish or a sorted issue whose fix did not hold became a repair: price it for the landlord. */
  'home_issue.price': { payload: z.strictObject({ issueId: id }), maxAttempts: 3 },
  /** A tenant's wish was put on a visit or done: tell the tenant who asked for it. */
  'home_issue.tenant_notice': {
    payload: z.strictObject({ issueId: id, what: z.enum(['planned', 'done']) }),
    maxAttempts: 3,
  },
  /**
   * The handyman is running late and a home visit today is reached: each tenant is texted the new
   * arrival time, or that it may not fit, when Ben has a card too. As `booking.late_notice`, nothing
   * is sent once he has made a later report that day, or has started the visit.
   */
  'home_visit.late_notice': {
    payload: z.strictObject({
      visitId: id,
      handymanPartyId: id,
      day: z.iso.date(),
      round: z.number().int().min(1),
      lateMinutes: z.number().int().min(1),
      shiftMinutes: z.number().int().min(0),
      fits: z.boolean(),
    }),
  },
  /** Text the landlord a finished home visit's report. */
  'home_visit.report': { payload: z.strictObject({ visitId: id }) },
  /** A tenant who was told of a visit's day is told it is off. */
  'home_visit.called_off': {
    payload: z.strictObject({ visitId: id, tenancyId: id, day: z.iso.date(), bookingNo: z.number().int() }),
  },
  /** `FOUND_WORK_PRICE_WAIT_MS` after Handy was asked to price it: with no price yet, the operator is. */
  'extra.chase': {
    payload: z.strictObject({ extraWorkId: id, round: z.number().int().min(0) }),
  },
  /** Message the operator at once about extra work waiting on them: the approver's waiting notice. */
  'extra.alert': {
    payload: z.strictObject({ exceptionId: id }),
  },
  /**
   * Tell the handyman that a job of his has changed, that a customer has booked and paid for one, or (`open_days`) that a job is waiting until he opens his working
   * days. The handler reads the rows and sends through the outbound gate; the payload
   * is ids only, never a price or an address.
   *
   * The handyman-first nudges (the founder's decision of 18 Nov 2026) go the same way: his customer is still waiting on his
   * reply (`message_waiting`), a job he accepted still waits for his
   * review (`review_waiting`), his completion came back with what is missing (`completion_returned`),
   * a text to his number was put on the newest of two jobs (`message_filed`), his customer was
   * sent the link to choose another day (`day_move_sent`), and extra work they accepted was given a
   * later visit (`extra_visit_booked`) or, with no visit of its own, changed the job (`work_changed`).
   *
   * His customer rang and did not reach him, because he did not take the call or was on another
   * (`customer_rang`, the founder, 24 Nov 2026): the call is his to return, and nobody else's.
   *
   * `quote_to_approve` and `quote_waiting` are retired: handymen price no quote. They stay in the
   * vocabulary for work already queued, which is skipped unsent.
   */
  'handyman.notify': {
    payload: z.strictObject({
      jobId: id,
      contractorPartyId: id,
      kind: z.enum(HANDYMAN_NOTIFY_KINDS),
      subjectId: id,
      /**
       * `completion`: a `complaint` Ben passed on from the completion check, so the customer's words
       * are on the job. `check_photos`: a `booked` job sold on an unsure scope, whose handyman
       * checks the work, against the customer's photos where there are any.
       */
      about: z.enum(['completion', 'check_photos']).optional(),
      /** A night visit's offer: how long he has to answer, in minutes. */
      answerWithinMinutes: z.number().int().positive().optional(),
      /** A night visit's repeat of the same ask: which one, so each is its own message at the gate. */
      round: z.number().int().nonnegative().optional(),
    }),
  },
  /**
   * A problem handed to the handyman first (the founder's decision of 18 Nov 2026) has had its two working hours
   * (`HANDYMAN_FIRST_MINUTES`, ruling 248): if it still stands, Ben has the card. `subjectId` is the
   * completion for `completion_validation_failed`, the customer's text for `masked_job_unclear`.
   */
  'handyman.backstop': {
    payload: z.strictObject({ jobId: id, reason: z.enum(HANDYMAN_BACKSTOP_REASONS), subjectId: id }),
  },
  /**
   * A booked date that cannot stand (`date_clash`: his diary shut the day; `subjectId` the booking)
   * or a customer asking to move it (`booking_change`; `subjectId` her message): the customer is sent
   * the link to her quote page's date picker and the handyman is told (ruling 252, the founder's decision of 18 Nov 2026).
   * Ben has the card only when no link can be made or it cannot be sent.
   */
  'booking.day_move': {
    payload: z.strictObject({ jobId: id, reason: z.enum(['date_clash', 'booking_change']), subjectId: id }),
  },
  /**
   * The handyman has waited at the door for the customer's early-start yes
   * (`EARLY_START_DOOR_WAIT_MINUTES`): if it still has not come and he has not started, Ben has the
   * card to move the visit past the 14 days or cancel it.
   */
  'job.early_start_door_wait': { payload: z.strictObject({ jobId: id, bookingId: id }) },
  /**
   * His handyman is running late: the customer of `jobId` is told the new arrival time or, where the
   * visit no longer fits his hours, is sent the date picker with no fee. `shiftMinutes` is how far
   * the arrival window they were sold moves. Nothing is sent once he has made a later report that
   * day, or has arrived.
   */
  'booking.late_notice': {
    payload: z.strictObject({
      jobId: id,
      bookingId: id,
      handymanPartyId: id,
      day: z.iso.date(),
      round: z.number().int().min(1),
      lateMinutes: z.number().int().min(1),
      shiftMinutes: z.number().int().min(0),
      fits: z.boolean(),
    }),
  },
  /**
   * An approved quote's link, sent again until it has gone. Queued beside the first try, a little
   * later, so a link that did not go (a provider down, a process that died mid-send) is retried, and
   * for the moment a price that sends itself has waited its few minutes (`quoting.send_wait`). It
   * does nothing once the link has gone, the version no longer stands, or the gate refused it.
   * `again` marks the retry of a send a person asked for again, which passes earlier refusals.
   */
  'quote.send_link': {
    payload: z.strictObject({ jobId: id, quoteId: id, versionId: id, again: z.literal(true).optional() }),
  },
  /**
   * One follow-up to a customer who has a quote link and has not booked. `anchorTurnId` is the
   * message it is timed from: the quote link, or the desk's latest answer to them since. The handler
   * repeats every check when it runs, queues itself again for a later time, or sends nothing.
   * `deferred` marks that its one 30-minute wait, for a customer busy with us, has been used.
   */
  'quote.follow_up': {
    payload: z.strictObject({
      jobId: id,
      versionId: id,
      anchorTurnId: id,
      step: z.enum(QUOTE_FOLLOW_UP_STEPS),
      deferred: z.literal(true).optional(),
      /** The morning a send due out of hours was moved to. */
      movedTo: z.iso.datetime().optional(),
      /** A chat staff held went back to the AI at this time: the reminders count from here, not from the old message. */
      clockFrom: z.iso.datetime().optional(),
    }),
  },
  /**
   * Remind a landlord who has not answered the price of a repair their tenant reported
   * (apps/worker `landlord-reminder.ts`). Every check is made as it runs.
   */
  'landlord.price_reminder': {
    payload: z.strictObject({
      jobId: id,
      versionId: id,
      sentAt: z.iso.datetime(),
      step: z.enum(LANDLORD_REMINDER_STEPS),
    }),
  },
  /**
   * Tell a landlord their tenant has reported an emergency (apps/worker `landlord-reminder.ts`).
   * `turnId` is the message that reported it.
   */
  'landlord.emergency_notice': { payload: z.strictObject({ turnId: id }) },
  /** Tell a landlord the repair their tenant reported is finished (orchestration `landlord-notice.ts`). */
  'landlord.finished_notice': { payload: z.strictObject({ jobId: id }) },
  /** Tell a landlord something about their plan (orchestration `landlord-notice.ts`). */
  'landlord_plan.notice': {
    /** `key` names the occasion, so each is told once. */
    payload: z.strictObject({ planId: id, notice: z.enum(LANDLORD_PLAN_NOTICES), key: z.string().min(1) }),
  },
  /** Tell a landlord about one of their home's papers: it runs out soon, or was kept and its entry needs updating. */
  'home_paper.notice': {
    payload: z.strictObject({ paperId: id, notice: z.enum(HOME_PAPER_NOTICES) }),
  },
  /** Ask a handyman for his new Gas Safe card before an end date on it (orchestration `gas-card.ts`). */
  'gas_card.renewal': { payload: z.strictObject({ cardId: id, endsOn: z.iso.date() }) },
  /**
   * A handyman the team skill asked for a paper wrote back with photos: they are read, and a renewed
   * insurance certificate taken onto his file (worker `team-paper.ts`). A photo that was read is never
   * read twice, so a retry costs nothing.
   */
  'team.paper_returned': { payload: z.strictObject({ turnId: id }), maxAttempts: 3 },
  /** Book a tenant's repair within its landlord's limit (orchestration `landlord-booking.ts`). */
  'landlord_plan.auto_book': { payload: z.strictObject({ jobId: id, versionId: id }) },
  /** A night make-safe offer's ten minutes ran out, or its alert is due again (orchestration `night-make-safe.ts`). */
  'night_visit.tick': { payload: z.strictObject({ visitId: id, offeredTo: id }) },
  /** A night visit's handyman filed a video of what is left to fix: Handy prices it on the repair (worker `night-visit-rest.ts`). */
  'night_visit.price_rest': { payload: z.strictObject({ visitId: id }), maxAttempts: 3 },
  /** Tell the tenant and the landlord who is coming to make the home safe, and when. */
  'night_visit.told': { payload: z.strictObject({ visitId: id, phase: z.enum(['accepted', 'safe']) }) },
  /** Push Ben: nobody on call took a night make-safe visit. */
  'night_visit.alert_ben': { payload: z.strictObject({ visitId: id }) },
  /** Give the landlord back a night visit's charge that bought nothing (orchestration `night-make-safe.ts`). */
  'night_visit.refund_charge': { payload: z.strictObject({ checkoutId: id }) },
  /** Tell a landlord a repair was booked within their limit and its deposit taken. */
  'landlord_plan.booked_notice': {
    payload: z.strictObject({ jobId: id, depositPence: z.number().int().positive() }),
  },
  /**
   * The customer's "you're booked" message, sent until it has gone. Queued with the booking; after a
   * payment on the quote page it falls due a little later than the first try made there, and does
   * nothing once that has gone.
   */
  'booking.confirm_notice': { payload: z.strictObject({ bookingId: id, moveId: id.optional() }) },
  /**
   * Whether the job's lead stands alone on a one-day visit the customer bought as Let us pick, and so is
   * granted the lone-visit floor (HAO-876 Part 2). Queued in the transaction of each booking event that can
   * change it; a no-op while `routing.lone_visit_charge` is off.
   */
  'lone_pay.recheck': { payload: z.strictObject({ jobId: id }) },
  /**
   * The customer's word that the desk cancelled their job, sent until it has gone: queued with the
   * cancel and due a little after the desk's own first try, sending nothing that try sent. What the
   * cancel gave up and what it refunds are kept here as they stood, since the cancel changed both.
   */
  'job.cancelled_notice': {
    payload: z.strictObject({
      jobId: id,
      refundPence: z.number().int().nonnegative(),
      /** Earlier refunds gave some of it back: the refund is the rest of what was paid. */
      refundedBefore: z.boolean(),
      booked: z.strictObject({ days: z.array(z.iso.date()).min(1), slot: z.enum(DIARY_SLOTS) }).nullable(),
    }),
  },
  /** The tenant's link to pick their day, after their landlord paid and left it to them. Sent once. */
  'tenant_picks.link_notice': { payload: z.strictObject({ jobId: id }) },
  /** The days a tenant may pick have passed: the day we named stands and the booking is no longer asked to move. */
  'tenant_picks.window_end': { payload: z.strictObject({ jobId: id }) },
  /**
   * The one message to a customer who paid with no full address on their job, with their booking
   * link. Queued by the payment, due `SERVICE_ADDRESS_ASK_AFTER_MS` later and moved into contact
   * hours. Nothing is sent once the address is saved or the job has ended.
   */
  'booking.address_ask': { payload: z.strictObject({ jobId: id, checkoutId: id }) },
  /**
   * Watches a paid job that has no full address, from its payment until it has one or ends: Ben has
   * the card the day before the visit, or at once on Priority. `raised` says the card has gone up, so
   * a card he closed is not raised again, and one still open is cleared once the address arrives.
   */
  'booking.address_check': {
    payload: z.strictObject({ jobId: id, checkoutId: id, raised: z.literal(true).optional() }),
  },
  /**
   * A paid job left with no day (rule B15): the booking skill's ask for her to pick one. `visit` is the
   * booking whose day she lost (`visitOf`), so work for one lost day never speaks for a later one. Its
   * handler sends nothing: a job still waiting on that lost day is Ben's `paid_without_date` card.
   */
  'booking.paid_day_ask': { payload: z.strictObject({ jobId: id, visit: z.string().min(1).max(64) }) },
  /** A day after that ask: a job still waiting on the same lost day is Ben's card. */
  'booking.paid_day_fallback': { payload: z.strictObject({ jobId: id, visit: z.string().min(1).max(64) }) },
  /**
   * The evening's reminders for the visits on `day`, due the day before. It queues a
   * `booking.reminder` for each booking confirmed for that day, and the following day's run.
   */
  'booking.reminder_run': { payload: z.strictObject({ day: z.iso.date() }) },
  /** One booking's reminder of its visit on `day`; nothing once that day is no longer tomorrow's. */
  'booking.reminder': { payload: z.strictObject({ bookingId: id, day: z.iso.date() }) },
  /** The weekly question's day: queues one `availability.nudge` each and the next week's run. */
  'availability.nudge_run': { payload: z.strictObject({ day: z.iso.date() }) },
  /** One handyman's question whether his usual days still stand; nothing once `day` has passed. */
  'availability.nudge': { payload: z.strictObject({ partyId: id, day: z.iso.date() }) },
  /** His Yes was recorded: the line back to him, keyed on the message that said it. */
  'availability.week_confirmed': { payload: z.strictObject({ partyId: id, turnId: id }) },
  /** A checkout's payment window has ended: if it is still open, it is closed. */
  'checkout.expire': { payload: z.strictObject({ checkoutId: id }) },
  /** A checkout was closed: its payment at the provider is withdrawn, so nobody can pay it. */
  'checkout.cancel_payment': { payload: z.strictObject({ checkoutId: id }) },
  /** A balance reminder is due, or the day-30 escalation that sends nothing. */
  /** Completion commits this work before any provider or notice is attempted. */
  'invoice.present': { payload: z.strictObject({ jobId: id }) },
  'invoice.remind': { payload: z.strictObject({ invoiceId: id, step: reminderStep }) },
  /**
   * The handyman marked a job complete: post it to the handymen's Feed with its customer's photos
   * and videos, its title and lines, its district and the time from arrived to complete. Posting
   * the same job twice adds nothing.
   */
  'feed.post_job': { payload: z.strictObject({ jobId: id }) },
  /**
   * Retired: the clocks on handymen's own prices. Nothing queues them; they stay registered so that
   * one queued before they were retired finishes quietly instead of dying as unknown work.
   */
  'picks.no_offer_alert': { payload: z.strictObject({ jobId: id }) },
  'picks.offers_close': { payload: z.strictObject({ jobId: id }) },
  'picks.ben_owns': { payload: z.strictObject({ jobId: id }) },
  /** At 30 minutes unclaimed, a first paid post may get one B16 round; otherwise alert Ben. */
  'picks.unclaimed': { payload: z.strictObject({ claimId: id }) },
  /**
   * A flexible job nobody has picked a day for, a few days before its held day: it is booked to the
   * handyman whose diary holds it.
   */
  'picks.flex_due': { payload: z.strictObject({ claimId: id }) },
  /** Ask a flexible customer whether they want the earlier time a handyman offered. Sends once. */
  'picks.gap_ask': { payload: z.strictObject({ offerId: id }) },
  /** The time to say yes to an earlier time has run out: it is given up and nothing else changes. */
  'picks.gap_lapse': { payload: z.strictObject({ offerId: id }) },
  /**
   * WhatsApp alerts to handymen about a paid job up to claim (`subjectId` is the claim;
   * @handy-os/orchestration `picks.ts` chooses who, @handy-os/comms `picks-alert.ts` sends). Run
   * twice, it chooses and sends once.
   */
  'picks.alert': {
    payload: z.strictObject({
      jobId: id,
      kind: z.enum(PICKS_ALERT_KINDS),
      subjectId: id,
      rest: z.boolean().optional(),
    }),
  },
  /** An offer made before they were retired has stood its 24 hours: it lapses and his day is freed. */
  'picks.offer_lapse': { payload: z.strictObject({ offerId: id }) },
  /**
   * Tell the customer what picks did (@handy-os/comms `picks-notice.ts`): booked at Handy's price,
   * no name yet (`subjectId` the claim). His name, once one holds the job, is
   * `customer.handyman_assigned`.
   */
  'picks.tell_customer': {
    payload: z.strictObject({
      jobId: id,
      kind: z.enum(PICKS_CUSTOMER_NOTICE_KINDS),
      subjectId: id,
    }),
  },
  /**
   * The week's payout run: every approved payout goes to the bank, the ledger is reconciled, and
   * the monthly deduction statements that fell due are issued. The handler enqueues the next
   * week's run. This is the seam a durable scheduled workflow replaces.
   */
  'payout.weekly_run': { payload: z.strictObject({ weekEndingOn: z.iso.date() }) },
  /**
   * The measuring agent's weekly run, named for its Monday. It reads how the running page tests have
   * booked and shifts their splits; the handler enqueues the next Monday's run.
   */
  /**
   * The nightly count of the desk's real chats for one UTC day (HAO-952 part 2), named for the day
   * counted. It also draws the month's chats for Ben to mark when the month has none; the handler
   * puts the next night's run on the queue.
   */
  'desk_score.nightly': { payload: z.strictObject({ day: z.iso.date() }), maxAttempts: 3 },
  'measuring_agent.weekly': { payload: z.strictObject({ runOn: z.iso.date() }), maxAttempts: 3 },
  /**
   * The growth skill's weekly wake, named for the Monday of the measuring agent's run it follows: the
   * measuring agent's handler queues it once its run is on the record. A run with `growth.drafting`
   * off drafts nothing.
   */
  'growth.weekly': { payload: z.strictObject({ runOn: z.iso.date() }), maxAttempts: 3 },
  /**
   * The weekly Search Console read, named for the Monday of the growth wake it comes before: the last 28
   * days' clicks, impressions and position by page and query. Read-only; with no key, or on staging, it reads nothing.
   */
  'growth.maps_rank': { payload: z.strictObject({ runOn: z.iso.date() }), maxAttempts: 2 },
  /** The month's rival-ad scan and campaign brief, named for the Monday that starts the month's run. */
  'growth.ad_scan': { payload: z.strictObject({ runOn: z.iso.date() }), maxAttempts: 2 },
  'growth.search_console': { payload: z.strictObject({ runOn: z.iso.date() }), maxAttempts: 3 },
  /**
   * The weekly indexing check, named for the Monday of the Search Console read it follows: which sitemap
   * pages Google has. Its own job, so a slow Google never holds the Search Console read; bounded in
   * addresses and time. Report-only; with no key, no website address, or on staging, it checks nothing.
   */
  'growth.page_indexing': { payload: z.strictObject({ runOn: z.iso.date() }), maxAttempts: 2 },
  /** A growth draft's fourteen days are up: it lapses unless the founder answered it. Queued at the draft's deadline. */
  'growth.draft_lapse': { payload: z.strictObject({ draftId: id }) },
  /** A founder's preview link has expired: the unsaved words kept for it are deleted. Queued at the link's expiry. */
  'growth.preview_clear': { payload: z.strictObject({ draftId: id }) },
  /**
   * The weekly Screwfix import: a crawl of the allowlisted Screwfix categories and the top-up
   * keywords through Apify, read onto the price list a page at a time. The run day's first slice
   * (`slice` 0 or absent) begins the crawl and puts the next run on the clock; each slice reads what
   * it can in a few minutes and enqueues the next, until the crawl is read in. Tried few times: a failed scrape is not retried into the
   * supplier's rate limit, the next week's run picks it up.
   */
  'materials.import': {
    payload: z.strictObject({
      supplier: z.literal('screwfix'),
      runOn: z.iso.date(),
      slice: z.number().int().min(0).optional(),
    }),
    maxAttempts: 3,
  },
} as const satisfies Record<string, QueueJobDefinition>;

export type QueueJobType = keyof typeof QUEUE_REGISTRY;
export const QUEUE_JOB_TYPES = Object.keys(QUEUE_REGISTRY) as QueueJobType[];
export type QueueJobPayload<T extends QueueJobType> = z.infer<(typeof QUEUE_REGISTRY)[T]['payload']>;

export const isQueueJobType = (value: unknown): value is QueueJobType =>
  typeof value === 'string' && Object.hasOwn(QUEUE_REGISTRY, value);

/** The max-attempts policy of a job type: its own, else the default. */
export function queueMaxAttempts(type: QueueJobType): number {
  return (QUEUE_REGISTRY[type] as QueueJobDefinition).maxAttempts ?? DEFAULT_QUEUE_MAX_ATTEMPTS;
}
