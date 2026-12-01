/**
 * The quotes gone quiet, on Ben's Today: not booked, followed up and not answered. They are watched,
 * so nothing here asks him for anything; a row opens its job.
 */
import {
  QUOTE_QUIET_WATCH_DAYS,
  type HomeQuietQuote,
  type QuoteFollowUpStep,
  type QuoteStop,
  type QuoteStopReason,
} from '@handy-os/contracts';
import { dayTimeLabel } from '../lib/format';
import type { DeskCardTarget } from './DeskCard';

const STOP_WORDS: Record<QuoteStopReason, string> = {
  no_days: 'no day to book',
  day: 'no day chosen',
  early_start: 'early start not agreed',
  pricing: 'price not in yet',
  unreachable: "the page couldn't reach us",
  unexpected_answer: 'the page got an unreadable answer',
  price_moved: 'the price changed while paying',
  wallet_failed: "wallet payment didn't go through",
  slot_unavailable: 'the day was taken',
  quote_expired: 'the quote had expired',
  quote_changed: 'the quote had changed',
  already_accepted: 'already booked',
  payment_in_progress: 'a payment was already in progress',
  service_address_required: 'no address given',
  tier_unavailable: 'that date option was unavailable',
  lines_fixed: 'tried to change fixed items',
  scope_requote_needed: 'the job needs a new price',
  gift_unavailable: 'the free extra was unavailable',
  early_start_required: 'early start not agreed',
  option_unavailable: 'that extra was unavailable',
  wallet_unavailable: 'wallet payment unavailable',
  invalid: 'address not accepted',
  address_outside_quote: 'address outside the quoted area',
  address_on_record: 'a different address is on record',
  offer_gone: "that handyman's offer had gone",
  not_instant: "the price couldn't be booked at once",
  needs_confirmation: 'the price needs confirming',
  payments_not_configured: "payments aren't set up",
  payment_provider_error: 'the payment provider failed',
  server_error: 'our system failed',
  insufficient_funds: 'not enough funds',
  expired_card: 'card expired',
  incorrect_details: 'card details wrong',
  authentication_failed: 'bank check failed',
  processing_error: "card couldn't be processed",
  limit_exceeded: 'over the card limit',
  not_supported: 'card not supported',
  declined: 'card declined',
  other: 'card declined',
};

function stopWords({ step, reason }: QuoteStop): string {
  if (step !== 'card_declined') return `Stopped: ${STOP_WORDS[reason]}`;
  const why = STOP_WORDS[reason];
  return why === 'card declined' ? 'Card declined' : `Card declined: ${why}`;
}

const REACH_WORDS: Record<HomeQuietQuote['reach'], string> = {
  unopened: 'Never opened',
  opened: 'Opened, not booked',
  book: "Tapped Book, didn't pay",
};

const FOLLOW_UP_NAMES: Record<QuoteFollowUpStep, string> = {
  first: '1',
  second: '2',
  day_three: 'the day-3 reminder',
};

function followUpWords(steps: readonly QuoteFollowUpStep[]): string {
  if (!steps.length) return 'No follow-ups sent';
  const numbers = steps.filter((step) => step !== 'day_three').map((step) => FOLLOW_UP_NAMES[step]);
  const numbered = numbers.length
    ? `follow-up${numbers.length > 1 ? 's' : ''} ${numbers.join(' and ')}`
    : null;
  const reminder = steps.includes('day_three') ? FOLLOW_UP_NAMES.day_three : null;
  const said = [numbered, reminder].filter(Boolean).join(' and ');
  return `${said.charAt(0).toUpperCase()}${said.slice(1)} sent`;
}

export function QuietQuotes({
  quotes,
  onOpen,
}: {
  quotes: readonly HomeQuietQuote[];
  onOpen: (target: DeskCardTarget) => void;
}) {
  if (!quotes.length) return null;
  return (
    <section aria-label="Quiet quotes" className="dv-lane hs-stack">
      <h2 className="dv-lane-title">
        Quiet quotes <span>{quotes.length}</span>
      </h2>
      <ul className="dv-list">
        {quotes.map((quote) => (
          <li key={quote.jobId} className="dv-card">
            <button
              type="button"
              className="dv-row"
              aria-haspopup="dialog"
              onClick={() => onOpen({ kind: 'job', jobId: quote.jobId })}
            >
              <span className="dv-row-main">
                <span className="dv-tag dv-tag-a">Watch</span>
                <b>{quote.title}</b>
                <small>
                  {[quote.district, `Quoted ${dayTimeLabel(quote.quotedAt)}`].filter(Boolean).join(' · ')}
                </small>
                <small>
                  {`${quote.stop ? stopWords(quote.stop) : REACH_WORDS[quote.reach]} · ${followUpWords(quote.followUps)}`}
                </small>
              </span>
              <span className="dv-chev" aria-hidden="true">
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="dv-why">{`Clears when they book or reply, or after ${QUOTE_QUIET_WATCH_DAYS} days.`}</p>
    </section>
  );
}
