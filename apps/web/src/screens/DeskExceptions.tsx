/**
 * The desk's exceptions: the one queue of what needs a person, most urgent first and, within that,
 * the longest wait first. A job that needs no decision is not here.
 *
 * Each item carries what Ben needs to decide it. Resolving, reassigning and placing a handyman go
 * through the API. A message held because it named none of her live jobs (`which_job`) is shown on
 * its card with the jobs, and he puts it on one from there, or marks it Done.
 */
import {
  HELD_REPLY_REFUSALS,
  type HeldReplyRefusal,
  exceptionTitle,
  BEN_REFUND_LIMIT_PENCE,
  EARLIER_REFUND_HANDLED,
  EARLIER_REFUND_OUTSTANDING,
  REFUND_PARTIAL,
  HANDYMAN_NOTICE_REFUSAL,
  REFUND_PENDING,
  isNoteItem,
  refundAssignee,
  SENDABLE_UNSENT_QUOTE_STATES,
  type ExceptionActionResult,
  type ExceptionItem,
  type ExceptionKind,
  type ExceptionResolution,
  type RefundReason,
  type Escalation,
  type UnsentQuote,
  type DeskReadyPurpose,
} from '@handy-os/contracts';
import { Button, Chip, ExceptionCard as QueueCard, type ExceptionCardProps } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useRing } from './CallButton';
import type { Asked, WriteAsk } from './ChatWriter';
import { CallFollowUp, callBridgeOf } from './CallFacts';
import {
  aboutHandyman,
  faceOf,
  firstName,
  hasNoCustomer,
  NOTHING_LEFT,
  unsentToHandyman,
  useCardData,
  type Way,
} from './deskFaces';
import { Decision, Facts, Said, usePhoneWidth } from './deskPanels';
import {
  CompletionCheckActions,
  CompletionCheckFacts,
  completionCheckLabel,
  isCompletionCheck,
} from './CompletionCheck';
import { FOUND_WORK_REASON_WORDS, FoundWorkFacts, FoundWorkPrice } from './FoundWorkCard';
import { LIVE_REFRESH_MS, reasonOf, refusalOf, useExceptionAction, usePost, useRoute } from '../api/hooks';
import { minutesLabel, plural, poundsToPence, spanLabel, timeLabel, wordsOf } from '../lib/format';
import { Eyebrow } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { SettingProposalCard } from './SettingProposal';
import { jobHref } from './HandymanWork';
import { HeldPriceChange, HeldPriceFacts } from './HeldPrice';
import { JobFacts } from './JobFacts';
import { MarkScoped } from './MarkScoped';
import { VISIT_WHY_WORDS } from './handymanWords';
import { ThreadControl } from './ThreadControl';
import { OfferChain } from './JobSheet';
import { RefundReasonPicker, ReversePayout } from './PayoutReversal';

/** Each kind as the queue names it. The street names a flagged house with the same words. */
export const EXCEPTION_KIND_WORDS: Record<
  ExceptionKind,
  { label: string; edge: ExceptionCardProps['kind'] }
> = {
  unassigned: { label: 'Unassigned', edge: 'unassigned' },
  outside_guardrails: { label: 'Outside guardrails', edge: 'range' },
  complaint: { label: 'Complaint', edge: 'complaint' },
  refund: { label: 'Refund', edge: 'complaint' },
  unallocated_payment: { label: 'Money to place', edge: 'unassigned' },
  paid_without_date: { label: 'Paid, no date', edge: 'unassigned' },
  receipt_to_check: { label: 'Receipt to check', edge: 'quality' },
  message_unsent: { label: 'Message not sent', edge: 'quality' },
  call_to_reconcile: { label: 'Call to reconcile', edge: 'quality' },
  below_paid: { label: 'Below what was paid', edge: 'unassigned' },
  payout_failed: { label: 'Payment not made', edge: 'unassigned' },
  escalation: { label: 'Sent to you first', edge: 'complaint' },
  payment_failed: { label: 'Customer payment failed', edge: 'unassigned' },
  anomaly: { label: 'Money does not add up', edge: 'quality' },
  held: { label: 'Held', edge: 'complaint' },
  found_work: { label: 'Extra on site', edge: 'range' },
};

/** The context of one exception, in the three things a decision needs. */
interface Context {
  happened: ReactNode;
  stopped: string;
  options: string[];
}

const poundsLabel = (pence: number) => `£${(pence / 100).toFixed(2)}`;

const ESCALATION_WORDS: Record<Escalation, string> = {
  safety: 'a safety matter',
  urgent: 'an urgent job',
  legal: 'a legal matter',
  complaint: 'a complaint',
  low_confidence: 'the router was not sure what it was',
  anger: 'an angry customer',
  stress: 'a customer under stress',
  abuse: 'abuse',
  minor: 'someone who may be a child',
  identity: 'a doubt about who the customer is',
  refund: 'a refund asked for',
};

/** The card for a quote hidden from a customer who is trying to book, until a person decides a change to its work. */
export const QUOTE_FROZEN_LABEL = 'Quote frozen: customer waiting to book';

/**
 * What an exception is called on its card and its tag. A hand-over that is a complaint or a refund
 * says which (the founder, 24 Nov 2026: a refund is told apart from a complaint); every other card
 * is its kind.
 */
export function exceptionLabel(item: { kind: ExceptionKind; reason?: string | null }): string {
  if (item.kind === 'escalation' && (item.reason === 'complaint' || item.reason === 'refund'))
    return EXCEPTION_KIND_WORDS[item.reason].label;
  return EXCEPTION_KIND_WORDS[item.kind].label;
}

function headWait(since: Date, now: Date): string {
  const span = spanLabel(since, now);
  return span === 'just now' ? 'Just now' : `Waiting ${span}`;
}

function contextOf(item: ExceptionItem, now: Date, slim: boolean, canManage: boolean): Context {
  switch (item.kind) {
    case 'unassigned':
      // Whatever sent a paid tree job here, only Ben's placing of a qualified team takes it: no reason's offer-round words apply.
      if (item.treeWork)
        return {
          happened: <p>Tree work the customer has paid for. Only a qualified tree team can take it.</p>,
          stopped: `It came to you ${timeLabel(item.since, now)}. Nobody can claim it: assign the tree team by hand.`,
          options: ['Assign a handyman by hand'],
        };
      if (item.reason === 'awaiting_handyman_days') {
        const held = item.offers.find((offer) => offer.awaitingDays && offer.response === null);
        const who = held?.contractorName ?? 'a handyman';
        return {
          happened: (
            <>
              <p>
                Waiting for {who} to open his working days. He fits the job but has no working days saved, so
                the offer has not been sent. He has been asked to open them.
              </p>
              <OfferChain offers={item.offers} now={now} />
            </>
          ),
          stopped: held
            ? `It goes to him as soon as he saves days that fit. If he has not by ${timeLabel(held.expiresAt, now)}, it moves on to the next handyman, or back to you.`
            : 'It goes to him as soon as he saves days that fit, or moves on if he does not.',
          options: ['Assign a handyman by hand', 'Offer it round again'],
        };
      }
      if (item.reason === 'offers_expired')
        return {
          happened: (
            <>
              <p>
                Offered to {plural(item.offers.length, 'handyman', 'handymen')}; the offers ran out of time
                unanswered.
              </p>
              <OfferChain offers={item.offers} now={now} />
            </>
          ),
          stopped: `Too many offers lapsed unanswered, so it came to you ${timeLabel(item.since, now)} rather than going round again.`,
          options: ['Assign a handyman by hand', 'Offer it round again'],
        };
      if (item.reason === 'unclaimed_priority')
        return {
          happened: <p>Paid as Priority, and no handyman has claimed it.</p>,
          stopped: `Priority is due sooner than a standard job. It came to you ${timeLabel(item.since, now)}.`,
          options: ['Assign a handyman by hand', 'Offer it round again'],
        };
      if (item.reason === 'unclaimed')
        return {
          happened: <p>Paid, and no handyman has claimed it.</p>,
          stopped: `It came to you ${timeLabel(item.since, now)} with no handyman on it.`,
          options: ['Assign a handyman by hand', 'Offer it round again'],
        };
      // The desk moving a booked job to another handyman raises this reason too, so the words allow both.
      if (item.reason === 'dropped_claim')
        return {
          happened: <p>Its handyman dropped this paid job, or it was moved off them.</p>,
          stopped: `It went back up for grabs, and came to you ${timeLabel(item.since, now)}.`,
          options: ['Assign a handyman by hand', 'Offer it round again'],
        };
      if (item.reason === 'ben_owns')
        return {
          happened: <p>The customer has a guide range, with no price they can book online.</p>,
          stopped: `It came to you ${timeLabel(item.since, now)}. It is yours to price or place.`,
          options: ['Assign a handyman by hand', 'Offer it round again'],
        };
      // A night make-safe visit is taken by an on-call handyman accepting it in the app, which charges the
      // landlord's card: Ben cannot place it or offer it round, only ring one and close this when it is sorted.
      if (item.reason === 'night_visit')
        return {
          happened: <p>Nobody on call took the night visit.</p>,
          stopped: `It came to you ${timeLabel(item.since, now)}. Ring an on-call handyman: they accept it in the app.`,
          options: ['Close, it is sorted'],
        };
      return item.reason === 'offers_ran_out'
        ? {
            happened: (
              <>
                <p>Offered to {plural(item.offers.length, 'handyman', 'handymen')}; nobody took it.</p>
                <OfferChain offers={item.offers} now={now} />
              </>
            ),
            stopped: `The offers ran out ${timeLabel(item.since, now)}, so nobody holds the job.`,
            options: ['Assign a handyman by hand', 'Offer it round again'],
          }
        : {
            happened: <p>There was no handyman to offer it to.</p>,
            stopped: `It came to the desk ${timeLabel(item.since, now)} with nobody matched.`,
            options: ['Assign a handyman by hand', 'Offer it round again'],
          };
    case 'found_work':
      return {
        happened: <FoundWorkFacts item={item} />,
        stopped: `${FOUND_WORK_REASON_WORDS[item.reason]} The customer has not been asked.`,
        options: ['Set the time and parts, and send your price to the customer', 'Turn it down'],
      };
    case 'outside_guardrails': {
      const options = guardrailChoices(item).map((choice) => choice.label);
      // The lines that left his envelope, named so Ben knows which to look at.
      const marked = item.lines?.length ? (
        <ul className="hs-marked-lines" aria-label="Lines for you">
          {item.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null;
      if (item.reason === 'sent_to_operator')
        return {
          happened: (
            <>
              <p>
                {item.handymanName} sent {item.lines?.length === 1 ? 'a line' : 'lines'} of this quote to you
                instead of approving {item.lines?.length === 1 ? 'it' : 'them'} himself.
              </p>
              {marked}
            </>
          ),
          stopped: 'The quote waits for you to finish and send it. The customer does not have it.',
          options,
        };
      if (item.reason === 'no_ai_estimate')
        return {
          happened: (
            <>
              <p>{item.handymanName} added work the estimate has no time for.</p>
              {marked}
            </>
          ),
          stopped: 'There is no estimate to measure it against, so it is yours to approve.',
          options,
        };
      const change = item.proposedMinutes - item.estimatedMinutes;
      const percent = item.estimatedMinutes
        ? Math.round((Math.abs(change) / item.estimatedMinutes) * 100)
        : null;
      return {
        happened: (
          <>
            <p>
              {item.handymanName} asked for {minutesLabel(item.proposedMinutes)} for one of the jobs; its
              estimate was {minutesLabel(item.estimatedMinutes)}
              {percent !== null && ` (${percent}% ${change >= 0 ? 'more' : 'less'})`}.
            </p>
            {marked}
          </>
        ),
        stopped: `He may move that time by ${item.maxSteps === 1 ? 'one step' : `${item.maxSteps} steps`} of ${item.stepMinutes} min himself. Beyond that it is yours to approve.`,
        options,
      };
    }
    case 'complaint':
      return {
        happened: (
          <>
            <p>A customer complained ({wordsOf(item.reason).toLowerCase()}).</p>
            {item.refundFailed && (
              <RefundFailed reason={item.refundFailed} pendingPence={item.pendingPence} />
            )}
          </>
        ),
        stopped: `It came to the desk ${timeLabel(item.since, now)}.`,
        options: item.job
          ? [
              'Look at the job and close it',
              'Refund up to £250 on the job, or send a larger one to the founder',
            ]
          : ['Answer the customer and close it'],
      };
    case 'refund':
      if (item.guarantee)
        return {
          happened: (
            <>
              <p>
                {item.amountPence
                  ? `We cancelled the job, so the Handy Guarantee gives back ${poundsLabel(item.amountPence)}, what is left of what the customer paid.`
                  : 'We cancelled the job. Earlier refunds have given back everything the customer paid, so nothing is left to give back.'}
              </p>
              {item.refundFailed && (
                <RefundFailed reason={item.refundFailed} pendingPence={item.pendingPence} guarantee />
              )}
            </>
          ),
          stopped: item.amountPence
            ? 'The payment provider has not confirmed the refund. It is owed at any amount.'
            : 'Nothing more goes back. Closing it checks that again first.',
          options: [item.amountPence ? 'Refund it' : 'Close it'],
        };
      return {
        happened: (
          <>
            <p>
              {item.held
                ? `An extra payment of ${poundsLabel(item.amountPence)} came in on a job another payment had already paid, so it bought nothing. This refund gives back that payment alone, and what was paid on the invoice stays.`
                : `A refund of ${poundsLabel(item.amountPence)} was asked for.`}
            </p>
            {item.refundFailed && (
              <RefundFailed reason={item.refundFailed} pendingPence={item.pendingPence} />
            )}
          </>
        ),
        stopped:
          item.assignee === 'founder'
            ? item.held && canManage
              ? 'Past £250 on the job it is the founder’s, so it is yours to decide.'
              : 'Past £250 on the job it is the founder’s. You can see it, and you do not decide it.'
            : `It came to the desk ${timeLabel(item.since, now)}. Up to £250 on the job it is yours.`,
        options:
          item.assignee === 'founder'
            ? item.held && canManage
              ? ['Refund it', 'Keep it held', 'Or give it to the desk']
              : ['Leave it with the founder']
            : ['Refund it', item.held ? 'Keep it held' : 'Decline it'],
      };
    case 'unallocated_payment':
      if (item.returned)
        return {
          happened: (
            <p>
              {poundsLabel(item.amountPence)} arrived for a version of the quote whose scope has changed
              since. It has been refunded.
            </p>
          ),
          stopped: 'Nothing is left to place. The quote’s scope still needs checking.',
          options: ['Check the scope'],
        };
      return {
        happened: <p>{poundsLabel(item.amountPence)} arrived and is not on a job yet.</p>,
        stopped: 'The money is received. It needs placing.',
        options: ['Place the money'],
      };
    case 'paid_without_date':
      return {
        happened: <p>The job is paid and has no date.</p>,
        stopped: `It has waited since ${timeLabel(item.since, now)}.`,
        options: ['Give it a date'],
      };
    case 'receipt_to_check':
      return {
        happened: (
          <>
            {item.photoUrl ? (
              <img src={item.photoUrl} alt={item.pricePhoto ? 'Price photo' : 'Receipt photo'} />
            ) : null}
            {item.pricePhoto ? (
              <p>
                A material on the quote was priced from a photo of the shelf price or the web page. Check the
                price against the photo. The receipt is owed once he buys it.
              </p>
            ) : item.material ? (
              <p>
                A receipt for {item.material.name} × {item.material.quantity} is waiting to be looked at. The
                handyman says he paid {poundsLabel(item.material.receiptUnitPence)} each,{' '}
                {poundsLabel(item.material.receiptUnitPence * item.material.quantity)} in all.
              </p>
            ) : (
              <p>A receipt is waiting to be looked at.</p>
            )}
          </>
        ),
        stopped: 'It does not hold the job up.',
        options: ['Mark it checked'],
      };
    case 'message_unsent':
      if (item.handymanPartyId)
        return {
          happened: (
            <p>
              Job notices to {item.customerName} cannot be delivered: their number is not on WhatsApp. This
              card closes when a notice reaches them.
            </p>
          ),
          stopped: 'They may not have seen job updates.',
          options: ['Call them and tell them what is waiting in their app'],
        };
      if (item.reason === 'photo_request_window_shut')
        return {
          happened: (
            <p>
              The handyman asked for photos or a video of the job, and WhatsApp is closed until the customer
              messages.
            </p>
          ),
          stopped: 'He is quoting from the description until they arrive.',
          options: ['Ask the customer for photos another way'],
        };
      if (item.reason.startsWith('handyman_changed_'))
        return {
          happened: (
            <p>
              This booked job was moved to another handyman and the customer could not be told (
              {wordsOf(item.reason.slice('handyman_changed_'.length)).toLowerCase()}). There is no approved
              template for that message.
            </p>
          ),
          stopped: 'They still expect the first handyman.',
          options: ['Ring the customer and tell them who is coming'],
        };
      if (item.reason.startsWith('day_move_link_'))
        return {
          happened: (
            <p>
              The customer was asked to choose another day and the link could not be sent (
              {wordsOf(item.reason.slice('day_move_link_'.length)).toLowerCase()}). There is no approved
              template for that message.
            </p>
          ),
          stopped: 'Their booking stands as it was until they choose.',
          options: ['Ring the customer, then send the link again from the job'],
        };
      if (unsentToHandyman(item))
        return {
          happened: (
            <p>
              A message to the handyman could not be delivered (
              {wordsOf(item.reason.slice(HANDYMAN_NOTICE_REFUSAL.length)).toLowerCase()}).
            </p>
          ),
          stopped: 'They may not have had it.',
          options: ['Call them'],
        };
      if (item.reason.startsWith(HANDYMAN_NOTICE_REFUSAL))
        return {
          happened: (
            <p>
              A job notice to the handyman could not be delivered (
              {wordsOf(item.reason.slice(HANDYMAN_NOTICE_REFUSAL.length)).toLowerCase()}).
            </p>
          ),
          stopped: 'He may not have seen the job update.',
          options: ['Check the job in his app or call him'],
        };
      return {
        happened: <p>A message to the customer could not be sent ({wordsOf(item.reason).toLowerCase()}).</p>,
        stopped: 'The customer has not had it.',
        options: ['Send it another way'],
      };
    case 'call_to_reconcile':
      return {
        happened: <p>A call is waiting to be reconciled.</p>,
        stopped: `It has waited since ${timeLabel(item.since, now)}.`,
        options: ['Reconcile the call'],
      };
    case 'payout_failed':
      return {
        happened: (
          <p>
            {item.failure === 'unreconciled'
              ? `The bank sent ${poundsLabel(item.sentPence ?? 0)} to ${item.handymanName} and the ledger holds ${poundsLabel(item.postedPence ?? 0)}.`
              : item.failure === 'outcome_unknown'
                ? `The bank gave no answer about ${item.handymanName}'s payment of ${poundsLabel(item.owedPence)}.`
                : `The bank refused ${item.handymanName}'s payment of ${poundsLabel(item.owedPence)} (${wordsOf(item.failure).toLowerCase()}).`}
          </p>
        ),
        stopped:
          item.failure === 'outcome_unknown'
            ? 'The payment is awaiting bank confirmation.'
            : `He is still owed it. ${item.attempts} ${item.attempts === 1 ? 'run has' : 'runs have'} tried.`,
        options:
          item.failure === 'unreconciled'
            ? ['Check the bank and the ledger, then resolve']
            : item.failure === 'outcome_unknown'
              ? ['Check the existing transfer with the bank; await confirmation before another payment']
              : [
                  'Fix the bank account or balance; the next run tries again',
                  'Record a bank transfer by hand',
                ],
      };
    case 'escalation':
      return {
        happened: (
          <p>
            The router sent a message to you before any reply but an acknowledgement:{' '}
            {item.escalations.map((word) => ESCALATION_WORDS[word]).join(', ')}.
          </p>
        ),
        stopped:
          'The customer has had the acknowledgement alone. Nothing more is sent until a person answers.',
        options: [
          'Take the thread over and answer the customer yourself',
          'Release it to the desk once it is safe to carry on, and mark it done',
        ],
      };
    case 'payment_failed':
      if (item.stage === 'plan')
        return {
          happened: (
            <p>
              The monthly fee of {poundsLabel(item.amountPence)} on the customer’s landlord plan was tried
              three times and failed.
            </p>
          ),
          stopped: 'Nothing is booked without asking them until it is paid.',
          options: ['Contact them to change their card', 'It clears itself when the month is paid'],
        };
      return {
        happened: (
          <p>
            The customer’s {item.stage} payment of {poundsLabel(item.amountPence)} failed after they paid at
            the checkout.
          </p>
        ),
        stopped:
          item.stage === 'deposit'
            ? 'The date they chose has been given back. Nothing is booked until they pay.'
            : 'The balance is still owed.',
        options: ['Contact the customer to pay again', 'It clears itself when a payment goes through'],
      };
    case 'anomaly':
      return {
        happened: (
          <p>
            {item.check === 'refund_after_payout'
              ? `The customer had ${poundsLabel(item.actualPence)} back after the handyman was paid for the job.`
              : item.check === 'agreed_band_unproven'
                ? `The record cannot show the route band the customer was charged, so the handyman's agreed pay takes ${poundsLabel(item.actualPence)} of route band from the quote as it stands (nothing is held for it). Check it is right.`
                : item.check === 'pay_differs_from_agreed'
                  ? `The handyman agreed to ${poundsLabel(item.expectedPence)} for the job. The current quote works out to ${poundsLabel(item.actualPence)}. Sign-off approved the agreed figure.`
                  : `The handyman was sent ${poundsLabel(item.actualPence)} for the job, more than the ${poundsLabel(item.expectedPence)} the customer has paid.`}
          </p>
        ),
        stopped: 'Nothing is reversed or held back on its own. A person decides.',
        options: item.payoutId
          ? ['Reverse the payout if it should not stand', 'Mark it done if it stands']
          : ['Check the job’s money and mark it done'],
      };
    case 'below_paid':
      return {
        happened: (
          <p>
            The customer tried to accept extra work for a new total of {poundsLabel(item.proposedTotalPence)},
            less than the {poundsLabel(item.paidPence)} already paid.
          </p>
        ),
        stopped: 'It was not accepted. The customer was told Handy will be in touch.',
        options: ['Talk to the customer and the handyman', 'Mark it done once it is settled'],
      };
    case 'held':
      if (item.reason === 'quote_not_sent') return unsentQuoteContext(item.unsentQuote);
      if (item.reason === 'quote_review' && item.review)
        return {
          happened: <HeldPriceFacts review={item.review} />,
          stopped:
            'No price has gone to the customer: they were told we will have a look. It goes when you send it.',
          options: [
            'Send the price as it stands',
            'Change a line’s time or take a line off, read the new price, then send it',
          ],
        };
      if (item.reason === 'gas_card_check')
        return {
          happened: <p>He sent his Gas Safe card from the app.</p>,
          stopped: 'He gets no gas work from this card until you have checked it against the register.',
          options: [
            'Open his page and check the card',
            'Close this without checking, and the card is not accepted',
          ],
        };
      if (item.reason === 'gas_card_lapsed')
        return {
          happened: <p>This gas job is booked on a handyman whose Gas Safe card has lapsed.</p>,
          stopped: 'The booking stands until you change it: he must not do the gas work.',
          options: ['Give the job to someone else, or move it', 'Tell the customer if the day changes'],
        };
      if (item.reason === 'quote_economics')
        return {
          happened: (
            <div>
              <p>The quote does not meet the contribution floor, or its cost assumptions are invalid.</p>
              {item.economics?.contributionPence !== undefined && (
                <p>
                  Contribution: {poundsLabel(item.economics.contributionPence)} after expected variable costs.
                </p>
              )}
            </div>
          ),
          stopped: item.economics?.grandfathered
            ? 'The existing price and agreed pay are being honored. Review the shortfall; new prices still require £20 and 20% contribution.'
            : 'The quote cannot be issued or paid until it meets both £20 and 20% contribution. An issued price stays fixed.',
          options: [
            'Review the scope, agreed costs and pricing configuration',
            'Prepare an explicit replacement offer if needed',
          ],
        };
      if (item.reason === 'desk_model_unavailable')
        return {
          happened: (
            <div>
              <p>
                The desk cannot answer customers.{' '}
                {item.deskModel?.status === 402
                  ? 'The model account is out of credit.'
                  : item.deskModel?.status === 401 || item.deskModel?.status === 403
                    ? 'The model account refused its key.'
                    : "The model provider is refusing the desk's requests."}
                {item.deskModel && ` (status ${item.deskModel.status})`}
              </p>
              {item.deskModel && (
                <p>
                  {item.deskModel.conversations === 1
                    ? '1 conversation is waiting on it.'
                    : `${item.deskModel.conversations} conversations are waiting on it.`}
                </p>
              )}
            </div>
          ),
          stopped:
            'Each customer has had the holding line once and nothing else. Trying again will not help until the account is fixed.',
          options: [
            'Top up or fix the model account',
            'Answer the waiting customers by hand; this card clears itself when the desk next answers',
          ],
        };
      if (item.reason === 'quote_frozen')
        return {
          happened: (
            <div className="hs-stack">
              <p>
                The customer has a quote and said something that may change the work. Her quote is hidden from
                her page and she cannot pay until this is decided.
              </p>
              {item.recovery && <blockquote>{item.recovery.request}</blockquote>}
              {item.recovery?.alsoAsked && (
                <>
                  <p>Closing this card also settles what else she said about the work:</p>
                  {item.recovery.alsoAsked.map((asked, index) => (
                    <blockquote key={index}>{asked}</blockquote>
                  ))}
                </>
              )}
            </div>
          ),
          stopped:
            'Her quote page says it is being updated and checkout is closed. Nothing re-prices it while this card is open.',
          options: [
            'Read her message against the quoted work, then answer her or requote the job',
            'Close this card once it is settled: her quote opens again as it stands',
          ],
        };
      if (item.recovery)
        return {
          happened: (
            <div className="hs-stack">
              <p>{wordsOf(item.recovery.failureKind)}.</p>
              <blockquote>{item.recovery.request}</blockquote>
              {item.recovery.originalMessage && item.recovery.originalMessage !== item.recovery.request && (
                <p>Original message: {item.recovery.originalMessage}</p>
              )}
              {item.recovery.outgoingStatus && <p>Stored outgoing status: {item.recovery.outgoingStatus}</p>}
              {item.recovery.outgoingMessage && <p>Outgoing message: {item.recovery.outgoingMessage}</p>}
              {item.recovery.reason && <p>{item.recovery.reason}</p>}
              {item.recovery.attempts && <p>Attempts: {item.recovery.attempts}</p>}
              {item.recovery.evidence.map((evidence, index) => (
                <p key={index}>{evidence}</p>
              ))}
              <p>
                Owner: {item.assignee === 'founder' ? 'Founder' : 'Desk'} (role). Notification not recorded.
                Human acknowledgement not recorded.
              </p>
              <p>Conversation control: {item.recovery.control}.</p>
              {item.recovery.contactStopped && <p>Customer asked to stop. Keep contact silent.</p>}
              {item.reviewDueAt && (
                <p>
                  Review by{' '}
                  {new Date(item.reviewDueAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })}.
                </p>
              )}
            </div>
          ),
          stopped: 'The request remains unresolved. Creating this card did not answer the customer.',
          options: item.recovery.contactStopped
            ? [
                'Review the request and failure evidence while retaining the opt-out',
                'Record the actual disposition without contacting the customer',
              ]
            : item.recovery.nextAction === 'reconcile_delivery'
              ? [
                  'Check provider evidence before deciding what to do; an unknown outcome does not authorize resending',
                  'Record the actual disposition when settled',
                ]
              : [
                  'Review the original request and evidence, then arrange a human answer',
                  'Record what you did before closing this card',
                ],
        };
      if (item.reason === 'customer_media_review' || item.reason === 'customer_media_review_overdue')
        return {
          happened: (
            <p>
              Customer media needs review.
              {item.reviewDueAt &&
                ` Review by ${new Date(item.reviewDueAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })}.`}
            </p>
          ),
          stopped:
            item.reason === 'customer_media_review_overdue'
              ? 'The review deadline passed; this is with the founder.'
              : 'The customer has been told the photo or video is being checked.',
          options: [
            'Open the job and describe the media in the conversation',
            'Answer the customer and release the media review item',
          ],
        };
      if (item.reason === 'completion_validation_failed')
        return {
          happened: <CompletionCheckFacts item={item} now={now} />,
          // Its facts say what happens to the invoice, and its buttons are its options.
          stopped: '',
          options: [],
        };
      if (item.reason === 'commercial_acceptance_pullback')
        return {
          happened: (
            <div>
              <p>
                Quote acceptance fell below the standard-price comparison. The affected pricing factor has
                automatically been halved for new offers.
              </p>
              {item.commercialPullback && (
                <p>
                  {wordsOf(item.commercialPullback.factor)} now uses {item.commercialPullback.scaleBps / 100}%
                  of the original movement. Paid offers: {item.commercialPullback.treatmentPaid}/
                  {item.commercialPullback.treatmentViewed} viewed, compared with{' '}
                  {item.commercialPullback.controlPaid}/{item.commercialPullback.controlViewed} at standard
                  prices.
                </p>
              )}
            </div>
          ),
          stopped: 'Existing quotes and bookings keep their prices.',
          options: ['Review the pricing comparison', 'Press Got it once you have checked it'],
        };
      if (item.reason === 'call_task')
        return {
          happened: (
            <div>
              <p>New lead: ring them.</p>
              {item.callTask && <LeadCall task={item.callTask} />}
              <p>
                {item.callTask &&
                  ` Due ${new Date(item.callTask.dueAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })}${item.callTask.outOfHours ? ', the next working morning' : ''}.`}
                {item.callTask &&
                  item.callTask.mediaCount > 0 &&
                  ` ${item.callTask.mediaCount} photo or video sent.`}
                {item.callTask &&
                  item.callTask.formFields.length > 0 &&
                  ` Web form: ${item.callTask.formFields.join(', ')}.`}
              </p>
            </div>
          ),
          stopped: 'The desk keeps scoping in chat; your call is the first human touch.',
          options: ['Ring them from the desk', 'Mark it done if they asked not to be called'],
        };
      if (item.reason === 'callback_booked' || item.reason === 'call_back_now')
        return {
          happened: (
            <p>
              {item.reason === 'call_back_now' ? 'Call back now.' : 'Callback booked for Ben.'}
              {item.callback &&
                ` ${new Date(item.callback.startsAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })}`}
            </p>
          ),
          stopped: 'The customer is waiting for a human call.',
          options: ['Call the customer', 'Mark it done after the call'],
        };
      if (item.reason === 'email_attachment_inbox')
        return {
          happened: <p>attachment received by email that was not imported, open in the inbox</p>,
          stopped:
            'Photos and videos are imported; this one was too large, too many, or not a photo or video. The customer’s message is still handled.',
          options: ['Open the email in the inbox', 'Mark it done after reviewing the attachment'],
        };
      if (item.reason === 'which_job' && item.turnId)
        return {
          happened: (
            <HeldMessage
              turnId={item.turnId}
              now={now}
              closeLabel={slim ? 'Close, I answered' : 'Close, I have answered her'}
            />
          ),
          stopped: 'She has more than one live job and the message names none, so no handyman has it yet.',
          options: [
            'Put it on the job it is about, while it is live',
            'Mark it done once you have answered her',
          ],
        };
      if (item.reason === 'early_start_unanswered')
        return {
          happened: (
            <p>
              The handyman has been at the door and the customer has not asked us to start inside her 14 days.
              She was sent the Yes message when he arrived.
            </p>
          ),
          stopped: 'He has not started: starting inside the 14 days needs her yes.',
          options: [
            'Ring her for the yes, then mark it done',
            'Move the visit past the 14 days',
            'Cancel the job from its page: everything she paid is refunded',
          ],
        };
      if (item.reason === 'date_clash')
        return {
          happened: <p>This job is booked on a day the handyman has since taken off.</p>,
          stopped: 'The booking stands: the customer still expects him that day.',
          options: [
            'Agree a new day with the customer and the handyman, and move the booking',
            'Or confirm with the handyman that he will do it after all',
          ],
        };
      if (item.reason === 'address_missing')
        return {
          happened: <p>The customer paid with only a postcode and has still not given the full address.</p>,
          stopped: 'The handyman cannot set off, and the final invoice cannot go, without it.',
          options: ['Ring them for the address', 'Ask them to add it on their booking link'],
        };
      if (item.reason === 'address_outside_quote')
        return {
          happened: (
            <p>
              The customer gave an address outside the area their quote was priced for. It was not saved, and
              the price has not changed.
            </p>
          ),
          stopped: 'The job has no address from that attempt.',
          options: ['Ring them to check where the job is', 'Agree what happens if it is further away'],
        };
      if (item.reason === 'late_visit')
        return {
          happened: (
            <p>
              The handyman is running late and may not be able to fit this home visit into today. Its tenants
              are texted that.
            </p>
          ),
          stopped: 'A home visit has no date picker: the booking stands until you change it.',
          options: [
            'Speak to the tenant, and give the visit another day from the landlord’s page',
            'Or confirm with the handyman that he will still get there today',
          ],
        };
      if (item.reason === 'late_visit_untold')
        return {
          happened: (
            <p>The handyman is running late for a home visit, and a tenant’s text about it did not go.</p>
          ),
          stopped: 'The tenant still expects him at the time they were given.',
          options: ['Call the tenant and say how late he is', 'Mark it done once they know'],
        };
      if (item.reason === 'night_visit_more')
        return {
          happened: (
            <p>
              A night visit made the home safe, and the handyman filed a video of what is left to fix. Handy
              could not price it from the video.
            </p>
          ),
          stopped: 'The repair is not booked until you price it from the video and book it in working hours.',
          options: ['Price it by hand from the job', 'Mark it done once its price has gone'],
        };
      if (item.reason === 'night_visit_unpaid')
        return {
          happened: (
            <p>
              A handyman was sent to a night make-safe visit before the landlord’s card charge for it was
              paid: the card provider had not answered, or the money came too late to count.
            </p>
          ),
          stopped:
            'The card is not charged again for the visit. If the charge goes through, this clears itself.',
          options: [
            'Check the charge with the card provider',
            'Ask the landlord to pay if it did not go through, then mark it done',
          ],
        };
      if (item.reason === 'tree_work_priced_by_hand')
        return {
          happened: (
            <p>
              A customer asked for tree work, which the desk does not price. It waits for you to price it by
              hand on the quote card and place the tree team.
            </p>
          ),
          stopped:
            'The desk does not price tree work: pricing it and placing the tree team are two steps, both yours.',
          options: ['Price it by hand from the job', 'Mark it done once its price has gone'],
        };
      if (item.reason === 'visit_finding_unpriced')
        return {
          happened: (
            <p>
              Handy could not price a repair for a landlord: one a home visit found, or one they asked for.
            </p>
          ),
          stopped: 'The landlord has no price for the repair until you send one.',
          options: ['Price it by hand from the job', 'Mark it done once its price has gone'],
        };
      if (item.reason === 'late_no_day')
        return {
          happened: (
            <p>
              The handyman is running late and can no longer fit this visit into today. The customer has been
              told, but has no date picker for it.
            </p>
          ),
          stopped: 'The booking stands until you agree another time with them.',
          options: [
            'Call the customer and agree another time',
            'Or confirm with the handyman that he will still get there today',
          ],
        };
      if (item.reason === 'late_start')
        return {
          happened: <p>The booked start has passed and the handyman has not set off.</p>,
          stopped: 'Nothing is held: the customer is expecting him.',
          options: ['Call or message the handyman', 'It clears itself when he sets off or the booking moves'],
        };
      if (item.reason === 'complaint_with_handyman')
        return {
          happened: (
            <p>
              A customer is not happy with work done. It has gone to the handyman who did the job, and she was
              told he will be in touch.
            </p>
          ),
          stopped: 'Nothing is held: the handyman has it and deals with it.',
          options: [
            'Read the job’s messages to see how he is getting on',
            'Press Got it once you have seen it',
          ],
        };
      if (item.reason === 'regulated_work')
        return {
          happened: <p>A customer asked about gas or other regulated work. We sent them our line on it.</p>,
          stopped: 'Nothing is held: the desk carries on with any other work they asked for.',
          options: [
            'Read the conversation in case you want to refer someone',
            'Press Got it once you have seen it',
          ],
        };
      if (item.reason === 'lead_flag')
        return {
          happened: (
            <div>
              <p>The desk noted this for you and carried on with the customer.</p>
              {item.leadFlagNotes?.map((note, index) => (
                <p key={index}>{note}</p>
              ))}
            </div>
          ),
          stopped: 'Nothing is held: the desk carries on with the conversation.',
          options: ['Read the conversation if you want the detail', 'Press Got it once you have seen it'],
        };
      if (item.reason === 'visit_needed')
        return {
          happened: (
            <div>
              <p>The handyman cannot quote this without seeing the job.</p>
              {item.visit && (
                <p>
                  {VISIT_WHY_WORDS[item.visit.why]}
                  {item.visit.lineDescription ? ` · ${item.visit.lineDescription}` : ' · the whole job'}
                </p>
              )}
            </div>
          ),
          stopped: 'His quote waits until you decide. The customer has not been told.',
          options: [
            'Arrange a visit with the customer and the handyman',
            'Or ask him to quote it as it is, or to ask the customer for photos',
            'Mark it done with what you decided',
          ],
        };
      if (item.reason === 'quote_wait')
        return {
          happened: (
            <div>
              <p>A customer was told their price was on its way and it has not been sent.</p>
              {item.quoteWait && <p>{waitedWords(item.quoteWait.waitingSince, now)}</p>}
            </div>
          ),
          stopped: 'The quote is still with a handyman, or with nobody. The customer is waiting to hear.',
          options: [
            'Chase the handyman, or price it yourself',
            'Message the customer if it will be a while longer',
            'It clears itself when the quote is sent',
          ],
        };
      if (item.reason === 'no_bookable_dates' && item.tenantsRepair)
        return {
          happened: (
            <p>
              A landlord opened the price for a tenant’s repair, and none of the tenant’s days can be booked.
            </p>
          ),
          stopped:
            'The landlord cannot book until one can: the days have passed, are full, or are too short.',
          options: [
            'Ask the tenant for other days',
            'Or open one of their days with a handyman who can do it',
          ],
        };
      if (item.reason === 'no_bookable_dates')
        return {
          happened: <p>A customer opened their quote and the handyman’s diary has no day to offer.</p>,
          stopped: 'The customer cannot book until a day opens: the quote page asks them to message us.',
          options: [
            'Check his working days and days off, and open the days he can do',
            'Or place the job with another handyman',
          ],
        };
      if (CALL_CARDS[item.reason]) {
        const card = CALL_CARDS[item.reason]!;
        return {
          happened: (
            <div>
              <p>{card.happened}</p>
              {item.callWords && <p style={{ whiteSpace: 'pre-wrap' }}>{item.callWords}</p>}
            </div>
          ),
          stopped: card.stopped,
          options: card.options,
        };
      }
      return {
        happened: <p>The desk held this for a person: {wordsOf(item.reason).toLowerCase()}.</p>,
        stopped: 'It goes no further until someone decides.',
        options: ['Open the job and decide'],
      };
  }
}

/** A quote drafted and never sent: what it holds, why it can or cannot go, and what each choice does. */
function unsentQuoteContext(quote: UnsentQuote | undefined): Context {
  if (!quote)
    return {
      happened: <p>This quote has since been sent, closed or replaced.</p>,
      stopped: 'There is nothing to decide. The card clears itself within a few minutes.',
      options: [],
    };
  const drafted = new Date(quote.draftedAt).toLocaleDateString('en-GB', {
    timeZone: 'Europe/London',
    day: 'numeric',
    month: 'long',
  });
  const sendable = SENDABLE_UNSENT_QUOTE_STATES.includes(quote.state);
  const sent = quote.state === 'sent_not_their_home';
  const stopped = {
    ready: quote.handymanName
      ? `${quote.handymanName} holds this job. The customer has not been sent this price. Sending approves it in your name.`
      : 'The customer has not been sent a price. Sending gives them their quote page to book from.',
    not_gone: 'It is approved, and its link has not reached the customer.',
    undeliverable: 'The message could not be delivered and will not be tried again, so it cannot be sent.',
    no_address: 'There is no phone number or email address for the customer, so it cannot be sent yet.',
    nobody_fits:
      'No approved, insured handyman covers this job’s trades, accreditations and area, so nobody could be booked. It cannot be sent yet.',
    sent_back: 'The handyman sent it back to be redrafted, so it cannot be sent as it is.',
    work_changed: 'The work changed after it was priced, so it cannot be sent as it is.',
    job_ended: 'The job is finished or closed, so it cannot be sent.',
    not_their_home:
      'This is a tenant’s repair, and the tenant no longer rents this home from the landlord who would pay. It cannot be sent.',
    awaiting_days:
      'This is a tenant’s repair, and the price waits until the tenant says when they are in. It cannot be sent yet.',
    sent_not_their_home:
      'This is a tenant’s repair. The tenant no longer rents this home from the landlord who was sent the price, so their page takes no payment. If they try to pay, it says our team will be in touch.',
  }[quote.state];
  return {
    happened: (
      <div className="hs-stack">
        <p>
          This quote was drafted on {drafted} and {sent ? 'has been sent' : 'has not been sent'}.
        </p>
        <ul>
          {quote.lines.map((line, index) => (
            <li key={index}>
              {line.description}: {poundsLabel(line.pence)}
            </li>
          ))}
        </ul>
        <p>
          <b>Quote total: {poundsLabel(quote.totalPence)}</b>
        </p>
        {quote.openQuestions && (
          <>
            <p>The draft left these questions open:</p>
            <ul>
              {quote.openQuestions.map((question) => (
                <li key={question}>{question}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    ),
    stopped,
    options: [
      ...(sendable ? ['Send the quote to the customer'] : []),
      sent
        ? 'Close this card once you have been in touch: nothing is sent from here'
        : 'Close it without sending: the job stays open and the customer hears nothing',
    ],
  };
}

/** How long a customer has waited for their price: "Waiting 1 hour 35 minutes, since 10:05." */
function waitedWords(waitingSince: string, now: Date): string {
  const since = new Date(waitingSince);
  const minutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [
    ...(hours ? [`${hours} hour${hours === 1 ? '' : 's'}`] : []),
    ...(rest || !hours ? [`${rest} minute${rest === 1 ? '' : 's'}`] : []),
  ];
  const at = since.toLocaleString('en-GB', {
    timeZone: 'Europe/London',
    ...(minutes >= 12 * 60 ? { weekday: 'short' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Waiting ${parts.join(' ')}, since ${at}.`;
}

/** What a call card says: what happened on the call, what it stopped, and what Ben can do. */
export const CALL_CARDS: Readonly<Record<string, { happened: string; stopped: string; options: string[] }>> =
  {
    call_fit_uncertain: {
      happened:
        'A call ended without a clear fit: the name, the postcode, the job, or your yes to it is missing.',
      stopped:
        'The call is not handed to chat scoping until you confirm it. A general photo or video request may have gone.',
      options: ['Confirm the call facts below', 'Mark it done if it needs nothing'],
    },
    call_not_fit: {
      happened: 'A call was read as work we do not take.',
      stopped: 'Nothing was sent to the customer after the call.',
      options: ['Tell the customer yourself', 'Confirm the call facts below if it does fit'],
    },
    post_call_follow_up_waiting: {
      happened:
        'The follow-up after a call could not go: no WhatsApp or text reaches this number, or you hold the thread.',
      stopped: 'The customer has had nothing since the call.',
      options: ['Follow the call up yourself', 'Mark it done after you have'],
    },
    call_handoff_failed: {
      happened: 'The follow-up after a call failed to send.',
      stopped: 'It is tried again; until it goes the customer has had nothing since the call.',
      options: ['Follow the call up yourself', 'Mark it done after you have'],
    },
    call_template_unconfigured: {
      happened: 'The customer missed your call, and the template to tell them is not approved yet.',
      stopped: 'They have not been told you rang.',
      options: ['Message them yourself', 'Mark it done after you have'],
    },
    withheld_call: {
      happened: 'A withheld number rang. What they said on the call or voicemail is below.',
      stopped: 'There is no number to ring or text back.',
      options: ['Mark it done once you have dealt with it'],
    },
    outreach_call_ready: {
      happened:
        'A partner or a friend a customer referred answered the outreach email and is ready for a call.',
      stopped: 'The agent has done the messaging and will not write to them again: the call is yours.',
      options: ['Ring them', 'Mark it done after you have'],
    },
    call_on_handyman_job: {
      happened: 'You took a call about a job a handyman holds. What was said is below.',
      stopped: 'Nothing was sent and the handyman has not been told: follow it up.',
      options: ['Pass it to the handyman or reply to the customer', 'Mark it done after the follow-up'],
    },
  };

/**
 * A refund out on its card that the payment provider refused whole: it is never asked for again, so Ben
 * refunds it another way and closes the card. Any other reason while a refund is out, `REFUND_PENDING`,
 * is one the provider may still make.
 */
const refusedOut = (reason: string | undefined, pendingPence: number | undefined) =>
  pendingPence !== undefined &&
  reason !== undefined &&
  reason !== REFUND_PENDING &&
  reason !== EARLIER_REFUND_OUTSTANDING;

/** Why the last refund tried on a card did not go back to the customer, or why it waits. */
function RefundFailed({
  reason,
  pendingPence,
  guarantee = false,
}: {
  reason: string;
  pendingPence?: number;
  /** A refund we owe, which gives back what is left when tried; any other asks for its amount in full. */
  guarantee?: boolean;
}) {
  return (
    <p className="hs-alert">
      {pendingPence !== undefined && refusedOut(reason, pendingPence)
        ? `The payment provider refused this refund of ${poundsLabel(pendingPence)}. Refund it another way, then close this card.`
        : pendingPence !== undefined
          ? `A refund of ${poundsLabel(pendingPence)} may already have gone back. Try it again for that amount.`
          : reason === REFUND_PARTIAL
            ? 'Part of the last refund went back and is in the books. The rest did not go: trying again gives back only what is left.'
            : reason === EARLIER_REFUND_HANDLED
              ? 'The last try waited: an earlier refund on this job was refunded another way and is not in the books, so what is left to give back is not known here.'
              : reason === EARLIER_REFUND_OUTSTANDING
                ? `The last try waited for an earlier refund on this job that the payment provider had not settled. ${
                    guarantee
                      ? 'Trying again gives back only what is left.'
                      : 'Trying again asks for the amount in full, and is refused if less than that is left to give back.'
                  }`
                : `The last refund did not go through (${wordsOf(reason).toLowerCase()}). Nothing was refunded.`}
    </p>
  );
}

/** The held message, the jobs it was held between, the action that puts it on a live one, and Done. */
function LeadCall({ task }: { task: NonNullable<Extract<ExceptionItem, { kind: 'held' }>['callTask']> }) {
  const call = usePost('deskLeadCall', { conversationId: task.conversationId }, ['deskCalls']);
  return (
    <div className="hs-stack" id={`lead-${task.conversationId}`}>
      {task.contact.map((contact) => (
        <p key={contact.kind + contact.value}>{contact.value}</p>
      ))}
      <p id={task.firstTurnId ? `turn-${task.firstTurnId}` : undefined} style={{ whiteSpace: 'pre-wrap' }}>
        {task.message}
      </p>
      {task.media.map((media) =>
        media.url ? (
          <a key={media.documentId} href={media.url} target="_blank" rel="noreferrer">
            Open enquiry media
          </a>
        ) : (
          <p key={media.documentId}>Enquiry media unavailable</p>
        ),
      )}
      <p className="hs-tiny hs-mut">
        <a href={`#lead-${task.conversationId}`}>Conversation {task.conversationId}</a>
        {task.firstTurnId && (
          <>
            {' '}
            · <a href={`#turn-${task.firstTurnId}`}>Opening message</a>
          </>
        )}
      </p>
      <Button disabled={call.isPending} onClick={() => call.mutate({})}>
        Call lead
      </Button>
      {call.isError && <p role="alert">The call did not go through. Try again.</p>}
      {call.data && <p role="status">Ringing Ben through the Handy number.</p>}
    </div>
  );
}

function HeldMessage({ turnId, now, closeLabel }: { turnId: string; now: Date; closeLabel: string }) {
  const held = useRoute('deskHeldTurn', { turnId });
  const route = usePost('deskRouteHeldTurn', { turnId }, ['deskExceptions']);
  const done = usePost('deskCloseHeldTurn', { turnId }, ['deskExceptions']);
  const [note, setNote] = useState('');
  const busy = route.isPending || done.isPending;
  if (held.isPending) return <Loading label="Loading her message" />;
  if (held.isError) return <Failed what="her message" onRetry={() => void held.refetch()} />;
  return (
    <>
      {held.data.materialReviewRequired && (
        <p>
          Scope review: approved quotes are paused until you assign or dismiss this change. Assigning it keeps
          that job paused for scope review.
        </p>
      )}
      <ul aria-label="Her message" className="hs-stack">
        {held.data.messages.map((message) => (
          <li key={message.id}>
            <p style={{ whiteSpace: 'pre-wrap' }}>{message.body}</p>
            <p className="hs-tiny hs-mut">
              {timeLabel(message.at, now)}
              {message.photos > 0 && `, ${plural(message.photos, 'photo')}`}
            </p>
          </li>
        ))}
      </ul>
      <ul aria-label="Her jobs" className="hs-stack">
        {held.data.jobs.map((job) => (
          <li key={job.jobId} className="hs-row">
            <span>{job.title}</span>
            {held.data.routableJobIds.includes(job.jobId) ? (
              <Button
                variant="ghost"
                block={false}
                disabled={busy}
                onClick={() => route.mutate({ jobId: job.jobId })}
              >
                Put it on this job
              </Button>
            ) : (
              <span className="hs-tiny hs-mut">
                {held.data.attributedJobId === job.jobId
                  ? 'Assigned; disposition required'
                  : 'No longer live'}
              </span>
            )}
          </li>
        ))}
      </ul>
      <div>
        <label>
          How you settled it
          <textarea value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <Button
          variant="ghost"
          block={false}
          disabled={busy || !note.trim()}
          onClick={() => done.mutate({ note: note.trim() })}
        >
          {closeLabel}
        </Button>
      </div>
      {(route.isError || done.isError) && (
        <p role="alert" className="hs-alert">
          That did not go through. Try again.
        </p>
      )}
    </>
  );
}

interface Action {
  label: string;
  key: 'resolveException' | 'reassignException' | 'closeAsSpam';
  body:
    | {
        resolution: ExceptionResolution | 'confirm_opt_out' | 'decline_opt_out';
        reply?: true;
        note?: string;
        /** The held price he was shown: a version replaced since is refused. */
        versionId?: string;
      }
    | { to: 'desk' }
    | { reoffer: true }
    | Record<string, never>;
  /** What Ben must give before it can be sent: how he settled it, or who takes the job. */
  needs?: 'note' | 'handyman';
  /** Approves a reply held for him: it carries his changes to the words, and a note only if he gave one. */
  sendsReply?: true;
}

const takeIt = (): Action[] => [
  { label: 'Take it from the founder', key: 'reassignException', body: { to: 'desk' } },
];

/**
 * A held question or an escalation closes one of two ways, and the button says which (ruling 38,
 * "release or answer"): done, with nothing sent to the customer, or his note sent on as the answer.
 */
const closeOrAnswer = (noteToClose: boolean): Action[] => [
  {
    label: 'Close, nothing sent',
    key: 'resolveException',
    body: { resolution: 'cleared' },
    ...(noteToClose ? { needs: 'note' as const } : {}),
  },
  {
    label: 'Send my answer to the customer',
    key: 'resolveException',
    body: { resolution: 'cleared', reply: true },
    needs: 'note',
  },
];

/** A held payment's refund declined: the money stays held, and its money card comes back. */
const keepItHeld: Action = {
  label: 'Keep it held',
  key: 'resolveException',
  body: { resolution: 'declined' },
};

/** Closing a card whose refund is out, once Ben has refunded it another way: nothing is sent. */
const HANDLED_ANOTHER_WAY = 'Close, handled another way';

/**
 * While a refund is out on the card, it closes only as refunded, for that same amount: it may still go
 * back. One the provider refused whole is never asked for again, so it closes only once Ben has refunded
 * it another way, which sends nothing.
 */
function actionsFor(item: ExceptionItem, canManage: boolean): Action[] {
  const choices = choicesFor(item, canManage);
  if ((item.kind !== 'complaint' && item.kind !== 'refund') || item.pendingPence === undefined)
    return choices;
  if (!choices.length) return choices;
  const refused = refusedOut(item.refundFailed, item.pendingPence);
  const others = choices.filter((next) => next.key !== 'resolveException');
  if (!refused)
    return [
      ...others,
      ...choices.filter(
        (next) =>
          next.key === 'resolveException' && 'resolution' in next.body && next.body.resolution === 'refunded',
      ),
    ];
  return [
    ...others,
    {
      label: HANDLED_ANOTHER_WAY,
      key: 'resolveException',
      body: { resolution: 'cleared' },
      ...(item.kind === 'complaint' ? { needs: 'note' as const } : {}),
    },
  ];
}

function choicesFor(item: ExceptionItem, canManage: boolean): Action[] {
  // A late start is watched, not decided: it clears itself when he sets off or the booking moves.
  if (item.kind === 'held' && item.reason === 'late_start') return [];
  // A held message carries its own actions on the card (`HeldMessage`).
  if (item.kind === 'held' && item.turnId) return [];
  if (item.assignee === 'founder') {
    if (!canManage) return [];
    if (item.kind === 'held' || item.kind === 'unassigned') return takeIt();
    // Theirs to decide: giving it back or keeping it held leads, and handing it to the desk follows.
    if (item.kind === 'refund' && item.held) return [done(item), keepItHeld, ...takeIt()];
    return [...takeIt(), item.kind === 'complaint' ? { ...done(item), needs: 'note' } : done(item)];
  }
  // A failed completion check has its own buttons (`CompletionCheckActions`) and no close.
  if (isCompletionCheck(item)) return [];
  // A note asks nothing of him, so reading it is all it takes to close.
  if (isNoteItem(item))
    return [{ label: 'Got it', key: 'resolveException', body: { resolution: 'cleared' } }];
  if (item.kind === 'held' && item.reason === 'quote_not_sent') return unsentQuoteChoices(item.unsentQuote);
  if (item.kind === 'unassigned' && item.reason === 'night_visit')
    return [{ ...done(item), label: 'Close, it is sorted' }];
  if (item.kind === 'unassigned' && item.treeWork)
    return [{ label: 'Give it to this handyman', key: 'reassignException', body: {}, needs: 'handyman' }];
  if (item.kind === 'unassigned')
    return [
      { label: 'Give it to this handyman', key: 'reassignException', body: {}, needs: 'handyman' },
      { label: 'Offer it round again', key: 'reassignException', body: { reoffer: true } },
    ];
  if (item.kind === 'complaint')
    return [
      { label: 'Close, no refund', key: 'resolveException', body: { resolution: 'cleared' }, needs: 'note' },
    ];
  if (item.kind === 'refund' && item.guarantee)
    return [item.amountPence ? done(item) : { ...done(item), label: NOTHING_LEFT }];
  if (item.kind === 'refund' && item.held) return [done(item), keepItHeld];
  if (item.kind === 'refund')
    return [
      done(item),
      { label: 'Refuse the refund', key: 'resolveException', body: { resolution: 'declined' } },
    ];
  if (item.kind === 'held' && item.reason === 'accepted_offer_review')
    return [
      { label: 'Give it to this handyman', key: 'reassignException', body: {}, needs: 'handyman' },
      { label: 'Offer it round again', key: 'reassignException', body: { reoffer: true } },
      { ...done(item), needs: 'note' },
    ];
  if (item.kind === 'held' && item.recovery?.communicationReview?.requiresConfirmation) {
    const kind = item.recovery.communicationReview.proposedKind;
    return [
      ...(kind === 'call_only' || kind === 'calls_allowed' || kind === 'all_contact'
        ? [
            {
              label:
                kind === 'call_only'
                  ? 'Confirm no calls'
                  : kind === 'calls_allowed'
                    ? 'Confirm calls allowed'
                    : 'Confirm stop all contact',
              key: 'resolveException' as const,
              body: { resolution: 'confirm_opt_out' as const },
              needs: 'note' as const,
            },
          ]
        : []),
      {
        label: kind === 'calls_allowed' ? 'Keep no calls' : 'Decline opt-out',
        key: 'resolveException',
        body: { resolution: 'decline_opt_out' },
        needs: 'note',
      },
    ];
  }
  if (item.kind === 'held' && item.recovery?.closureProposed)
    return [
      {
        label: 'Close the conversation',
        key: 'resolveException',
        body: { resolution: 'approved' },
        needs: 'note',
      },
      { label: 'Keep it open', key: 'resolveException', body: { resolution: 'declined' }, needs: 'note' },
    ];
  if (item.kind === 'held' && item.recovery?.sendProposed)
    return [
      {
        label: 'Release reply to customer',
        key: 'resolveException',
        body: { resolution: 'approved' },
        sendsReply: true,
      },
      { label: 'Do not send it', key: 'resolveException', body: { resolution: 'declined' }, needs: 'note' },
    ];
  if (item.kind === 'held' && item.recovery?.failureKind === 'unresolved_hold') return closeOrAnswer(true);
  // No close: a held price ends only by being sent or changed, or the customer would get none.
  if (item.kind === 'held' && item.reason === 'quote_review')
    return item.review
      ? [
          {
            label: `Send at ${poundsLabel(item.review.totalPence)}`,
            key: 'resolveException',
            body: { resolution: 'approved', versionId: item.review.versionId },
          },
        ]
      : [];
  if (item.kind === 'held') {
    const spam = item.recovery?.senderToIgnore;
    return [
      { ...done(item), needs: 'note' },
      ...(spam
        ? [
            {
              label: `Spam: close and ignore this ${spam.includes('@') ? 'address' : 'number'}`,
              key: 'closeAsSpam' as const,
              body: {},
            },
          ]
        : []),
    ];
  }
  if (item.kind === 'found_work')
    return [{ label: 'Turn it down', key: 'resolveException', body: { resolution: 'declined' } }];
  if (item.kind === 'escalation') return closeOrAnswer(false);
  if (item.kind === 'outside_guardrails') {
    return guardrailChoices(item);
  }
  return [done(item)];
}

function unsentQuoteChoices(quote: UnsentQuote | undefined): Action[] {
  if (!quote) return [];
  const close: Action = {
    label: quote.state === 'sent_not_their_home' ? 'Close, I have been in touch' : 'Close without sending',
    key: 'resolveException',
    body: { resolution: 'declined' },
  };
  if (!SENDABLE_UNSENT_QUOTE_STATES.includes(quote.state)) return [close];
  const label = quote.state === 'not_gone' ? 'Try sending again' : 'Send quote';
  return [{ label, key: 'resolveException', body: { resolution: 'sent' } }, close];
}

function guardrailChoices(item: Extract<ExceptionItem, { kind: 'outside_guardrails' }>): Action[] {
  const [approve, keep] =
    item.reason === 'time_outside_steps'
      ? ["Approve the handyman's time", 'Keep the estimate']
      : item.reason === 'sent_to_operator'
        ? ['Approve and send the quote', 'Hand it back to the handyman']
        : ["Approve the handyman's change", 'Keep the quote as it was'];
  return [
    { label: approve, key: 'resolveException', body: { resolution: 'approved' } },
    { label: keep, key: 'resolveException', body: { resolution: 'declined' } },
  ];
}

/** What closing each kind of card does, on its button. A customer-facing card says nothing is sent. */
const DONE_WORDS: Partial<Record<ExceptionKind, string>> = {
  refund: 'Refund the customer',
  receipt_to_check: 'Mark the receipt checked',
  message_unsent: 'Close, I sent it myself',
  call_to_reconcile: 'Close, call written up',
  outside_guardrails: 'Approve',
  held: 'Close, nothing sent',
  escalation: 'Close, nothing sent',
  complaint: 'Close, nothing sent',
  unassigned: 'Close, nothing sent',
};

/**
 * A watch asks Ben for nothing but to have seen it, so the words its closing needs are sent for him. A
 * note needs none, and keeps its own button (`choicesFor`).
 */
const GOT_IT: Action = {
  label: 'Got it',
  key: 'resolveException',
  body: { resolution: 'cleared', note: 'Got it.' },
};

const carries = (next: Action, resolution: string) =>
  'resolution' in next.body && next.body.resolution === resolution;

const NOT_SENT: Record<HeldReplyRefusal, (first: string) => string> = {
  text_changed: () => 'A text cannot carry your own words, so nothing was sent.',
  text_not_allowed: (first) =>
    `${first} has not written to us by text, so this reply cannot go by text. Nothing was sent.`,
  window_shut: () => 'WhatsApp only takes this reply within 24 hours of their message. Nothing was sent.',
  opted_out: (first) => `${first} asked not to be contacted. Nothing was sent.`,
  no_address: (first) => `There is no number or email for ${first}. Nothing was sent.`,
  personal_contact: () =>
    'The reply carries someone else’s phone number or email address, so nothing was sent.',
  superseded: (first) => `${first} has written since, so this reply was not sent.`,
  unconfirmed: () => 'We could not confirm that went. Check the chat before sending it again.',
  not_delivered: () => 'That did not go through. It was not sent.',
};

/** Why approving a held reply sent nothing, as its card says it. */
function notSentWords(why: string | null, first: string): string {
  const known = HELD_REPLY_REFUSALS.find((word) => word === why);
  return known ? NOT_SENT[known](first) : 'That cannot be sent from here. Nothing was sent.';
}

/** The one line a press is answered with, from what the server did. The card itself leaves the queue. */
function saidOf(item: ExceptionItem, next: Action, answer: ExceptionActionResult): string {
  const first = firstName(item.customerName);
  const payer = firstName(item.payerName ?? item.customerName);
  if (next.key === 'closeAsSpam') return 'Closed as spam. Undo it from their customer card.';
  if ('reply' in next.body || (next.sendsReply && carries(next, 'approved')))
    return `Reply sent to ${first}.`;
  if (carries(next, 'sent'))
    return item.kind === 'held' ? `The quote is on its way to ${payer}.` : 'Saved. It is off your list.';
  if (item.kind === 'held' && item.reason === 'quote_review') return `The quote is on its way to ${payer}.`;
  // Past the refund limit with the job's earlier refunds, the server hands it to the founder unrefunded.
  if (item.kind === 'refund' && carries(next, 'refunded') && answer.outcome === 'reassigned')
    return 'With the earlier refunds it is past your limit, so it is with the founder now. Nothing went back.';
  if (answer.heldPayment === 'held') return 'The money stays held, and its card is back on your list.';
  if (answer.heldPayment === 'gone')
    return `None of ${payer}’s payment is held any more, so nothing was asked. It is off your list.`;
  if (item.kind === 'refund' && carries(next, 'refunded'))
    // A guarantee refund gives back what is left when it is pressed, which may be less than shown.
    return item.guarantee
      ? item.amountPence
        ? `What was left of what ${payer} paid is going back to their card.`
        : `Nothing was left of what ${payer} paid to give back. It is off your list.`
      : `${poundsLabel(item.amountPence)} is on its way back to ${payer}.`;
  if ('reoffer' in next.body) return 'It is being offered round again.';
  if (next.needs === 'handyman') return 'The job has a handyman now, and they have been told.';
  if ('to' in next.body) return 'It is yours now.';
  if (carries(next, 'cleared')) return 'Cleared.';
  return 'Done. The card is cleared.';
}

function done(item: ExceptionItem): Action {
  const resolution: ExceptionResolution =
    item.kind === 'refund'
      ? 'refunded'
      : item.kind === 'receipt_to_check'
        ? 'checked'
        : item.kind === 'message_unsent'
          ? 'sent'
          : item.kind === 'call_to_reconcile'
            ? 'reconciled'
            : item.kind === 'outside_guardrails'
              ? 'approved'
              : 'cleared';
  return {
    label: DONE_WORDS[item.kind] ?? 'Close it',
    key: 'resolveException',
    body: { resolution },
  };
}

export function ExceptionCard({
  item,
  rank,
  now,
  canManage,
  refundLimitPence = BEN_REFUND_LIMIT_PENCE,
  slim = false,
  older = false,
  onSaid,
  onAside,
  onWrite,
}: {
  item: ExceptionItem;
  rank: number;
  /** In a card that already names the job: what Ben decides, its facts, the thing itself and the buttons. */
  slim?: boolean;
  /** Under the top card on the same stack, so it says its own label and wait. */
  older?: boolean;
  /** Told the one line that answers a press, once it is saved. */
  onSaid?: (line: string) => void;
  /** Puts the whole card aside: the way off one that has nothing to press. */
  onAside?: () => void;
  /** Opens the customer's chat beside the card. Left out where the card holds its own chat. */
  onWrite?: (ask: WriteAsk) => void;
  now: Date;
  canManage: boolean;
  /** The business's refund limit: past it on the job, a refund Ben chooses is the founder's. */
  refundLimitPence?: number;
}) {
  const kind = EXCEPTION_KIND_WORDS[item.kind];
  const callBridge = callBridgeOf(item);
  const context = contextOf(item, now, slim, canManage);
  const data = useCardData(item, now, slim);
  const face = slim ? faceOf(item, data, context.happened) : null;
  const stored = actionsFor(item, canManage);
  // The desk's own layout leads with the reply where there is one.
  const actions = !face
    ? stored
    : face.gotIt && stored.length && !isNoteItem(item) && item.assignee !== 'founder'
      ? [GOT_IT]
      : [...stored].sort((a, b) => Number('reply' in b.body) - Number('reply' in a.body));
  const way = face?.way;
  const [asked, setAsked] = useState<Asked>();
  const phone = usePhoneWidth();
  const people = useRoute('deskHandymen', undefined, { enabled: way?.kind === 'handyman' && phone });
  const mobile =
    way?.kind === 'handyman'
      ? people.data?.people.find((person) => person.partyId === way.partyId)?.mobile
      : undefined;
  const ring = useRing(
    item.kind === 'held' && item.callTask
      ? { conversationId: item.callTask.conversationId }
      : item.job
        ? { jobId: item.job.jobId }
        : {
            conversationId:
              item.conversationId ?? (item.kind === 'held' ? item.recovery?.conversationId : undefined),
          },
    firstName(item.customerName),
  );
  const handymen = item.kind === 'unassigned' || item.kind === 'held' ? (item.handymen ?? []) : [];
  const action = useExceptionAction();
  const [failed, setFailed] = useState<string | boolean>(false);
  const [nobodyNew, setNobodyNew] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [handyman, setHandyman] = useState('');
  const drafted = item.kind === 'held' ? (item.recovery?.outgoingMessage ?? '') : '';
  const [reply, setReply] = useState(drafted);
  // A text carries a person's own words only as approved copy, so the desk's reply goes unchanged.
  const byText = item.kind === 'held' && item.recovery?.sendChannel === 'sms';
  const [refundPounds, setRefundPounds] = useState('');
  const [refundReason, setRefundReason] = useState<RefundReason | ''>('');
  const pendingPence = item.kind === 'complaint' ? item.pendingPence : undefined;
  const refundPence = item.kind === 'complaint' ? (pendingPence ?? poundsToPence(refundPounds)) : null;
  const canRefundComplaint =
    item.kind === 'complaint' &&
    item.job !== null &&
    (item.assignee !== 'founder' || canManage) &&
    !refusedOut(item.refundFailed, item.pendingPence);
  const given = { note: note.trim(), handyman };
  // A refund names why it is given when Ben picks a reason; otherwise the card's own is recorded.
  const withReason = (body: Record<string, unknown>) =>
    refundReason && body.resolution === 'refunded' ? { ...body, refundReason } : body;
  const bodyOf = (next: Action) =>
    next.sendsReply
      ? {
          ...next.body,
          ...(given.note ? { note: given.note } : {}),
          ...(reply.trim() && reply.trim() !== drafted.trim() ? { editedBody: reply.trim() } : {}),
        }
      : next.needs === 'note'
        ? withReason({ ...next.body, note: given.note })
        : next.needs === 'handyman'
          ? { contractorPartyId: given.handyman }
          : withReason(next.body);
  const offersRefund =
    canRefundComplaint ||
    actions.some((next) => 'resolution' in next.body && next.body.resolution === 'refunded');
  const label =
    item.kind === 'held' && item.recovery?.failureKind === 'customer_waiting'
      ? 'Customer waiting: no reply sent'
      : item.kind === 'held' && item.reason === 'quote_review'
        ? 'Price to check before it goes'
        : item.kind === 'held' && item.reason === 'quote_frozen'
          ? QUOTE_FROZEN_LABEL
          : isCompletionCheck(item)
            ? completionCheckLabel(item)
            : item.kind === 'held'
              ? `${kind.label}: ${wordsOf(item.reason).toLowerCase()}`
              : exceptionLabel(item);
  const threadId =
    item.conversationId ??
    (item.kind === 'held' ? (item.recovery?.conversationId ?? item.callTask?.conversationId) : undefined);
  const customer = firstName(item.customerName);
  const writable = !hasNoCustomer(item) && (!!item.job || !!threadId);
  const writeTo = writable ? { name: customer, asked } : undefined;
  // His own thread is not a customer's to take over or write on.
  const thread = aboutHandyman(item) ? null : item.job ? (
    <ThreadControl jobId={item.job.jobId} writeTo={writeTo} />
  ) : threadId ? (
    <ThreadControl conversationId={threadId} writeTo={writeTo} />
  ) : null;
  const write = (purpose?: DeskReadyPurpose) =>
    onWrite
      ? onWrite({ name: item.customerName, jobId: item.job?.jobId, conversationId: threadId, purpose })
      : setAsked((last) => ({ purpose, n: (last?.n ?? 0) + 1 }));
  const send = (next: Action) => {
    setFailed(false);
    setNobodyNew(false);
    void action
      .mutateAsync({ key: next.key, exceptionId: item.id, body: bodyOf(next) })
      .then((answer) => {
        if (answer.outcome === 'escalated') setNobodyNew(true);
        else onSaid?.(saidOf(item, next, answer));
      })
      .catch((error: unknown) => {
        setWhy(next.sendsReply ? reasonOf(error) : null);
        setFailed(refusalOf(error) ?? true);
      });
  };
  const toFounder =
    item.kind === 'complaint' &&
    refundPence !== null &&
    pendingPence === undefined &&
    refundAssignee(refundPence, item.refundedPence, refundLimitPence) === 'founder' &&
    !canManage;
  const writeButton = (key: string, label: string, dark: boolean, purpose?: DeskReadyPurpose) =>
    writable ? (
      <Button key={key} variant={dark ? 'dark' : 'ghost'} block={false} onClick={() => write(purpose)}>
        {label}
      </Button>
    ) : null;
  // Ben rings from his phone. At a computer a card's call to the customer is a message instead.
  const buttonFor = (one: Way | undefined, key: 'way' | 'also') => {
    const dark = key === 'way';
    if (one?.kind === 'page')
      return (
        <Link key={key} href={one.href} className={`hs-btn hs-btn-${dark ? 'dark' : 'ghost'}`}>
          {one.label}
        </Link>
      );
    if (one?.kind === 'write') return writeButton(key, one.label, dark, one.purpose);
    if (one?.kind === 'call') {
      if (!phone) return dark ? writeButton(key, `Write to ${customer}`, dark) : null;
      return (
        <Button
          key={key}
          variant={dark ? 'dark' : 'ghost'}
          block={false}
          disabled={ring.busy}
          onClick={ring.ring}
        >
          {one.label}
        </Button>
      );
    }
    return one?.kind === 'handyman' && mobile ? (
      <a key={key} href={`tel:${mobile}`} className={`hs-btn hs-btn-${dark ? 'dark' : 'ghost'}`}>
        {one.label}
      </a>
    ) : null;
  };
  const wayButton = buttonFor(way, 'way');
  const alsoButton = buttonFor(face?.also, 'also');
  const refundButton = canRefundComplaint && refundPence !== null && (
    <Button
      key="refund"
      variant={wayButton ? 'ghost' : 'dark'}
      block={false}
      disabled={action.isPending || !given.note}
      onClick={() => {
        setFailed(false);
        void action
          .mutateAsync({
            key: 'resolveException',
            exceptionId: item.id,
            body: {
              resolution: 'refunded',
              amountPence: refundPence,
              note: given.note,
              ...(refundReason ? { refundReason } : {}),
            },
          })
          .then(() =>
            onSaid?.(
              toFounder
                ? 'Sent to the founder.'
                : `${poundsLabel(refundPence)} is on its way back to ${firstName(item.payerName ?? item.customerName)}.`,
            ),
          )
          .catch(() => setFailed(true));
      }}
    >
      {toFounder ? 'Send to the founder' : slim ? `Refund ${poundsLabel(refundPence)}` : 'Refund'}
    </Button>
  );
  // One button leads the row. Found work's is sending his price, in the form above these.
  const leads = (index: number) =>
    index === 0 && item.kind !== 'found_work' && !(face && (wayButton || canRefundComplaint));
  const actionButtons = actions.map((next, index) => (
    <Button
      key={next.label}
      variant={leads(index) ? 'dark' : 'ghost'}
      block={false}
      disabled={
        action.isPending ||
        (next.needs !== undefined && !given[next.needs]) ||
        (next.sendsReply === true && !reply.trim())
      }
      onClick={() => send(next)}
    >
      {face?.rename?.(next) ?? next.label}
    </Button>
  ));
  const decideLink = item.kind === 'outside_guardrails' && (
    <Link key="decide" href={`/desk/item/${encodeURIComponent(item.id)}`} className="hs-btn hs-btn-ghost">
      Open and decide
    </Link>
  );
  // A card with nothing to press can still be put away. A held message carries its own buttons.
  const bare =
    !!onAside &&
    !wayButton &&
    !alsoButton &&
    !actions.length &&
    !refundButton &&
    // Its buttons are its own (`CompletionCheckActions`), among the inputs.
    !isCompletionCheck(item) &&
    item.kind !== 'found_work' &&
    item.kind !== 'outside_guardrails' &&
    !(item.kind === 'held' && item.turnId);
  const buttons = face
    ? [
        wayButton,
        alsoButton,
        refundButton,
        ...actionButtons,
        decideLink,
        bare && (
          <Button key="aside" variant="dark" block={false} onClick={onAside}>
            Got it
          </Button>
        ),
      ].filter(Boolean)
    : [decideLink, ...actionButtons, refundButton].filter(Boolean);
  const inputs = (
    <>
      {callBridge && <CallFollowUp bridgeId={callBridge} />}
      {isCompletionCheck(item) && item.assignee !== 'founder' && (
        <CompletionCheckActions item={item} slim={slim} older={older} onSaid={onSaid} onWrite={write} />
      )}
      {actions.some((next) => next.sendsReply) &&
        (byText ? (
          <Said title="Reply to send by text, as written" words={drafted} />
        ) : (
          <label className="hs-stack">
            Reply to send (change the words if you want to)
            <textarea
              value={reply}
              maxLength={1500}
              rows={4}
              onChange={(event) => setReply(event.target.value)}
              className="hs-field"
            />
          </label>
        ))}
      {(actions.some((next) => next.needs === 'note') || canRefundComplaint) && (
        <label className="hs-stack">
          {item.kind === 'complaint'
            ? 'What you did to put it right (include any refund or return visit)'
            : actions.some((next) => next.sendsReply)
              ? 'A note (needed only to decline)'
              : actions.some((next) => 'reply' in next.body)
                ? 'How you settled it, or the answer to send'
                : 'How you settled it'}
          <textarea
            value={note}
            maxLength={500}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
            className="hs-field"
          />
        </label>
      )}
      {actions.some((next) => next.needs === 'handyman') && (
        <label className="hs-stack">
          Handyman
          <select value={handyman} onChange={(event) => setHandyman(event.target.value)} className="hs-field">
            <option value="">Choose a handyman</option>
            {handymen.map((person) => (
              <option key={person.partyId} value={person.partyId}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {item.kind === 'held' && item.review && item.assignee !== 'founder' && (
        <HeldPriceChange key={item.review.versionId} exceptionId={item.id} review={item.review} />
      )}
      {item.kind === 'found_work' && item.assignee !== 'founder' && <FoundWorkPrice item={item} />}
      {offersRefund && <RefundReasonPicker value={refundReason} onChange={setRefundReason} />}
      {item.kind === 'anomaly' && item.payoutId && item.assignee !== 'founder' && (
        <ReversePayout
          key={item.payoutId}
          payoutId={item.payoutId}
          {...(item.payoutNetPence === undefined ? {} : { netPence: item.payoutNetPence })}
          {...(item.payoutHandymanName ? { handymanName: item.payoutHandymanName } : {})}
          changes={['deskExceptions', 'deskJobMoney', 'deskPayouts']}
        />
      )}
      {canRefundComplaint && (
        <label className="hs-stack">
          Refund, in pounds
          <input
            value={pendingPence === undefined ? refundPounds : (pendingPence / 100).toFixed(2)}
            readOnly={pendingPence !== undefined}
            inputMode="decimal"
            onChange={(event) => setRefundPounds(event.target.value)}
            className="hs-field"
          />
        </label>
      )}
    </>
  );
  const row = buttons.length > 0 && <div className="hs-row dp-buttons">{buttons}</div>;
  const alerts = (
    <>
      {failed && (
        <p role="alert" className="hs-alert">
          {failed === 'refunds_paused'
            ? 'Refunds are paused while Handy updates. Nothing was sent: try again in a few minutes.'
            : failed !== 'send_failed' || item.kind !== 'held'
              ? 'It did not save.'
              : item.reason === 'quote_not_sent'
                ? 'The link has not reached the customer. The card stays here until it does.'
                : item.recovery?.sendProposed
                  ? notSentWords(why, customer)
                  : 'It did not save.'}
        </p>
      )}
      {nobodyNew && (
        <p role="alert" className="hs-alert">
          There was nobody new to offer it to. It is still yours.
        </p>
      )}
      {ring.line && <p role={ring.failed ? 'alert' : 'status'}>{ring.line}</p>}
    </>
  );
  if (face)
    return (
      <div className="dv-slim hs-stack">
        {older && <p className="dp-older">{`${face.label} · ${spanLabel(new Date(item.since), now)}`}</p>}
        <Decision>{face.decision}</Decision>
        <Facts facts={face.facts} />
        {item.assignee === 'founder' && <Chip tone="s">With the founder</Chip>}
        {(item.kind === 'complaint' || item.kind === 'refund') && item.refundFailed && (
          <RefundFailed
            reason={item.refundFailed}
            pendingPence={item.pendingPence}
            guarantee={item.kind === 'refund' && item.guarantee === true}
          />
        )}
        {face.panels}
        {inputs}
        {row}
        {alerts}
        {older && (
          <Link href={`/desk/item/${encodeURIComponent(item.id)}`} className="dk-link">
            Open the full card
          </Link>
        )}
      </div>
    );
  return (
    <QueueCard
      kind={kind.edge}
      rank={rank}
      waited={headWait(new Date(item.since), now)}
      label={label}
      title={
        <h2 className="hs-big">
          {item.job ? (
            <Link href={jobHref(item.job.jobId)}>{item.job.title}</Link>
          ) : aboutHandyman(item) ? (
            item.customerName
          ) : item.kind === 'held' && item.homeVisit ? (
            <Link href={`/desk/landlords/${item.homeVisit.landlordId}`}>{exceptionTitle(item)}</Link>
          ) : (
            'No job yet'
          )}
        </h2>
      }
      detail={
        <>
          {aboutHandyman(item) ? 'Handyman' : `For ${item.customerName}`}
          {item.assignee === 'founder' ? <Chip tone="s">With the founder</Chip> : null}
        </>
      }
    >
      {item.job && <JobFacts job={item.job} />}
      {thread}
      {(item.kind === 'held' || item.kind === 'escalation') && item.job && (
        <MarkScoped key={item.job.jobId} jobId={item.job.jobId} stage={item.job.stage} />
      )}
      <div className="hs-stack" style={{ marginTop: 12 }}>
        <div>
          <Eyebrow>What happened</Eyebrow>
          <div className="hs-stack">{context.happened}</div>
        </div>
        {context.stopped && (
          <div>
            <Eyebrow>Why it stopped</Eyebrow>
            <div>{context.stopped}</div>
          </div>
        )}
        <div>
          {context.options.length > 0 && (
            <>
              <Eyebrow>Your options</Eyebrow>
              <ul>
                {context.options.map((option) => (
                  <li key={option}>{option}</li>
                ))}
              </ul>
            </>
          )}
          {inputs}
          {row}
          {alerts}
        </div>
      </div>
    </QueueCard>
  );
}

export function OpeningInvoices() {
  const preview = usePost('openingBalances', {}, []);
  const send = usePost('openingBalances', {}, ['deskExceptions']);
  return (
    <section aria-label="Opening invoices" className="hs-card hs-stack">
      <h2>Opening invoices</h2>
      <Button onClick={() => preview.mutate({ dryRun: true })} disabled={preview.isPending}>
        Review unpaid invoices
      </Button>
      {(preview.isError || send.isError) && (
        <p role="alert">Could not request payment links. Please try again.</p>
      )}
      {preview.data?.items.map((item) => (
        <div key={item.invoiceId}>
          <Link href={jobHref(item.jobId)}>Job</Link>: {poundsLabel(item.balancePence)} —{' '}
          {item.outcome === 'opted_out'
            ? 'Customer opted out; no message will be sent'
            : item.outcome === 'would_send'
              ? 'Needs a payment link'
              : item.outcome === 'already_linked'
                ? 'Payment link exists'
                : 'Nothing due'}
          {item.pendingNotice && <p role="status">Notice still pending; check the gate’s pending turns.</p>}
          {item.outcome === 'would_send' && (
            <Button
              disabled={send.isPending}
              onClick={() =>
                send.mutate(
                  { invoiceId: item.invoiceId, dryRun: false },
                  { onSuccess: () => preview.mutate({ dryRun: true }) },
                )
              }
            >
              Send payment link
            </Button>
          )}
        </div>
      ))}
    </section>
  );
}

/** The founder setting changes waiting for Ben's co-sign (D8): his to make live, or to decline. */
export function SettingsToCosign() {
  const proposals = useRoute('settingProposals', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const forBen = proposals.data?.proposals.filter((proposal) => proposal.signer === 'ben') ?? [];
  if (!forBen.length) return null;
  return (
    <section aria-label="Settings to co-sign" className="hs-stack">
      <h2>Settings to co-sign</h2>
      {forBen.map((proposal) => (
        <SettingProposalCard key={proposal.id} proposal={proposal} />
      ))}
    </section>
  );
}
