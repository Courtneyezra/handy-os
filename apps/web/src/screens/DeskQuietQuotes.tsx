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
  no_day_left: 'no handyman free on the days left',
  quote_expired: 'the quote had expired',
  quote_changed: 'the quote had changed',
  already_accepted: 'already booked',
  payment_in_progress: 'a payment was already in progress',
  postcode_required: 'no postcode for the job',
  tier_unavailable: 'that date option was unavailable',
  lines_fixed: 'tried to change fixed items',
  scope_requote_needed: 'the job needs a new price',
  gift_unavailable: 'the free extra was unavailable',
  early_start_required: 'early start not agreed',
  option_unavailable: 'that extra was unavailable',
  wallet_unavailable: 'wallet payment unavailable',
  invalid: 'address not accepted',
  address_outside_quote: 'address outside the quoted area',
  not_booked: 'address sent before paying',
  on_the_way: 'address changed after the handyman set off',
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
  open,
  onJob,
}: {
  quotes: readonly HomeQuietQuote[];
  /** What is on the stage now. */
  open: string | null;
  onJob: (jobId: string) => void;
}) {
  if (!quotes.length) return null;
  return (
    <section aria-label="Quiet quotes" className="hb-group hb-quiet">
      <h3 className="hb-label">
        Quiet quotes <span className="hb-mono">{quotes.length}</span>
      </h3>
      <ul className="hb-list">
        {quotes.map((quote) => (
          <li key={quote.jobId}>
            <button
              type="button"
              className="hb-row"
              aria-current={open === quote.jobId ? 'true' : undefined}
              onClick={() => onJob(quote.jobId)}
            >
              <span className="hb-dot hb-dot-ring" aria-hidden="true" />
              <span className="hb-row-main">
                <span className="hb-row-about hb-watch">Watch</span>
                <span className="hb-row-title">{quote.title}</span>
                <span className="hb-row-about">
                  {[quote.district, `Quoted ${dayTimeLabel(quote.quotedAt)}`].filter(Boolean).join(' · ')}
                </span>
                <span className="hb-row-about">
                  {`${quote.stop ? stopWords(quote.stop) : REACH_WORDS[quote.reach]} · ${followUpWords(quote.followUps)}`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="hb-empty">{`Clears when they book or reply, or after ${QUOTE_QUIET_WATCH_DAYS} days.`}</p>
    </section>
  );
}
