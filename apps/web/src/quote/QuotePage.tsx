/**
 * The customer's quote page: the quote behind a link, the date picked on it, and paid for once.
 *
 * Laid out with @handy-os/ui on the customer surface. The page decides nothing. The price, the
 * deposit, the dates on offer and whether the price is still held are what the API answered
 * (`QuotePageView`); pressing pay asks the API to hold the date and start the payment, and sends
 * the customer where it says.
 *
 * The reference's trust line is not on this page. The quote view has no setting that carries it.
 */
import type {
  DiarySlot,
  PaymentOption,
  QuoteCheckoutRefusal,
  QuoteCheckoutRequest,
  QuotePageView,
} from '@handy-os/contracts';
import { Avatar, Body, Button, Card, CheckItem, KeyValue, QuotePrice, Screen, TopBar } from '@handy-os/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNow } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import {
  bookingLabel,
  clockLabel,
  countdownLabel,
  dayLabel,
  durationLabel,
  pounds,
  SLOT_LABELS,
  whatsappLink,
} from './format';

type Quote = NonNullable<QuotePageView['quote']>;

/** How many dates are shown before the customer asks for more. */
const DATES_SHOWN = 10;
/** How often the page asks whether a payment has landed, and for how long after coming back from paying. */
const PAYMENT_POLL_MS = 3_000;
const PAYMENT_POLL_FOR_MS = 2 * 60_000;

const REFUSALS: Partial<Record<QuoteCheckoutRefusal | string, string>> = {
  slot_unavailable: 'That time was just taken. Please pick another date or time.',
  quote_changed: 'Your quote has just been updated. Please check it again before you book.',
};
const COULD_NOT_START = 'We could not start your payment. Please try again.';
const COULD_NOT_CANCEL = 'We could not cancel your payment. Please try again in a moment.';
const COULD_NOT_REFRESH = 'We could not refresh your quote. Please message us and we will issue it again.';
const COULD_NOT_ANSWER = 'We could not record your answer. Please try again in a moment.';

export interface QuotePageProps {
  client: QuoteClient;
  /** Whether the customer has just come back from paying. */
  returnedFromPaying?: boolean;
  /** Send the customer to pay. The browser's own navigation when not given. */
  onPay?: (payUrl: string) => void;
}

export function QuotePage({ client, returnedFromPaying = false, onPay }: QuotePageProps) {
  const opened = useRef(false);
  const cameBackAt = useRef(Date.now());
  const page = useQuery({
    queryKey: ['quote'],
    // The first read is the customer opening the quote; every later one only looks.
    queryFn: async () => {
      const view = await (opened.current ? client.view() : client.open());
      opened.current = true;
      return view;
    },
    retry: (failures, error) => !(error instanceof QuoteFailure && error.status >= 400) && failures < 2,
    // Back from paying, the page waits for the provider to tell the API, then says so.
    refetchInterval: (query) =>
      returnedFromPaying &&
      query.state.data?.state === 'open' &&
      Date.now() - cameBackAt.current < PAYMENT_POLL_FOR_MS
        ? PAYMENT_POLL_MS
        : false,
  });

  if (page.isPending)
    return (
      <Frame>
        <Quiet title="Opening your quote" />
      </Frame>
    );
  if (page.isError)
    return (
      <Frame>
        {page.error instanceof QuoteFailure && page.error.status === 404 ? (
          <Quiet title="This link does not open a quote">
            Check the link in the message we sent you, or message us and we will send it again.
          </Quiet>
        ) : (
          <Quiet
            title="We could not load your quote"
            action={
              <Button variant="hy" onClick={() => void page.refetch()}>
                Try again
              </Button>
            }
          >
            Check your connection and try again.
          </Quiet>
        )}
      </Frame>
    );

  const view = page.data;
  return (
    <Frame business={view.business}>
      <Hero view={view} />
      <main className="hs-stack">
        {view.state === 'unavailable' || !view.quote ? (
          <Panel>
            <Quiet title="Your quote is being updated">
              We are making a change to your quote. This page will show it as soon as it is ready.
            </Quiet>
          </Panel>
        ) : view.state === 'accepted' ? (
          <Accepted view={view} quote={view.quote} client={client} onChanged={() => void page.refetch()} />
        ) : view.state === 'expired' ? (
          <Expired view={view} quote={view.quote} client={client} onChanged={() => void page.refetch()} />
        ) : (
          <BookAndPay
            view={view}
            quote={view.quote}
            client={client}
            waitingForPayment={returnedFromPaying}
            onPay={onPay ?? ((url) => window.location.assign(url))}
            onChanged={() => void page.refetch()}
          />
        )}
        {view.handymanName && <Handyman name={view.handymanName} minutes={view.quote?.estimatedMinutes} />}
        {view.quote && view.quote.bullets.length > 0 && <Included bullets={view.quote.bullets} />}
      </main>
      <Footer business={view.business} />
    </Frame>
  );
}

function Frame({ business, children }: { business?: QuotePageView['business']; children: ReactNode }) {
  return (
    <Screen surface="customer" layout="column" style={{ minHeight: '100dvh' }}>
      <TopBar
        surface="customer"
        logo
        title={business?.name ?? 'Your quote'}
        right={
          business?.whatsapp ? (
            <a href={whatsappLink(business.whatsapp)} className="hs-btn hs-btn-line">
              Message us
            </a>
          ) : null
        }
      />
      <Body>{children}</Body>
    </Screen>
  );
}

function Hero({ view }: { view: QuotePageView }) {
  const headline = view.quote?.headline ?? view.jobTitle;
  return (
    <header className="hs-stack">
      <p className="hs-ey">Your quote{view.customerFirstName ? `, ${view.customerFirstName}` : ''}</p>
      <h1 className="hs-big">{headline}</h1>
      {view.quote?.message && <p>{view.quote.message}</p>}
    </header>
  );
}

/** The card everything to do with the price sits in. */
function Panel({ children }: { children: ReactNode }) {
  return <Card className="hs-stack">{children}</Card>;
}

function Quiet({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="hs-stack" style={{ textAlign: 'center' }}>
      <h2>{title}</h2>
      {children && <div>{children}</div>}
      {action}
    </div>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  const id = `step-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="hs-stack">
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function Price({ view, quote, held }: { view: QuotePageView; quote: Quote; held?: ReactNode }) {
  return (
    <section aria-label="Your price" className="hs-stack">
      <QuotePrice
        amount={pounds(quote.totalPence)}
        eyebrow="Fixed price"
        note={quote.vatPence > 0 ? `Includes ${pounds(quote.vatPence)} VAT` : 'No VAT to add'}
      />
      {held}
      <ul className="hs-stack">
        {quote.lines.map((line, index) => (
          <li key={index}>
            <div className="hs-row hs-sp">
              <span>{line.description}</span>
              <span>{pounds(line.pricePence)}</span>
            </div>
            {line.includesMaterials && <span className="hs-tiny hs-mut">Materials included</span>}
            {line.notIncluded.length > 0 && (
              <span className="hs-tiny hs-mut">Not included: {line.notIncluded.join(', ')}</span>
            )}
          </li>
        ))}
      </ul>
      {view.handymanName && (
        <p>
          <span style={{ fontWeight: 700 }}>{view.handymanName}</span> will do the work,{' '}
          {durationLabel(quote.estimatedMinutes)} on site.
        </p>
      )}
    </section>
  );
}

/** The seal that says the price is held, and for how much longer. */
function PriceHeld({ until }: { until: string }) {
  const now = useNow(1_000);
  return <p>Price held for {countdownLabel(until, now)}</p>;
}

function BookAndPay({
  view,
  quote,
  client,
  waitingForPayment,
  onPay,
  onChanged,
}: {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  waitingForPayment: boolean;
  onPay: (payUrl: string) => void;
  onChanged: () => void;
}) {
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<DiarySlot | null>(null);
  const [option, setOption] = useState<PaymentOption>('deposit_then_balance');
  const [showAll, setShowAll] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const chosen = view.dates.find((d) => d.day === day) ?? null;
  // A choice the diary no longer offers is no choice.
  useEffect(() => {
    if (day && !chosen) setDay(null);
    if (chosen && slot && !chosen.slots.includes(slot)) setSlot(null);
  }, [day, slot, chosen]);

  const pay = useMutation({
    mutationFn: (request: QuoteCheckoutRequest) => client.checkout(request),
    onSuccess: (started) => onPay(started.payUrl),
    onError: (error) => {
      const code = error instanceof QuoteFailure ? error.code : '';
      setProblem(
        REFUSALS[code] ??
          (['quote_expired', 'already_accepted', 'payment_in_progress'].includes(code)
            ? null
            : COULD_NOT_START),
      );
      // Whatever changed under the customer, the page shows it as it stands now.
      onChanged();
    },
  });

  const pick = (next: string) => {
    const offered = view.dates.find((d) => d.day === next);
    setDay(next);
    // A day with one part on offer needs no second tap.
    setSlot(offered?.slots.length === 1 ? offered.slots[0]! : null);
    setProblem(null);
  };
  const due = option === 'pay_in_full' ? quote.payInFull.duePence : quote.deposit.duePence;
  const shown = showAll ? view.dates : view.dates.slice(0, DATES_SHOWN);
  const price = (
    <Price
      view={view}
      quote={quote}
      held={view.priceLockedUntil && <PriceHeld until={view.priceLockedUntil} />}
    />
  );
  const checking = waitingForPayment && (
    <p role="status">Checking your payment. This page will update when it arrives.</p>
  );

  // A payment in progress is all there is to do: no other date or way to pay until it ends.
  if (view.checkout)
    return (
      <Panel>
        {price}
        {checking}
        <Waiting checkout={view.checkout} client={client} onChanged={onChanged} />
      </Panel>
    );

  return (
    <Panel>
      {price}
      {checking}

      <Step title="When suits you?">
        {view.dates.length === 0 ? (
          <p>
            We have no dates to show online just now.
            {view.business.whatsapp ? ' Message us and we will find you one.' : ''}
          </p>
        ) : (
          <>
            <ul className="hs-slots">
              {shown.map((date) => (
                <li key={date.day}>
                  <button
                    type="button"
                    aria-pressed={date.day === day}
                    onClick={() => pick(date.day)}
                    className="hs-slot"
                    style={{ width: '100%' }}
                  >
                    <b>{dayLabel(date.day)}</b>
                  </button>
                </li>
              ))}
            </ul>
            {!showAll && view.dates.length > DATES_SHOWN && (
              <Button variant="ghost" block={false} onClick={() => setShowAll(true)}>
                Show more dates
              </Button>
            )}
            {chosen && (
              <div role="group" aria-label={`Time on ${dayLabel(chosen.day)}`} className="hs-slots">
                {chosen.slots.map((part) => (
                  <button
                    key={part}
                    type="button"
                    aria-pressed={part === slot}
                    onClick={() => {
                      setSlot(part);
                      setProblem(null);
                    }}
                    className="hs-slot"
                  >
                    <b>{SLOT_LABELS[part].name}</b>
                    <div className="hs-tiny">{SLOT_LABELS[part].hours}</div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </Step>

      <Step title="How would you like to pay?">
        <div role="radiogroup" aria-label="How would you like to pay?" className="hs-slots">
          <PayChoice
            checked={option === 'deposit_then_balance'}
            onChoose={() => setOption('deposit_then_balance')}
            title="I'll reserve it"
            terms={`${pounds(quote.deposit.duePence)} now · ${pounds(quote.deposit.balancePence)} later`}
          />
          <PayChoice
            checked={option === 'pay_in_full'}
            onChoose={() => setOption('pay_in_full')}
            title="I'll pay in full"
            terms={`${pounds(quote.payInFull.duePence)} now · save ${pounds(quote.payInFull.discountPence)}`}
          />
        </div>
        <p>
          {option === 'pay_in_full'
            ? 'Paid in full today: nothing more to pay when the job is done.'
            : 'Your deposit covers your materials in full, plus part of the labour. The rest is due when the job is done.'}
        </p>
      </Step>

      <div className="hs-stack">
        {problem && (
          <p role="alert" className="hs-alert">
            {problem}
          </p>
        )}
        <Button
          variant="hy"
          disabled={!day || !slot || pay.isPending}
          onClick={() => {
            if (!day || !slot) return;
            setProblem(null);
            pay.mutate({ day, slot, paymentOption: option });
          }}
        >
          {option === 'pay_in_full' ? `Pay ${pounds(due)} now` : `Pay ${pounds(due)} deposit`}
        </Button>
        <p style={{ textAlign: 'center' }}>
          {day && slot
            ? `Books ${bookingLabel([day], slot)}. We keep it for you while you pay.`
            : 'Pick a date to book and pay in one step.'}
        </p>
      </div>
    </Panel>
  );
}

function PayChoice({
  checked,
  onChoose,
  title,
  terms,
}: {
  checked: boolean;
  onChoose: () => void;
  title: string;
  terms: string;
}) {
  return (
    <button type="button" role="radio" aria-checked={checked} onClick={onChoose} className="hs-slot">
      <b>{title}</b>
      <div className="hs-tiny">{terms}</div>
    </button>
  );
}

/** A payment the customer started and the provider has not yet said how it ended. */
function Waiting({
  checkout,
  client,
  onChanged,
}: {
  checkout: NonNullable<QuotePageView['checkout']>;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const queries = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => client.cancel(),
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: onChanged,
  });
  return (
    <section aria-label="Your payment" className="hs-stack">
      <h2>Payment in progress</h2>
      <p>
        Your payment for{' '}
        <span style={{ fontWeight: 700 }}>{bookingLabel([checkout.day], checkout.slot)}</span> is under way.
        It stays open until {clockLabel(checkout.holdExpiresAt)}; after that, or if you cancel it, you can
        choose again at the same price.
      </p>
      <a href={checkout.payUrl} className="hs-btn hs-btn-navy hs-grow">
        Finish paying {pounds(checkout.amountPence)}
      </a>
      <Button variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
        Cancel this payment and choose again
      </Button>
      {cancel.isError && (
        <p role="alert" className="hs-alert">
          {COULD_NOT_CANCEL}
        </p>
      )}
    </section>
  );
}

function Expired({
  view,
  quote,
  client,
  onChanged,
}: {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const queries = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => client.refresh(),
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: onChanged,
  });
  return (
    <Panel>
      <section aria-label="This quote has expired" className="hs-stack">
        <p className="hs-ey" style={{ color: 'var(--bad)' }}>
          Price lock lapsed
        </p>
        <h2>This quote has expired</h2>
        <p>
          We held your price of {pounds(quote.totalPence)} for a few days after you first opened it.{' '}
          {view.canRefresh
            ? 'You can refresh it here: the new price is five per cent more, rounded up to the pound, and is held again from when you see it.'
            : 'Message us and we will issue your quote again.'}
        </p>
        {view.canRefresh && (
          <Button variant="hy" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            {refresh.isPending ? 'Refreshing your quote' : 'Refresh my quote'}
          </Button>
        )}
        {refresh.isError && (
          <p role="alert" className="hs-alert">
            {COULD_NOT_REFRESH}
          </p>
        )}
        {view.business.whatsapp && (
          <a href={whatsappLink(view.business.whatsapp)} className="hs-btn hs-btn-hy hs-grow">
            Message us
          </a>
        )}
      </section>
      <ul aria-label="What was quoted" className="hs-stack">
        {quote.lines.map((line, index) => (
          <li key={index}>{line.description}</li>
        ))}
      </ul>
    </Panel>
  );
}

function Accepted({
  view,
  quote,
  client,
  onChanged,
}: {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const booking = view.booking;
  const dated = booking && booking.slot && booking.days.length > 0;
  return (
    <Panel>
      <section aria-label="Your booking" className="hs-stack">
        <h2>
          {dated
            ? `You're booked in${view.customerFirstName ? `, ${view.customerFirstName}` : ''}`
            : 'We have your payment'}
        </h2>
        <p>
          {dated && booking.slot
            ? `${bookingLabel(booking.days, booking.slot)}${view.handymanName ? `, with ${view.handymanName}` : ''}.`
            : 'The date you chose was taken while your payment went through. We will be in touch to arrange one that suits you.'}
        </p>
        {booking && (
          <KeyValue
            rows={[
              ['Paid', pounds(booking.paidPence)],
              [
                booking.balancePence > 0 ? 'Due when the job is done' : 'Left to pay',
                booking.balancePence > 0 ? pounds(booking.balancePence) : 'Nothing',
              ],
            ]}
          />
        )}
        {booking?.invoiceUrl && (
          <a href={booking.invoiceUrl} target="_blank" rel="noopener noreferrer">
            Your invoice (PDF)
          </a>
        )}
      </section>
      {view.extraWork && (
        <ExtraWork
          extra={view.extraWork}
          handymanName={view.handymanName}
          client={client}
          onChanged={onChanged}
        />
      )}
      <Price view={view} quote={quote} />
    </Panel>
  );
}

/** Extra work found on site: the job as it would stand, and the customer's answer before he starts it. */
function ExtraWork({
  extra,
  handymanName,
  client,
  onChanged,
}: {
  extra: NonNullable<QuotePageView['extraWork']>;
  handymanName: string | null;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const queries = useQueryClient();
  const answer = useMutation({
    mutationFn: (decision: 'accept' | 'decline') =>
      decision === 'accept'
        ? client.acceptExtraWork({ extraWorkId: extra.extraWorkId })
        : client.declineExtraWork({ extraWorkId: extra.extraWorkId }),
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: onChanged,
  });
  return (
    <section aria-label="Extra work" className="hs-stack">
      <Card tone="decision" className="hs-stack">
        <h2>
          Extra work: {extra.title}, {pounds(extra.pricePence)}
        </h2>
        <p>
          {handymanName ?? 'Your handyman'} found this on site and starts it only once you accept.
          {extra.otherWorkChanged ? ' The time for the other work has been updated too.' : ''}
        </p>
        <ul aria-label="The job with the extra work" className="hs-stack">
          {extra.lines.map((line, index) => (
            <li key={index} className="hs-row hs-sp">
              <span>{line.description}</span>
              <span>{pounds(line.pricePence)}</span>
            </li>
          ))}
        </ul>
        <p style={{ fontWeight: 700 }}>New job total {pounds(extra.totalPence)}</p>
        <Button variant="hy" disabled={answer.isPending} onClick={() => answer.mutate('accept')}>
          Accept the extra work
        </Button>
        <Button variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate('decline')}>
          Decline it
        </Button>
        {answer.isError && (
          <p role="alert" className="hs-alert">
            {COULD_NOT_ANSWER}
          </p>
        )}
      </Card>
    </section>
  );
}

function Handyman({ name, minutes }: { name: string; minutes?: number }) {
  return (
    <section aria-label="Your handyman">
      <Card>
        <div className="hs-row">
          <Avatar initials={name.charAt(0).toUpperCase()} size={56} />
          <div>
            <p className="hs-ey">Your handyman</p>
            <p className="hs-big">{name}</p>
            {minutes !== undefined && minutes > 0 && (
              <p className="hs-tiny">Looked over your job: {durationLabel(minutes)} on site.</p>
            )}
          </div>
        </div>
      </Card>
    </section>
  );
}

function Included({ bullets }: { bullets: string[] }) {
  return (
    <section aria-label="What is included">
      <Card className="hs-stack">
        <h2>What is included</h2>
        {bullets.map((bullet) => (
          <CheckItem key={bullet} done title={bullet} />
        ))}
      </Card>
    </section>
  );
}

function Footer({ business }: { business: QuotePageView['business'] }) {
  return (
    <footer className="hs-stack">
      <p style={{ fontWeight: 700 }}>{business.name}</p>
      <p className="hs-tiny hs-mut">
        {business.vatNumber
          ? `Prices include VAT. VAT registration ${business.vatNumber}.`
          : 'Not registered for VAT: there is none to add.'}
      </p>
    </footer>
  );
}
