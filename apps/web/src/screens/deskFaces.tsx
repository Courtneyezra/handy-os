/**
 * What each card that needs Ben shows in the one desk layout: its label, the line saying what he
 * decides, up to three facts, the panel holding the thing itself, and the words on its buttons.
 *
 * It decides nothing and adds no action. A card's buttons are the ones `ExceptionCard` already
 * offers; a face may name one in plainer words, or put a call, a message to the customer or a page
 * beside it. A stored word is never printed: each is turned into a sentence here, and one nobody has
 * named reads as a plain card.
 */
import {
  exceptionTitle,
  HANDYMAN_NOTICE_REFUSAL,
  type CommunicationRecovery,
  type DeskHomeView,
  type DeskReadyPurpose,
  type Escalation,
  type ExceptionItem,
  type HomeHandyman,
  type JobSheet,
} from '@handy-os/contracts';
import type { ReactNode } from 'react';
import { useRoute } from '../api/hooks';
import { agoLabel, dayTimeLabel, minutesLabel, plural, poundsLabel, spanLabel } from '../lib/format';
import { RingMeNow } from './CallButton';
import { completionCheckFace, completionCheckLabel, isCompletionCheck } from './CompletionCheck';
import { FOUND_WORK_REASON_WORDS, FoundWorkFacts } from './FoundWorkCard';
import { REVIEW_REASON_WORDS } from './HeldPrice';
import { bookedWords } from './MoveJob';
import { OfferChain } from './JobSheet';
import { Latest, latestFromThem, Lines, Panel, Pictures, Said, type Fact, type Turn } from './deskPanels';

type Held = Extract<ExceptionItem, { kind: 'held' }>;

/** The part of a card's action a face reads to name its button. */
export interface FaceAction {
  label: string;
  body: object;
}

/** A way on that is not one of the card's actions. It is the card's first button. */
export type Way =
  | { kind: 'call'; label: string }
  | { kind: 'handyman'; label: string; partyId: string }
  | { kind: 'page'; label: string; href: string }
  /** Opens the customer's chat, with the words for `purpose` ready where it names one. */
  | { kind: 'write'; label: string; purpose?: DeskReadyPurpose };

export interface Face {
  label: string;
  decision: string;
  facts: Fact[];
  panels?: ReactNode;
  way?: Way | undefined;
  /** A second way on, after the first. */
  also?: Way | undefined;
  /** Words for the card's own buttons; one not named keeps the words it has. */
  rename?: (next: FaceAction) => string | undefined;
  /** A watch or a note: its one button is Got it. */
  gotIt?: boolean;
}

export interface CardData {
  sheet: JobSheet | undefined;
  /** The customer's latest message or call on the thread. */
  said: Turn | undefined;
  team: HomeHandyman[];
  today: string;
  now: Date;
}

/** The reads a face needs beyond its own card: the job, the customer's last words, and the week. */
export function useCardData(item: ExceptionItem, now: Date, enabled: boolean): CardData {
  const jobId = item.job?.jobId ?? '';
  const sheet = useRoute('jobSheet', { jobId }, { enabled: enabled && !!jobId });
  const byJob = useRoute('deskJobThread', { jobId }, { enabled: enabled && !!jobId });
  const conversationId = item.conversationId ?? byJob.data?.conversationId ?? '';
  const thread = useRoute('deskThread', { conversationId }, { enabled: enabled && !!conversationId });
  const home = useRoute('deskHome', undefined, { enabled });
  const team: DeskHomeView['team'] = home.data?.team ?? [];
  return {
    sheet: sheet.data,
    said: latestFromThem(conversationId, thread.data?.messages ?? []),
    team,
    today: home.data?.day ?? '',
    now,
  };
}

export const firstName = (name: string) => name.split(' ')[0] ?? name;

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const weekday = (day: string) => WEEKDAY.format(new Date(`${day}T12:00:00Z`));

/** Each handyman with a half day still open this week, the ones with most days first. */
export function freeThisWeek(team: HomeHandyman[], today: string): { label: string; value?: string }[] {
  const free = team
    .map((one) => ({
      label: one.name,
      days: one.week.filter((day) => day.day >= today && !day.off && !(day.am && day.pm)),
    }))
    .filter(({ days }) => days.length)
    .sort((a, b) => b.days.length - a.days.length)
    .map(({ label, days }) => ({ label, value: days.map((day) => weekday(day.day)).join(', ') }));
  return free.length ? free : [{ label: 'Nobody has a free day' }];
}

const ESCALATION_FLAGS: Record<Escalation, string> = {
  safety: 'Safety',
  urgent: 'Urgent job',
  legal: 'Legal',
  complaint: 'Complaint',
  low_confidence: 'Unclear message',
  anger: 'Angry',
  stress: 'Under stress',
  abuse: 'Abuse',
  minor: 'May be a child',
  identity: 'Who they are',
  refund: 'Refund',
};

const NO_REPLY_WHY: Record<CommunicationRecovery['failureKind'], string> = {
  unresolved_hold: 'The desk held it',
  model_failure: 'The desk could not write one',
  inbound_exhausted: 'The desk could not read it',
  inbound_not_recorded: 'The message was not saved',
  delivery_unknown: 'Delivery not confirmed',
  delivery_failed: 'It did not arrive',
  customer_waiting: 'Nobody has answered',
};

/** Why a message did not go, by the end of the card's reason word. */
const UNSENT_WHY: [string, string][] = [
  ['window', 'WhatsApp is closed'],
  ['template', 'No approved template'],
  ['opt', 'They asked us to stop'],
  ['address', 'No number or email'],
];
const unsentWhy = (reason: string) =>
  UNSENT_WHY.find(([part]) => reason.includes(part))?.[1] ?? 'It could not be sent';

const QUOTE_UNSENT_WHY = {
  ready: 'Waiting for you',
  not_gone: 'The link did not arrive',
  undeliverable: 'It cannot be delivered',
  no_address: 'No number or email',
  nobody_fits: 'No handyman covers it',
  sent_back: 'Sent back to redraft',
  work_changed: 'The work changed',
  job_ended: 'The job has ended',
  awaiting_days: 'Waiting for the tenant’s days',
  not_their_home: 'Not a home they rent now',
  sent_not_their_home: 'Not a home they rent now',
} as const;

const FOLLOW_UP_WHY: Record<string, string> = {
  post_call_follow_up_waiting: 'No WhatsApp or text',
  call_handoff_failed: 'It failed to send',
  call_template_unconfigured: 'No approved template',
};

const NOTES: Record<string, { label: string; decision: (first: string, handyman: string) => string }> = {
  complaint_with_handyman: {
    label: 'With the handyman',
    decision: (first, handyman) => `${handyman} has ${first}’s complaint`,
  },
  regulated_work: { label: 'Work we don’t do', decision: (first) => `${first} asked about regulated work` },
  lead_flag: { label: 'Note for you', decision: (first) => `The desk left a note about ${first}` },
  commercial_acceptance_pullback: { label: 'Price notice', decision: () => 'A price rule was eased' },
};

const FOLLOW_UPS = ['post_call_follow_up_waiting', 'call_handoff_failed', 'call_template_unconfigured'];
const CALL_BACKS = ['call_back_now', 'callback_booked'];

function heldLabel(item: Held): string {
  const review = item.recovery?.communicationReview;
  if (review?.requiresConfirmation)
    return review.proposedKind === 'calls_allowed' ? 'Asked about calls' : 'Asked us to stop';
  if (item.reason === 'quote_frozen') return 'Quote on hold';
  if (item.recovery) {
    if (item.recovery.closureProposed) return 'Close the chat';
    if (item.recovery.sendProposed) return 'Reply to approve';
    if (item.recovery.failureKind.startsWith('delivery_')) return 'Not delivered';
    return 'No reply went';
  }
  if (isCompletionCheck(item)) return completionCheckLabel(item);
  if (FOLLOW_UPS.includes(item.reason)) return 'Follow-up did not go';
  return (
    NOTES[item.reason]?.label ??
    (
      {
        quote_review: 'Price to check',
        quote_not_sent: 'Quote not sent',
        quote_wait: 'Price is late',
        quote_economics: 'Below your minimum',
        gas_card_check: 'Gas Safe card to check',
        gas_card_lapsed: 'Gas Safe card lapsed',
        check_first: 'Paid job to check',
        address_missing: 'No address yet',
        address_outside_quote: 'Address outside area',
        visit_needed: 'Visit needed',
        accepted_offer_review: 'Who should do it',
        which_job: 'Which job',
        customer_media_review: 'Photos to look at',
        customer_media_review_overdue: 'Photos to look at',
        call_thread: 'Chat before the call',
        call_task: 'Ring them',
        callback_booked: 'Ring them',
        call_back_now: 'Ring them',
        call_fit_uncertain: 'Details to confirm',
        call_not_fit: 'Details to confirm',
        withheld_call: 'Withheld number',
        call_on_handyman_job: 'Call to follow up',
        outreach_call_ready: 'Ring a prospect',
        date_clash: 'Booked day shut',
        late_no_day: 'Running late',
        late_visit: 'Running late',
        late_visit_untold: 'Tenant not told',
        visit_finding_unpriced: 'Repair to price',
        site_quote_unpriced: 'Quote from site',
        site_quote_gas: 'Gas work from site',
        site_quote_asbestos: 'Asbestos from site',
        tree_work_priced_by_hand: 'Tree job to price',
        night_visit_more: 'Repair to price',
        night_visit_unpaid: 'Night visit not paid',
        booking_change: 'Booking change',
        no_bookable_dates: 'No day to offer',
        late_start: 'Late start',
        early_start_unanswered: 'No yes to start',
        booking_cancelled: 'Booking called off',
        paid_version_replaced: 'Paid on an old price',
        desk_model_unavailable: 'The desk is down',
        email_attachment_inbox: 'Email attachment',
        call_pool_unconfigured: 'Calls not set up',
      } as Record<string, string>
    )[item.reason] ??
    'Reply'
  );
}

const UNASSIGNED_LABELS: Record<string, string> = {
  dropped_claim: 'Handyman dropped it',
  night_visit: 'Night make-safe visit: ring a handyman',
  nobody_to_offer: 'Nobody fits',
  ben_owns: 'Yours to place',
  awaiting_handyman_days: 'Waiting for working days',
  unclaimed: 'Paid, nobody took it',
  unclaimed_priority: 'Paid, nobody took it',
};

/** The card's label, which its own words give without any further read. */
export function faceLabel(item: ExceptionItem): string {
  switch (item.kind) {
    case 'held':
      return heldLabel(item);
    case 'unassigned':
      return UNASSIGNED_LABELS[item.reason] ?? 'Nobody took it';
    case 'escalation':
      if (item.reason === 'complaint') return 'Complaint';
      if (item.reason === 'refund') return 'Refund asked for';
      return 'Safety, legal or upset';
    case 'found_work':
      return 'Extra work found';
    case 'outside_guardrails':
      return 'Change to approve';
    case 'complaint':
      return 'Complaint';
    case 'refund':
      return item.guarantee ? 'We cancelled: refund owed' : 'Refund asked for';
    case 'unallocated_payment':
      return item.returned ? 'Scope to check' : 'Money with no job';
    case 'paid_without_date':
      return 'Paid, no day';
    case 'receipt_to_check':
      return 'Receipt to check';
    case 'message_unsent':
      return 'Not delivered';
    case 'call_to_reconcile':
      return 'Call to write up';
    case 'below_paid':
      return 'Extra below paid';
    case 'payout_failed':
      return 'Payout refused';
    case 'payment_failed':
      return 'Payment failed';
    case 'anomaly':
      return 'Does not add up';
  }
}

/** An unsent message to a handyman that belongs to no job: the person on the item is the handyman. */
export const unsentToHandyman = (item: ExceptionItem): boolean =>
  item.kind === 'message_unsent' && !item.job && item.reason.startsWith(HANDYMAN_NOTICE_REFUSAL);

/** A card about the handyman himself: it is named for him, and has no job. */
export const aboutHandyman = (item: ExceptionItem): boolean =>
  (item.kind === 'message_unsent' && !!item.handymanPartyId) ||
  unsentToHandyman(item) ||
  (item.kind === 'held' && item.reason === 'gas_card_check');

/**
 * A card about money with no customer, a fault of the desk itself, or a handyman, has no customer to
 * chat to or ring.
 */
export const hasNoCustomer = (item: ExceptionItem): boolean =>
  aboutHandyman(item) ||
  (item.kind === 'unallocated_payment' && !item.job) ||
  (item.kind === 'held' &&
    ['withheld_call', 'desk_model_unavailable', 'call_pool_unconfigured'].includes(item.reason));

/** A refund we owe with nothing left: its press closes it once that is checked again, giving nothing. */
export const NOTHING_LEFT = 'Close it, nothing is left to refund';

const done = (words: string) => (next: FaceAction) =>
  'resolution' in next.body && next.body.resolution === 'cleared' && !('reply' in next.body)
    ? words
    : undefined;

/** What the handyman typed about the work on site: all Ben has to read or price the job by. */
function SiteNote({ note }: { note: string | undefined }) {
  return (
    <Panel title="The handyman’s note">{note ? <p>{note}</p> : <p>There is no note on this quote.</p>}</Panel>
  );
}

export function faceOf(item: ExceptionItem, data: CardData, happened: ReactNode): Face {
  const { sheet, now } = data;
  const first = firstName(item.customerName);
  const payer = firstName(item.payerName ?? item.customerName);
  const lead = sheet?.lead ?? null;
  const handyman = lead ? firstName(lead.name) : 'The handyman';
  const waiting: Fact = { label: 'Waiting', value: spanLabel(new Date(item.since), now) };
  const holder: Fact = { label: 'Handyman', value: lead?.name ?? 'Nobody yet' };
  const booked: Fact = { label: 'Booked', value: sheet?.booking ? bookedWords(sheet.booking) : 'Not yet' };
  const withWhom: Fact = { label: 'With', value: lead?.name ?? 'Nobody yet' };
  const paidPence = sheet?.desk?.paidPence;
  const paid: Fact = { label: 'Paid', value: paidPence === undefined ? '–' : poundsLabel(paidPence) };
  const quote = sheet?.desk?.quote ?? null;
  const words = <Latest title={`${first} wrote`} turn={data.said} />;
  const quoted = (
    <Lines
      title="Quoted work"
      lines={(quote?.lines ?? []).map((line) => ({
        label: line.description,
        value: poundsLabel(line.pence),
      }))}
    />
  );
  const job = <Said title="The job" words={sheet?.scope.summary ?? item.job?.title} />;
  const photos = (
    <Pictures
      title="Photos"
      urls={(sheet?.photos ?? []).flatMap((photo) =>
        photo.kind !== 'customer_video' && photo.url ? [photo.url] : [],
      )}
    />
  );
  const callThem: Way = { kind: 'call', label: `Call ${first}` };
  // On a tenant's repair the card's chat and calls reach the tenant: nothing about the money goes there.
  const aboutMoney = (way: Way): Way | undefined => (item.payerName ? undefined : way);
  const callHandyman: Way | undefined = lead
    ? { kind: 'handyman', label: `Call ${handyman}`, partyId: lead.partyId }
    : undefined;
  const fullJob = item.job ? `/jobs/${item.job.jobId}` : undefined;
  const page = (label: string, href: string | undefined): Way | undefined =>
    href ? { kind: 'page', label, href } : undefined;
  const free = <Lines title="Free this week" lines={freeThisWeek(data.team, data.today)} />;
  const base = { label: faceLabel(item) };

  switch (item.kind) {
    case 'unassigned':
      return {
        ...base,
        decision:
          item.reason === 'dropped_claim'
            ? 'Who should take this over?'
            : item.reason === 'nobody_to_offer'
              ? 'No handyman fits this job'
              : 'Who should do this?',
        facts: [
          paid,
          {
            label: 'Day',
            value: sheet?.booking
              ? bookedWords(sheet.booking)
              : (item.job?.customerTimeframe?.label ?? 'Not picked'),
          },
          {
            label: item.reason === 'dropped_claim' ? 'Dropped' : 'Up for grabs',
            value: spanLabel(new Date(item.since), now),
          },
        ],
        way:
          item.reason === 'nobody_to_offer'
            ? { kind: 'write', label: `Tell ${first} we can’t`, purpose: 'cannot_do' }
            : undefined,
        panels: (
          <>
            {free}
            {item.reason === 'awaiting_handyman_days' ? (
              <Panel title="What is happening">{happened}</Panel>
            ) : (
              item.offers.length > 0 && (
                <Panel title="Tried">
                  <OfferChain offers={item.offers} now={now} />
                </Panel>
              )
            )}
          </>
        ),
      };
    case 'escalation':
      return {
        ...base,
        decision: 'Answer this one yourself',
        facts: [
          waiting,
          { label: 'Flagged', value: item.escalations.map((word) => ESCALATION_FLAGS[word]).join(', ') },
          { label: 'They have had', value: 'An acknowledgement' },
        ],
        panels: words,
        rename: (next) => ('reply' in next.body ? 'Send reply' : undefined),
      };
    case 'found_work': {
      const changes = item.removeLineKeys.length > 0 || item.estimate.some((line) => line.replaces);
      const neverPriced = item.reason === 'gas' ? 'Gas work' : item.reason === 'asbestos' ? 'Asbestos' : null;
      return {
        ...base,
        decision: neverPriced
          ? `${neverPriced}: what happens now?`
          : changes
            ? 'What should this change cost?'
            : 'What should the extra cost?',
        facts: [
          { label: 'Found by', value: item.handymanName },
          {
            label: 'Handy’s estimate',
            // Added up, the new lines of a change would not be what the customer pays more.
            value: changes
              ? 'Changes agreed work'
              : item.estimate.length
                ? poundsLabel(item.estimate.reduce((sum, line) => sum + line.pricePence, 0))
                : 'No price',
          },
        ],
        panels: (
          <Panel title="What was found">
            {neverPriced && (
              <p>
                <b>{FOUND_WORK_REASON_WORDS[item.reason]}</b>
              </p>
            )}
            <FoundWorkFacts item={item} />
          </Panel>
        ),
      };
    }
    case 'outside_guardrails':
      return {
        ...base,
        decision: 'Approve this change?',
        facts: [
          { label: 'Asked for', value: minutesLabel(item.proposedMinutes) },
          { label: 'Estimate', value: minutesLabel(item.estimatedMinutes) },
          { label: 'Handyman', value: item.handymanName },
        ],
        panels: <Panel title="What changed">{happened}</Panel>,
      };
    case 'complaint':
      return {
        ...base,
        decision: `Put this right with ${first}`,
        facts: [
          paid,
          { label: 'Refunded', value: poundsLabel(item.refundedPence) },
          { label: 'Done by', value: lead?.name ?? 'Nobody yet' },
        ],
        panels: words,
      };
    case 'refund':
      return {
        ...base,
        decision:
          item.assignee === 'founder'
            ? 'This refund is the founder’s'
            : item.guarantee && !item.amountPence
              ? `Nothing is left to give back to ${payer}`
              : `Refund ${payer}?`,
        facts: [
          { label: item.guarantee ? 'Owed' : 'Asked for', value: poundsLabel(item.amountPence) },
          paid,
          { label: 'With', value: item.assignee === 'founder' ? 'The founder' : 'You' },
        ],
        panels: words,
        rename: (next) => {
          if (!('resolution' in next.body)) return undefined;
          if (next.body.resolution === 'refunded')
            return item.guarantee && !item.amountPence
              ? NOTHING_LEFT
              : `Refund ${poundsLabel(item.amountPence)}`;
          return next.body.resolution === 'declined' ? 'Refuse' : undefined;
        },
      };
    case 'unallocated_payment':
      if (item.returned)
        return {
          ...base,
          decision: 'Check the quote’s scope',
          facts: [
            { label: 'Arrived', value: dayTimeLabel(item.since) },
            { label: 'Amount', value: poundsLabel(item.amountPence) },
            { label: 'Money', value: 'Refunded' },
          ],
          panels: item.job ? job : undefined,
          way: page('Open the job', fullJob),
          rename: done('Close, the scope is checked'),
        };
      return {
        ...base,
        decision: 'Where does this money go?',
        facts: [
          { label: 'Arrived', value: dayTimeLabel(item.since) },
          { label: 'Amount', value: poundsLabel(item.amountPence) },
        ],
        panels: item.job ? job : undefined,
        way: page('Open the job', fullJob),
        rename: done('Close, it is placed'),
      };
    case 'paid_without_date':
      return {
        ...base,
        decision: `${payer} needs a day`,
        facts: [paid, waiting, holder],
        panels: job,
        way: aboutMoney({ kind: 'write', label: `Ask ${first} to pick`, purpose: 'pick_day' }),
        also: callThem,
      };
    case 'receipt_to_check':
      return {
        ...base,
        decision: item.pricePhoto ? 'Is the price right?' : 'Does the receipt match?',
        facts: [
          {
            label: 'Amount',
            value: item.material
              ? poundsLabel(item.material.receiptUnitPence * item.material.quantity)
              : 'See photo',
          },
          { label: 'Material', value: item.material?.name ?? 'On the quote' },
          { label: 'Holds the job', value: 'No' },
        ],
        panels: item.photoUrl ? (
          <Panel title={item.pricePhoto ? 'Price photo' : 'Receipt'}>
            <img src={item.photoUrl} alt={item.pricePhoto ? 'Price photo' : 'Receipt photo'} />
          </Panel>
        ) : undefined,
        rename: (next) =>
          'resolution' in next.body && next.body.resolution === 'checked' ? 'It matches' : undefined,
      };
    case 'message_unsent': {
      if (item.handymanPartyId)
        return {
          ...base,
          decision: `${first} is not getting job notices`,
          facts: [
            { label: 'Handyman', value: item.customerName },
            { label: 'Since', value: dayTimeLabel(item.since) },
            { label: 'Why', value: 'Not on WhatsApp' },
          ],
          panels: <Panel title="What it was">{happened}</Panel>,
          way: { kind: 'handyman', label: `Call ${first}`, partyId: item.handymanPartyId },
          rename: (next) =>
            'resolution' in next.body && next.body.resolution === 'sent' ? `Done, ${first} knows` : undefined,
        };
      const toHandyman = item.reason.startsWith(HANDYMAN_NOTICE_REFUSAL);
      const alone = unsentToHandyman(item);
      const who = toHandyman && !alone ? handyman : first;
      const callAlone: Way | undefined = item.customerPartyId
        ? { kind: 'handyman', label: `Call ${first}`, partyId: item.customerPartyId }
        : undefined;
      return {
        ...base,
        decision: `${who} did not get a message`,
        facts: [
          { label: 'To', value: toHandyman && !alone ? (lead?.name ?? 'The handyman') : item.customerName },
          { label: 'Tried', value: dayTimeLabel(item.since) },
          { label: 'Why', value: unsentWhy(item.reason) },
        ],
        panels: <Panel title="What it was">{happened}</Panel>,
        way: alone ? callAlone : toHandyman ? callHandyman : callThem,
        rename: (next) =>
          'resolution' in next.body && next.body.resolution === 'sent'
            ? toHandyman
              ? `Done, ${who} knows`
              : `Done, I told ${who}`
            : undefined,
      };
    }
    case 'call_to_reconcile':
      return {
        ...base,
        decision: 'Write up this call',
        facts: [waiting, holder],
        panels: words,
        way: callThem,
      };
    case 'below_paid':
      return {
        ...base,
        decision: `Settle the new total with ${payer}`,
        facts: [
          { label: 'New total', value: poundsLabel(item.proposedTotalPence) },
          { label: 'Paid', value: poundsLabel(item.paidPence) },
          { label: 'Accepted', value: 'No' },
        ],
        panels: <Said title={`${payer} was told`} words="Handy will be in touch." />,
        way: aboutMoney(callThem),
        rename: done('Close, it is settled'),
      };
    case 'payout_failed':
      return {
        ...base,
        decision: `${firstName(item.handymanName)} has not been paid`,
        facts: [
          { label: 'Owed', value: poundsLabel(item.owedPence) },
          { label: 'Tries', value: item.attempts },
          {
            label: 'Why',
            value:
              item.failure === 'unreconciled'
                ? 'Bank and books differ'
                : item.failure === 'outcome_unknown'
                  ? 'No answer from the bank'
                  : 'The bank refused it',
          },
        ],
        panels: <Panel title="What happened">{happened}</Panel>,
        way: item.homeVisitId
          ? page('Open the visit’s payment', `/desk/visits/${item.homeVisitId}`)
          : page(
              `Open ${firstName(item.handymanName)}’s details`,
              data.team.flatMap((one) =>
                one.name === item.handymanName ? [`/desk/handymen/${one.partyId}`] : [],
              )[0],
            ),
        rename: done('Close, I paid by hand'),
      };
    case 'payment_failed':
      if (item.stage === 'plan')
        return {
          ...base,
          decision: `${payer}’s landlord plan payment failed`,
          facts: [{ label: 'Monthly fee', value: poundsLabel(item.amountPence) }, waiting],
          panels: (
            <Said
              title="What happens next"
              words="Their card was tried three times. Nothing is booked without asking them until it is paid."
            />
          ),
          rename: done('Close, I have been in touch'),
        };
      return {
        ...base,
        decision: `${payer}’s payment failed`,
        facts: [
          { label: item.stage === 'deposit' ? 'Deposit' : 'Balance', value: poundsLabel(item.amountPence) },
          booked,
        ],
        panels: (
          <Said
            title="What happens next"
            words={
              item.stage === 'deposit' ? 'Nothing is booked until they pay.' : 'The balance is still owed.'
            }
          />
        ),
        way: aboutMoney({ kind: 'write', label: `Ask ${first} to pay again`, purpose: 'pay_again' }),
      };
    case 'anomaly':
      return {
        ...base,
        decision:
          item.check === 'lone_top_up_refused'
            ? 'The pay stays as agreed'
            : item.payoutId
              ? 'Should this payout stand?'
              : 'Check this job’s money',
        // An unproven band has nothing to compare it with: its one figure is the premium taken from the quote.
        facts:
          item.check === 'agreed_band_unproven'
            ? [{ label: 'Band used, unproven', value: poundsLabel(item.actualPence) }]
            : [
                {
                  label:
                    item.check === 'refund_after_payout'
                      ? 'Allowed back'
                      : item.check === 'pay_differs_from_agreed'
                        ? 'Agreed pay'
                        : item.check === 'lone_top_up_refused'
                          ? 'Pay floor'
                          : 'Came in',
                  value: poundsLabel(item.expectedPence),
                },
                {
                  label:
                    item.check === 'refund_after_payout'
                      ? 'Refunded'
                      : item.check === 'pay_differs_from_agreed'
                        ? 'Quote works out'
                        : item.check === 'lone_top_up_refused'
                          ? 'Pay as agreed'
                          : 'Paid out',
                  value: poundsLabel(item.actualPence),
                },
                { label: 'Gap', value: poundsLabel(Math.abs(item.actualPence - item.expectedPence)) },
              ],
        panels: <Panel title="What happened">{happened}</Panel>,
        rename: done('It is right, close'),
      };
    case 'held':
      break;
  }

  const recovery = item.recovery;
  const review = recovery?.communicationReview;
  const original = recovery?.originalMessage;
  const needed = original && recovery.request !== original ? recovery.request : undefined;
  const also = recovery?.alsoAsked;
  const request =
    recovery && (needed || also) ? (
      <Panel title={`${first} wrote`}>
        <blockquote>{original ?? recovery.request}</blockquote>
        {needed && <p className="dk-quiet">{needed}</p>}
        {also && (
          <>
            <p className="dk-quiet">Closing this card also settles</p>
            {also.map((asked, index) => (
              <blockquote key={index}>{asked}</blockquote>
            ))}
          </>
        )}
      </Panel>
    ) : recovery?.request ? (
      <Said title={`${first} wrote`} words={recovery.request} />
    ) : (
      words
    );
  const stopped = recovery?.contactStopped ? (
    <p className="hs-alert">They asked us to stop. Do not contact them.</p>
  ) : null;

  if (review?.requiresConfirmation) {
    const kind = review.proposedKind;
    return {
      ...base,
      decision:
        kind === 'calls_allowed'
          ? `Call ${first} again?`
          : kind === 'all_contact'
            ? `Stop all contact with ${first}?`
            : `Stop calling ${first}?`,
      facts: [
        waiting,
        {
          label: 'Asked for',
          value:
            kind === 'calls_allowed' ? 'Calls again' : kind === 'all_contact' ? 'No contact' : 'No calls',
        },
      ],
      panels: request,
      rename: (next) =>
        'resolution' in next.body && next.body.resolution === 'decline_opt_out'
          ? kind === 'calls_allowed'
            ? 'Keep no calls'
            : kind === 'all_contact'
              ? 'Keep contact on'
              : 'Keep calls on'
          : undefined,
    };
  }
  if (item.reason === 'quote_frozen')
    return {
      ...base,
      decision: 'Does this change the work?',
      facts: [
        { label: 'Quote', value: quote ? poundsLabel(quote.totalPence) : 'Hidden' },
        { label: `${payer} can pay`, value: 'Not until you decide' },
      ],
      panels: (
        <>
          {request}
          {quoted}
        </>
      ),
      way: page('Price it again', fullJob),
      rename: done('No change, open the quote'),
    };
  if (recovery) {
    if (recovery.closureProposed)
      return { ...base, decision: 'Close this conversation?', facts: [waiting, holder], panels: request };
    if (recovery.sendProposed)
      return {
        ...base,
        decision: 'Send this reply?',
        facts: [waiting, holder],
        panels: (
          <>
            {stopped}
            {request}
          </>
        ),
        rename: (next) => {
          if (!('resolution' in next.body)) return undefined;
          return next.body.resolution === 'approved' ? 'Send reply' : 'Don’t send it';
        },
      };
    const failed = recovery.failureKind.startsWith('delivery_');
    return {
      ...base,
      decision: failed ? `Did ${first} get it?` : `Answer ${first}`,
      facts: [waiting, holder, { label: 'Why', value: NO_REPLY_WHY[recovery.failureKind] }],
      panels: (
        <>
          {stopped}
          {failed ? <Said title="What it said" words={recovery.outgoingMessage ?? undefined} /> : request}
        </>
      ),
      way: recovery.contactStopped ? undefined : callThem,
      rename: (next) => {
        if ('reply' in next.body) return 'Send reply';
        return failed ? done(`Done, I told ${first}`)(next) : undefined;
      },
    };
  }

  const note = NOTES[item.reason];
  if (note)
    return {
      ...base,
      decision: note.decision(first, handyman),
      facts: [waiting, holder],
      panels:
        item.reason === 'regulated_work' || item.reason === 'complaint_with_handyman' ? (
          words
        ) : (
          <Panel title="What was said">{happened}</Panel>
        ),
      gotIt: true,
    };
  if (CALL_BACKS.includes(item.reason) || item.reason === 'call_task') {
    const task = item.callTask;
    const due = task?.dueAt ?? item.callback?.startsAt;
    return {
      ...base,
      decision: `Ring ${first} back`,
      facts: [
        { label: 'Rang', value: agoLabel(new Date(item.since), now) },
        { label: 'Ring by', value: due ? dayTimeLabel(due) : 'Now' },
        { label: 'Job', value: exceptionTitle(item) ?? 'New enquiry' },
      ],
      panels: task ? (
        <Panel title="What they sent">
          <blockquote>{task.message}</blockquote>
          {task.media.map((media) =>
            media.url ? (
              <a key={media.documentId} href={media.url} target="_blank" rel="noreferrer">
                Open enquiry media
              </a>
            ) : (
              <p key={media.documentId}>Enquiry media unavailable</p>
            ),
          )}
          {task.contact.map((contact) => (
            <p key={contact.kind + contact.value}>{contact.value}</p>
          ))}
        </Panel>
      ) : (
        words
      ),
      way: callThem,
      rename: done('Done, I rang'),
    };
  }
  if (item.reason === 'call_thread')
    return {
      ...base,
      decision: `The chat with ${first} so far`,
      facts: [{ label: 'Call', value: agoLabel(new Date(item.since), now) }],
      panels: (
        <Panel title="Chat so far">
          {item.callWaiting && <RingMeNow bridgeId={item.callWaiting.bridgeId} />}
          {item.callGap && (
            <p>
              <strong>Still to learn:</strong> {item.callGap.detail}
            </p>
          )}
          {(item.callThread ?? []).map((line, index) => (
            <p key={index} style={{ whiteSpace: 'pre-wrap' }}>
              <strong>{line.from === 'customer' ? first : 'Us'}:</strong> {line.text}
            </p>
          ))}
        </Panel>
      ),
      rename: done('Done'),
    };
  const heard = item.callWords ? (
    <Said title="What was said" words={item.callWords} />
  ) : (
    <Latest title="What was said" turn={data.said} />
  );
  if (item.reason === 'call_fit_uncertain' || item.reason === 'call_not_fit')
    return {
      ...base,
      decision: 'Are these details right?',
      facts: [
        waiting,
        { label: 'Read as', value: item.reason === 'call_not_fit' ? 'Not our work' : 'Unclear' },
      ],
      panels: heard,
      rename: done('Not a job for us'),
    };
  if (FOLLOW_UPS.includes(item.reason))
    return {
      ...base,
      decision: `${first} has heard nothing since the call`,
      facts: [
        { label: 'Call', value: agoLabel(new Date(item.since), now) },
        { label: 'Why', value: FOLLOW_UP_WHY[item.reason]! },
      ],
      panels: heard,
      way: callThem,
      rename: done('Done, I followed up'),
    };

  switch (item.reason) {
    case 'quote_review': {
      const price = item.review;
      return {
        ...base,
        decision: 'Send this price?',
        facts: price
          ? [
              { label: 'Total', value: poundsLabel(price.totalPence) },
              {
                label: 'Work',
                value: minutesLabel(price.lines.reduce((sum, line) => sum + line.minutes, 0)),
              },
              {
                label: 'Checked because',
                value: price.reasons.map((reason) => REVIEW_REASON_WORDS[reason]).join(', '),
              },
            ]
          : [waiting],
        panels: (
          <Lines
            title="Handy’s price"
            lines={(price?.lines ?? []).map((line) => ({
              label: line.description,
              value: poundsLabel(line.pence),
            }))}
          />
        ),
      };
    }
    case 'quote_not_sent': {
      const unsent = item.unsentQuote;
      return {
        ...base,
        decision: !unsent
          ? 'This quote is dealt with'
          : unsent.state === 'sent_not_their_home'
            ? 'This price cannot be paid'
            : 'This quote never went',
        facts: unsent
          ? [
              { label: 'Total', value: poundsLabel(unsent.totalPence) },
              { label: 'Drafted', value: dayTimeLabel(unsent.draftedAt) },
              { label: 'Why', value: QUOTE_UNSENT_WHY[unsent.state] },
            ]
          : [waiting],
        panels: unsent && (
          <>
            <Lines
              title="Handy’s price"
              lines={unsent.lines.map((line) => ({
                label: line.description,
                value: poundsLabel(line.pence),
              }))}
            />
            {unsent.openQuestions && (
              <Lines
                title="Still open"
                lines={unsent.openQuestions.map((question) => ({ label: question }))}
              />
            )}
          </>
        ),
      };
    }
    case 'quote_wait':
      return {
        ...base,
        decision: `${first} is still waiting for a price`,
        facts: [
          {
            label: 'Told it was coming',
            value: agoLabel(new Date(item.quoteWait?.waitingSince ?? item.since), now),
          },
          ...(item.quoteWait?.why ? [{ label: 'Why', value: QUOTE_UNSENT_WHY[item.quoteWait.why] }] : []),
          withWhom,
        ],
        panels: job,
        way: page('Make the quote', fullJob),
        also: aboutMoney({ kind: 'write', label: `Write to ${first}`, purpose: 'price_late' }),
      };
    case 'gas_card_check':
      return {
        ...base,
        decision: 'Is this Gas Safe card right?',
        facts: [waiting],
        way: item.handymanPartyId
          ? page('Check the card', `/desk/handymen/${item.handymanPartyId}`)
          : undefined,
        rename: done('Close without checking'),
      };
    case 'gas_card_lapsed':
      return {
        ...base,
        decision: `${handyman}’s gas card no longer covers this job`,
        facts: [booked, withWhom],
        panels: job,
        way: page('Give it to someone else', fullJob),
        rename: done('Close, it is sorted'),
      };
    case 'quote_economics':
      return {
        ...base,
        decision: 'This price earns too little',
        facts: [
          { label: 'Total', value: quote ? poundsLabel(quote.totalPence) : '–' },
          {
            label: 'Left after costs',
            value:
              item.economics?.contributionPence === undefined
                ? '–'
                : poundsLabel(item.economics.contributionPence),
          },
          { label: 'Needs', value: '£20 and 20%' },
        ],
        panels: quoted,
        way: page('Change the price', fullJob),
        rename: done('Close without sending'),
      };
    case 'check_first':
      return {
        ...base,
        decision: 'Is the job as small as quoted?',
        facts: [paid, booked, holder],
        panels: (
          <>
            {photos}
            {quoted}
          </>
        ),
        way: page('Send a new price', fullJob),
        rename: done('Yes, it is fine'),
      };
    case 'address_missing':
      return {
        ...base,
        decision: `Where is ${first}’s job?`,
        facts: [paid, booked, holder],
        panels: words,
        way: callThem,
        rename: done('Done, I followed up'),
      };
    case 'address_outside_quote':
      return {
        ...base,
        decision: `Is ${first}’s job outside the quoted area?`,
        facts: [paid, booked, holder],
        panels: words,
        way: callThem,
        rename: done('Done, I followed up'),
      };
    case 'visit_needed':
      return {
        ...base,
        decision: 'Does this need a visit?',
        facts: [waiting, holder],
        panels: <Panel title="Why">{happened}</Panel>,
      };
    case 'accepted_offer_review':
      return { ...base, decision: 'Who should do this?', facts: [waiting, holder, booked], panels: free };
    case 'which_job':
      return {
        ...base,
        decision: 'Which job is this about?',
        facts: [waiting],
        panels: <Panel title="Their message and jobs">{happened}</Panel>,
      };
    case 'customer_media_review':
    case 'customer_media_review_overdue':
      return {
        ...base,
        decision: 'What do the photos show?',
        facts: [
          waiting,
          { label: 'Look by', value: item.reviewDueAt ? dayTimeLabel(item.reviewDueAt) : 'Now' },
          { label: 'They know', value: 'It is being checked' },
        ],
        panels: (
          <>
            {photos}
            {words}
          </>
        ),
        rename: done('Close, I answered'),
      };
    case 'withheld_call':
      return {
        ...base,
        decision: 'Do you know who this is?',
        facts: [
          { label: 'Rang', value: agoLabel(new Date(item.since), now) },
          { label: 'Number', value: 'Withheld' },
        ],
        panels: heard,
        rename: done('Done'),
      };
    case 'outreach_call_ready':
      return {
        ...base,
        decision: 'They answered our email: ring them',
        facts: [waiting],
        panels: heard,
        way: callThem,
        rename: done('Done, I rang'),
      };
    case 'call_on_handyman_job':
      return {
        ...base,
        decision: 'Follow up this call',
        facts: [waiting, holder],
        panels: heard,
        way: callThem,
        rename: done('Done, I followed up'),
      };
    case 'date_clash':
      return {
        ...base,
        decision: `${handyman} is off on the booked day`,
        facts: [booked, withWhom],
        panels: job,
        rename: done(`${handyman} will still go`),
      };
    case 'early_start_unanswered':
      return {
        ...base,
        decision: `${handyman} is waiting at the door for ${first}’s yes`,
        facts: [booked, withWhom],
        panels: (
          <Said
            title="What is needed"
            words="Move the visit past the 14 days, or cancel it: the customer is refunded everything."
          />
        ),
        way: item.job ? page('Open the job', `/desk/jobs/${item.job.jobId}`) : callThem,
        rename: done(`${first} said yes`),
      };
    case 'late_no_day':
      return {
        ...base,
        decision: `${handyman} can’t fit this in today`,
        facts: [booked, withWhom],
        panels: <Said title="What is needed" words={`A new time, agreed with ${first}.`} />,
        way: callThem,
        rename: done(`${handyman} will still go`),
      };
    case 'late_visit':
    case 'late_visit_untold': {
      const home = item.homeVisit;
      const landlord = home ? `/desk/landlords/${home.landlordId}` : undefined;
      return {
        ...base,
        decision:
          item.reason === 'late_visit'
            ? 'The home visit may not fit today'
            : 'A tenant was not told of the delay',
        facts: [{ label: 'Home', value: home?.address ?? '–' }, waiting],
        panels: (
          <Said
            title="What is needed"
            words={
              item.reason === 'late_visit'
                ? 'Speak to them, and give the visit another day if it is missed.'
                : 'Tell them the handyman is running late.'
            }
          />
        ),
        way: page('Open the landlord', landlord),
        rename: done('Close, it is sorted'),
      };
    }
    case 'night_visit_more':
      return {
        ...base,
        decision: 'Price what is left from the handyman’s video',
        facts: [waiting],
        panels: (
          <>
            {job}
            <Panel title="The handyman’s video">
              {item.nightVisitVideo?.url ? (
                <video src={item.nightVisitVideo.url} controls preload="metadata" width="100%" />
              ) : (
                <p>The video is not available to open here.</p>
              )}
            </Panel>
          </>
        ),
        way: page('Price it', item.job ? `/desk/jobs/${item.job.jobId}/manual-quote` : undefined),
        rename: done('Close, it is priced'),
      };
    case 'night_visit_unpaid':
      return {
        ...base,
        decision: 'Check the night visit’s card charge',
        facts: [waiting, holder],
        panels: <Panel title="What happened">{happened}</Panel>,
        way: page('Open the job', fullJob),
        rename: done('Close, it is sorted'),
      };
    case 'tree_work_priced_by_hand':
      return {
        ...base,
        decision: 'Price this tree job and assign the tree team',
        facts: [waiting],
        panels: job,
        way: page('Price it', item.job ? `/desk/jobs/${item.job.jobId}/manual-quote` : undefined),
        rename: done('Close, it is priced'),
      };
    case 'site_quote_gas':
    case 'site_quote_asbestos':
      return {
        ...base,
        decision: `Read this quote made on site: it names ${item.reason === 'site_quote_gas' ? 'gas work' : 'asbestos'}`,
        facts: [waiting],
        panels: (
          <>
            {job}
            <SiteNote note={item.siteNote} />
          </>
        ),
        gotIt: true,
      };
    case 'site_quote_unpriced':
      return {
        ...base,
        decision: 'Price this quote made on site',
        facts: [waiting],
        panels: (
          <>
            {job}
            <SiteNote note={item.siteNote} />
          </>
        ),
        way: page('Price it', item.job ? `/desk/jobs/${item.job.jobId}/manual-quote` : undefined),
        rename: done('Close, it is priced'),
      };
    case 'visit_finding_unpriced':
      return {
        ...base,
        decision: 'Price this repair',
        facts: [waiting],
        panels: job,
        way: page('Price it', item.job ? `/desk/jobs/${item.job.jobId}/manual-quote` : undefined),
        rename: done('Close, it is priced'),
      };
    case 'booking_change':
      return {
        ...base,
        decision: `${first} wants to change the booking`,
        facts: [booked, withWhom, waiting],
        panels: words,
        way: callThem,
      };
    case 'no_bookable_dates':
      return {
        ...base,
        decision: `${first} can’t book: no free day`,
        facts: [{ label: 'Quote', value: quote ? poundsLabel(quote.totalPence) : '–' }, withWhom],
        panels: free,
        way: lead ? page(`Open a day for ${handyman}`, `/desk/handymen/${lead.partyId}`) : undefined,
      };
    case 'late_start':
      return {
        ...base,
        decision: `${handyman} has not set off`,
        facts: [booked, withWhom],
        panels: <Said title="What happens" words="This clears itself when they set off." />,
        way: callHandyman,
        gotIt: true,
      };
    case 'booking_cancelled':
      return {
        ...base,
        decision: `${first} called it off`,
        facts: [{ ...paid, label: 'Deposit paid' }, booked, withWhom],
        panels: words,
        rename: done('Keep the deposit'),
      };
    case 'paid_version_replaced':
      return {
        ...base,
        decision: 'Settle the difference',
        facts: [paid, waiting],
        panels: quoted,
        way: callThem,
        rename: done('Close, it is settled'),
      };
    case 'completion_validation_failed':
      return { ...base, ...completionCheckFace(item, now) };
    case 'desk_model_unavailable':
      return {
        ...base,
        decision: 'The desk can’t answer customers',
        facts: [
          { label: 'Since', value: dayTimeLabel(item.since) },
          {
            label: 'Waiting',
            value: item.deskModel ? plural(item.deskModel.conversations, 'conversation') : '–',
          },
          { label: 'They have had', value: 'A holding line' },
        ],
        panels: (
          <Said
            title="What happens next"
            words="This clears itself when the desk next answers. Fix the model account first."
          />
        ),
        way: page('See who is waiting', '/desk/conversations'),
      };
    case 'email_attachment_inbox':
      return {
        ...base,
        decision: 'Look at this email',
        facts: [waiting],
        panels: <Said title="What happened" words="An attachment was not imported. Open it in the inbox." />,
        rename: done('Done'),
      };
    case 'call_pool_unconfigured':
      return {
        ...base,
        decision: 'Calls from the desk are not set up',
        facts: [waiting],
        panels: <Said title="What happened" words="There is no number to call from." />,
      };
    default:
      return {
        ...base,
        decision: 'Decide what happens next',
        facts: [waiting, holder],
        panels: words,
        way: callThem,
      };
  }
}
