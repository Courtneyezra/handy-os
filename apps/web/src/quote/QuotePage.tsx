/**
 * The customer's quote page: the quote behind a link, the date picked on it, and paid for once.
 *
 * Laid out with @handy-os/ui on the customer surface. The page decides nothing. The price, the
 * deposit, the dates on offer and whether the price is still held are what the API answered
 * (`QuotePageView`); pressing pay asks the API to hold the date and start the payment, and sends
 * the customer where it says.
 *
 * A trust line is shown only when the view carries one from business settings. Nothing here invents
 * "insured" or a rating. The page takes the deposit (today's rule) and does not offer pay later.
 */
import type {
  DiarySlot,
  FlexTier,
  QuoteCheckoutRefusal,
  QuoteCheckoutRequest,
  QuoteConcernRequest,
  QuotePageView,
} from '@handy-os/contracts';
import {
  Avatar,
  Body,
  Button,
  Card,
  CheckItem,
  KeyValue,
  Photos,
  QuotePrice,
  Screen,
  TopBar,
} from '@handy-os/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNow } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { FlexDays, PickADay, TierCards, tierHelp } from './DateChoice';
import { QuoteLines } from './QuoteLines';
import {
  bookingLabel,
  clockLabel,
  countdownLabel,
  dayLabel,
  durationLabel,
  pounds,
  ukDayOf,
  whatsappLink,
} from './format';

type Quote = NonNullable<QuotePageView['quote']>;

/** How often the page asks whether a payment has landed, and for how long after coming back from paying. */
const PAYMENT_POLL_MS = 3_000;
const PAYMENT_POLL_FOR_MS = 2 * 60_000;

const REFUSALS: Partial<Record<QuoteCheckoutRefusal | string, string>> = {
  service_address_required: 'Please message us with the full service address before booking and paying.',
  slot_unavailable: 'That time was just taken. Please pick another date or time.',
  quote_changed: 'Your quote has just been updated. Please check it again before you book.',
  tier_unavailable: 'Those dates are no longer on offer. Please pick again.',
  lines_fixed: 'Your answers to the jobs on this quote are already recorded. Message us to change them.',
};
const COULD_NOT_PRICE = 'We could not work out that price. Please try again in a moment.';
const COULD_NOT_START = 'We could not start your payment. Please try again.';
const COULD_NOT_CANCEL = 'We could not cancel your payment. Please try again in a moment.';
const COULD_NOT_REFRESH = 'We could not refresh your quote. Please message us and we will issue it again.';
const COULD_NOT_ANSWER = 'We could not record your answer. Please try again in a moment.';
const CANNOT_ACCEPT_ONLINE = 'This change cannot be accepted online. Handy will be in touch.';
const COULD_NOT_TELL = 'We could not send that. Please message us, or try again in a moment.';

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
        {view.quote?.explanation && view.state !== 'unavailable' && (
          <Explanation text={view.quote.explanation} />
        )}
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
        <InsuranceProof insurance={view.trust?.insurance} />
        {view.handymanName && view.state !== 'open' && view.state !== 'accepted' && (
          <Handyman name={view.handymanName} minutes={view.quote?.estimatedMinutes} trust={view.trust} />
        )}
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
      {view.repeatHandymanUnavailable && (
        <p>
          Your previous handyman could not take this job. We’ve found another vetted handyman. Check their
          name and the fresh quote below, then book if you’re happy.
        </p>
      )}
    </header>
  );
}

/** The plain-English explanation the page leads with: what the work is, and why it costs what it does. */
function Explanation({ text }: { text: string }) {
  return (
    <section aria-labelledby="explanation-heading">
      <Card className="hs-stack">
        <h2 id="explanation-heading">What we will do</h2>
        {text.split(/\n{2,}/).map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </Card>
    </section>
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

function Price({
  view,
  quote,
  held,
  lines,
  amountPence,
  discount,
}: {
  view: QuotePageView;
  quote: Quote;
  held?: ReactNode;
  /** The lines as the page lists them, when they are the customer's to answer. */
  lines?: ReactNode;
  /** What the choice comes to, when it is not the quote's own total; null while it is being worked out. */
  amountPence?: number | null;
  discount?: string | null;
}) {
  const amount = amountPence === undefined ? quote.totalPence : amountPence;
  const own = amount === quote.totalPence;
  return (
    <section aria-label="Your price" className="hs-stack">
      <QuotePrice
        amount={amount === null ? '…' : pounds(amount)}
        eyebrow="Fixed price"
        // The VAT figure is the quote's own; a choice of fewer lines or a tier says only that VAT is in it.
        note={
          quote.vatPence > 0
            ? own
              ? `Includes ${pounds(quote.vatPence)} VAT`
              : 'Includes VAT'
            : 'No VAT to add'
        }
      />
      {discount && (
        <p className="hs-tiny" style={{ color: 'var(--good)' }}>
          {discount}
        </p>
      )}
      {held}
      <ProtectionSummary businessName={view.business.name} />
      {lines ?? <QuoteLines lines={quote.lines} declined={[]} answerable={false} />}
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
  const tiers = quote.dateTiers;
  // The tier the old app opened on: the one most customers choose, else the first.
  const [tierId, setTierId] = useState<FlexTier | null>(
    () => (tiers.find((tier) => tier.popular) ?? tiers[0])?.tier ?? null,
  );
  const tier = tiers.find((option) => option.tier === tierId) ?? null;
  const [chosenDeclines, setDeclined] = useState<string[]>(() =>
    quote.lines.filter((line) => line.answer === 'declined').map((line) => line.key),
  );
  const declined = quote.lines
    .filter(
      (line) =>
        line.answer === 'declined' ||
        (quote.answerable && line.answer === null && chosenDeclines.includes(line.key)),
    )
    .map((line) => line.key);
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<DiarySlot | null>(null);
  const [flexDays, setFlexDays] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  // Every line kept is the price the page already has; a line left out is the API's to price.
  const choicePrice = useQuery({
    queryKey: ['quote-price', quote.versionId ?? quote, tierId, [...declined].sort().join(',')],
    queryFn: () => client.price!({ declined, ...(tierId ? { tier: tierId } : {}) }),
    enabled: Boolean(client.price) && quote.answerable && declined.length > 0,
    retry: false,
  });
  const chooser = tier?.chooser ?? 'exact_date';
  const partial = quote.answerable && declined.length > 0;
  const availableTier = partial
    ? choicePrice.data
      ? (choicePrice.data.dateTiers?.find((option) => option.tier === tierId) ?? tier)
      : null
    : tier;
  const days = partial
    ? availableTier
      ? availableTier.days
      : (choicePrice.data?.dates ?? [])
    : tier
      ? tier.days
      : view.dates;
  const chosen = days.find((d) => d.day === day) ?? null;
  // A choice the diary no longer offers is no choice.
  useEffect(() => {
    if (day && !chosen) setDay(null);
    if (chosen && slot && !chosen.slots.includes(slot)) setSlot(null);
  }, [day, slot, chosen]);
  useEffect(() => {
    const offered = new Set(availableTier?.days.map((d) => d.day) ?? []);
    setFlexDays((picked) =>
      picked.every((d) => offered.has(d)) ? picked : picked.filter((d) => offered.has(d)),
    );
  }, [availableTier]);

  const exact = !quote.answerable || declined.length === 0;
  const due = exact
    ? {
        totalPence: tier?.totalPence ?? quote.totalPence,
        depositPence: tier?.depositPence ?? quote.deposit.duePence,
      }
    : choicePrice.data
      ? { totalPence: choicePrice.data.totalPence, depositPence: choicePrice.data.deposit.duePence }
      : null;
  const discount = exact ? (tier?.discountPence ?? 0) : (choicePrice.data?.discountPence ?? 0);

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
      if (partial && client.price) void choicePrice.refetch();
      // Whatever changed under the customer, the page shows it as it stands now.
      onChanged();
    },
  });

  const ready =
    due !== null &&
    (chooser === 'exact_date'
      ? Boolean(day && slot)
      : chooser === 'up_to_dates'
        ? flexDays.length > 0
        : true);
  const deposit = due ? pounds(due.depositPence) : '';
  const action = !ready
    ? chooser === 'up_to_dates'
      ? 'Pick your dates to hold and pay'
      : 'Book and pay the deposit'
    : chooser === 'exact_date'
      ? `Book ${dayLabel(day!)} · pay ${deposit} deposit`
      : chooser === 'up_to_dates'
        ? `Hold my dates · pay ${deposit} deposit`
        : `Hold my place · pay ${deposit} deposit`;
  const lines = (
    <QuoteLines
      lines={quote.lines}
      declined={declined}
      answerable={quote.answerable}
      onChange={(next) => {
        setDeclined(next);
        setProblem(null);
      }}
    />
  );
  const price = (
    <Price
      view={view}
      quote={quote}
      lines={lines}
      amountPence={due ? due.totalPence : null}
      discount={discount > 0 && tier ? `${tier.label} saves you ${pounds(discount)}` : null}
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

      {tiers.length > 0 && (
        <TierCards
          tiers={tiers}
          chosen={tierId}
          pricesExact={exact}
          onChoose={(next) => {
            setTierId(next);
            setProblem(null);
          }}
        />
      )}

      <Step title={chooser === 'business_picks' ? 'We pick the day' : 'When suits you?'}>
        {tier && <p className="hs-tiny">{tierHelp(tier, view.handymanName)}</p>}
        {view.handymanName && (
          <section aria-label="Your handyman" className="hs-row">
            <Avatar initials={view.handymanName.charAt(0).toUpperCase()} size={34} />
            <div>
              <b>
                {chooser === 'business_picks'
                  ? `${view.handymanName} fits you in`
                  : `Pick a time with ${view.handymanName}`}
              </b>
              {trustWords(view.trust) && <div className="hs-tiny hs-mut">{trustWords(view.trust)}</div>}
              <div className="hs-tiny hs-mut">
                Looked over your job: {durationLabel(quote.estimatedMinutes)} on site.
              </div>
            </div>
          </section>
        )}
        {chooser === 'business_picks' ? null : days.length === 0 ? (
          <p>
            We have no dates to show online just now.
            {view.business.whatsapp ? ' Message us and we will find you one.' : ''}
          </p>
        ) : chooser === 'up_to_dates' && tier ? (
          <FlexDays
            tier={availableTier ?? tier}
            picked={flexDays}
            onPick={(next) => {
              setFlexDays(next);
              setProblem(null);
            }}
          />
        ) : (
          <PickADay
            days={days}
            day={day}
            slot={slot}
            onPick={(nextDay, nextSlot) => {
              setDay(nextDay);
              setSlot(nextSlot);
              setProblem(null);
            }}
          />
        )}
      </Step>

      <div className="hs-stack">
        {problem && (
          <p role="alert" className="hs-alert">
            {problem}
          </p>
        )}
        {choicePrice.isError && (
          <p role="alert" className="hs-alert">
            {COULD_NOT_PRICE}
          </p>
        )}
        <Button
          variant="hy"
          disabled={!ready || pay.isPending}
          onClick={() => {
            if (!ready) return;
            setProblem(null);
            pay.mutate({
              paymentOption: 'deposit_then_balance',
              ...(tierId ? { tier: tierId } : {}),
              ...(declined.length ? { declined } : {}),
              ...(chooser === 'exact_date' ? { day: day!, slot: slot! } : {}),
              ...(chooser === 'up_to_dates' ? { days: flexDays } : {}),
            });
          }}
        >
          {action}
        </Button>
        {due && (
          <p className="hs-tiny hs-mut" style={{ textAlign: 'center' }}>
            Balance {pounds(due.totalPence - due.depositPence)} when the work is done.
          </p>
        )}
        <p style={{ textAlign: 'center' }}>
          {!ready
            ? 'Pick a date to book and pay the deposit in one step. There is no pay-later option.'
            : chooser === 'exact_date'
              ? `Books ${bookingLabel([day!], slot!)}. We keep it for you while you pay.`
              : 'We hold your place while you pay. Paying the deposit confirms it.'}
        </p>
        {view.business.whatsapp && (
          <div className="hs-row">
            <a href={whatsappLink(view.business.whatsapp)} className="hs-btn hs-btn-line hs-grow">
              Ask a question
            </a>
            <a
              href={whatsappLink(view.business.whatsapp, 'I would like to change something on my quote')}
              className="hs-btn hs-btn-line hs-grow"
            >
              Change something
            </a>
          </div>
        )}
        <p className="hs-tiny hs-mut" style={{ textAlign: 'center' }}>
          Pay through the Handy booking page. Your job and payment stay on one record.
        </p>
      </div>
    </Panel>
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
  const dated = Boolean(booking && booking.slot && booking.days.length > 0);
  const extra = view.extraWork ? <ExtraWork view={view} client={client} onChanged={onChanged} /> : null;
  if (view.visit === 'done' && booking)
    return (
      <Panel>
        {extra}
        <JobDone view={view} quote={quote} booking={booking} client={client} onChanged={onChanged} />
      </Panel>
    );
  if (!dated || !booking?.slot)
    return (
      <Panel>
        <section aria-label="Your booking" className="hs-stack">
          <h2>We have your payment</h2>
          <p>
            The date you chose was taken while your payment went through. We will be in touch to arrange one
            that suits you.
          </p>
          {booking && (
            <KeyValue
              rows={[
                ['Paid', pounds(booking.paidPence)],
                ['Left to pay', booking.balancePence > 0 ? pounds(booking.balancePence) : 'Nothing'],
              ]}
            />
          )}
          {booking?.invoiceUrl && <InvoiceLink href={booking.invoiceUrl} />}
        </section>
        {extra}
        <Price view={view} quote={quote} />
      </Panel>
    );
  return (
    <Panel>
      {extra}
      {view.dateChangeFeePence !== undefined && (
        <ChangeDate view={view} client={client} onChanged={onChanged} />
      )}
      <Tracker view={view} quote={quote} booking={{ ...booking, slot: booking.slot }} client={client} />
      <Price view={view} quote={quote} />
    </Panel>
  );
}

/** The same diary picker on a booked job; the existing date stays until confirmation. */
function ChangeDate({
  view,
  client,
  onChanged,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const queries = useQueryClient();
  const [day, setDay] = useState('');
  const [slot, setSlot] = useState<DiarySlot>('am');
  const [held, setHeld] = useState<{ changeId: string; feePence: number } | null>(null);
  const choose = useMutation({
    mutationFn: async () => {
      if (!client.holdDateChange) throw new Error('unavailable');
      return client.holdDateChange({ day, slot });
    },
    onSuccess: setHeld,
    onError: onChanged,
  });
  const confirm = useMutation({
    mutationFn: async () => {
      if (!held || !client.confirmDateChange) throw new Error('unavailable');
      return client.confirmDateChange({ changeId: held.changeId, acceptedFeePence: held.feePence });
    },
    onSuccess: (next) => {
      queries.setQueryData(['quote'], next);
      setHeld(null);
      setDay('');
    },
    onError: () => {
      setHeld(null);
      onChanged();
    },
  });
  const chosen = view.dates.find((d) => d.day === day);
  return (
    <section id="change-date" aria-label="Change your date" className="hs-stack">
      <h2>Change your date</h2>
      <p>
        {view.dateChangeFeePence
          ? 'Moving inside 24 hours adds £15 to your invoice.'
          : 'You can move your date free of charge at least 24 hours ahead.'}{' '}
        Your current booking stays until you confirm.
      </p>
      {held ? (
        <>
          <p>
            Confirm {bookingLabel([day], slot)}
            {held.feePence ? ' and add £15 to your invoice' : ' with no fee'}?
          </p>
          <Button variant="hy" busy={confirm.isPending} onClick={() => confirm.mutate()}>
            Confirm new date
          </Button>
          <Button variant="ghost" onClick={() => setHeld(null)}>
            Choose another date
          </Button>
        </>
      ) : (
        <>
          {view.dates.length === 0 ? (
            <p>No dates are available just now. Please message us.</p>
          ) : (
            <>
              <label>
                New date
                <select
                  aria-label="New date"
                  value={day}
                  onChange={(e) => {
                    const next = view.dates.find((d) => d.day === e.target.value);
                    setDay(e.target.value);
                    setSlot(next?.slots[0] ?? 'am');
                  }}
                >
                  <option value="">Choose a date</option>
                  {view.dates.map((d) => (
                    <option key={d.day} value={d.day}>
                      {dayLabel(d.day)}
                    </option>
                  ))}
                </select>
              </label>
              {chosen && (
                <label>
                  Time
                  <select
                    aria-label="New time"
                    value={slot}
                    onChange={(e) => setSlot(e.target.value as DiarySlot)}
                  >
                    {chosen.slots.map((s) => (
                      <option key={s} value={s}>
                        {s === 'am' ? 'Morning' : s === 'pm' ? 'Afternoon' : 'Full day'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Button variant="hy" disabled={!day} busy={choose.isPending} onClick={() => choose.mutate()}>
                Hold new date
              </Button>
            </>
          )}
        </>
      )}
      {(choose.isError || confirm.isError) && (
        <p role="alert">
          That date or fee has changed. Please choose again. Your current booking is still in place.
        </p>
      )}
    </section>
  );
}

/**
 * The job's status on the same link (PRD requirement 22): approved, booked, on the way, complete;
 * who is coming and when; and a way to message the business.
 */
function Tracker({
  view,
  quote,
  booking,
  client,
}: {
  view: QuotePageView;
  quote: Quote;
  booking: NonNullable<QuotePageView['booking']> & { slot: DiarySlot };
  client: QuoteClient;
}) {
  const now = useNow(60_000);
  const visit = view.visit ?? 'booked';
  const rank = { booked: 1, on_the_way: 2, arrived: 3, done: 4 }[visit];
  const name = view.handymanName;
  const lastDay = booking.days.at(-1);
  const datePassed = lastDay !== undefined && lastDay < ukDayOf(now) && visit === 'booked';
  const when = `${bookingLabel(booking.days, booking.slot)}${name ? `, with ${name}` : ''}.`;
  const approved = quote.lines.filter((line) => line.answer !== 'declined').length;
  const steps: { title: string; note?: string; done: boolean }[] = [
    {
      title: 'Approved',
      note: `${approved === 1 ? 'One job' : `${approved} jobs`} approved · ${pounds(booking.paidPence)} paid`,
      done: true,
    },
    {
      title: 'Booked',
      note: bookingLabel(booking.days, booking.slot),
      done: true,
    },
    {
      title: 'On the way',
      note: datePassed
        ? 'This date has passed and the job has not started.'
        : rank >= 3
          ? 'At yours'
          : rank >= 2
            ? `${name ?? 'Your handyman'} has set off`
            : `We'll message you when ${name ?? 'your handyman'} sets off`,
      done: rank >= 2,
    },
    {
      title: 'Complete',
      note:
        booking.balancePence > 0
          ? `Photos of the finished work, then the ${pounds(booking.balancePence)} balance`
          : 'Photos of the finished work',
      done: rank >= 4,
    },
  ];
  return (
    <section aria-label="Your booking" className="hs-stack">
      <h2>You're booked in{view.customerFirstName ? `, ${view.customerFirstName}` : ''}</h2>
      <p>{when}</p>
      {name && (
        <div className="hs-row">
          <Avatar initials={name.charAt(0).toUpperCase()} size={42} />
          <div>
            <b>{name}</b> is doing your job
            <div className="hs-tiny hs-mut">
              {view.jobTitle} · {durationLabel(quote.estimatedMinutes)}
            </div>
            {trustWords(view.trust) && <div className="hs-tiny hs-mut">{trustWords(view.trust)}</div>}
          </div>
        </div>
      )}
      <div className="hs-stack" aria-label="Your job">
        {steps.map((step) => (
          <CheckItem key={step.title} done={step.done} title={step.title} note={step.note} />
        ))}
      </div>
      {datePassed && (
        <p role="status">
          This date has passed and the job has not started. Message us and we will sort a new one.
        </p>
      )}
      <DeskContact business={view.business} />
      <Card tone="note">
        <b>Two quick things for the day</b>
        <div className="hs-tiny hs-mut">
          Where can {name ?? 'your handyman'} park, and will someone be in? Reply on WhatsApp.
        </div>
      </Card>
      <KeyValue
        rows={[
          ['Paid', pounds(booking.paidPence)],
          [
            booking.balancePence > 0 ? 'Due when the job is done' : 'Left to pay',
            booking.balancePence > 0 ? pounds(booking.balancePence) : 'Nothing',
          ],
        ]}
      />
      {view.business.whatsapp && (
        <div className="hs-row">
          <a
            href={whatsappLink(view.business.whatsapp, 'I would like to change the date')}
            className="hs-btn hs-btn-line hs-grow"
          >
            Change the date
          </a>
          <MessageUs whatsapp={view.business.whatsapp} businessName={view.business.name} client={client} />
        </div>
      )}
    </section>
  );
}

/**
 * "Message us": the business messages the customer on WhatsApp from its own number, through the
 * same gate as everything it sends, so their reply lands in its thread for the job. Never a
 * handyman's number or a masked one. Where that cannot be asked for, the business's WhatsApp opens.
 */
function MessageUs({
  whatsapp,
  businessName,
  client,
}: {
  whatsapp: string;
  businessName: string;
  client: QuoteClient;
}) {
  const ask = useMutation({ mutationFn: () => client.messageUs!() });
  if (!client.messageUs || ask.isError || (ask.data && !ask.data.sent))
    return (
      <a href={whatsappLink(whatsapp)} className="hs-btn hs-btn-navy hs-grow">
        Message us
      </a>
    );
  if (ask.data?.sent)
    return (
      <div className="hs-stack hs-grow">
        <p role="status">We have sent you a WhatsApp from {businessName}. Reply to it and we will help.</p>
        <a href={whatsappLink(whatsapp)} className="hs-btn hs-btn-line">
          Open WhatsApp
        </a>
      </div>
    );
  return (
    <Button
      variant="navy"
      block={false}
      className="hs-grow"
      disabled={ask.isPending}
      onClick={() => ask.mutate()}
    >
      Message us
    </Button>
  );
}

/** The same link once the work is finished: photos, what was done, then the balance. */
function JobDone({
  view,
  quote,
  booking,
  client,
  onChanged,
}: {
  view: QuotePageView;
  quote: Quote;
  booking: NonNullable<QuotePageView['booking']>;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const photos = view.photos ?? [];
  const [thanks, setThanks] = useState<string | null>(null);
  const tell = useMutation({
    mutationFn: (request: QuoteConcernRequest) => client.concern(request),
    onSuccess: () => setThanks('We have told the office, and someone will be in touch.'),
    onError: onChanged,
  });
  const [completionReason, setCompletionReason] = useState('');
  const signOff = useMutation({
    mutationFn: (verdict: 'happy' | 'not_happy') =>
      client.confirmCompletion!({
        verdict,
        ...(verdict === 'not_happy' ? { reason: completionReason } : {}),
      }),
    onSuccess: onChanged,
  });
  const canPay = photos.length > 0 && booking.balancePence > 0 && Boolean(booking.balancePayUrl);
  return (
    <section aria-label="The finished work" className="hs-stack">
      <h2>All done{view.customerFirstName ? `, ${view.customerFirstName}` : ''}</h2>
      {photos.length === 0 ? (
        <p>
          We are closing your job. Photos of the finished work come here first, and we will not ask you to pay
          until they are here.
        </p>
      ) : (
        <Photos items={photos.map((photo) => ({ label: photo.label }))} />
      )}
      <div className="hs-stack" aria-label="What was done">
        {quote.lines
          .filter((line) => line.answer !== 'declined')
          .map((line) => (
            <CheckItem key={line.description} done title={line.description} />
          ))}
      </div>
      <KeyValue
        rows={[
          ['Fixed price', pounds(quote.totalPence)],
          ['Paid', pounds(booking.paidPence)],
          ['Left to pay', booking.balancePence > 0 ? pounds(booking.balancePence) : 'Nothing'],
        ]}
      />
      {view.completion && view.completion.status !== 'passed' && client.confirmCompletion && (
        <div className="hs-stack" aria-label="Confirm the completed work">
          <p>Your handyman has signed off. Please confirm the completed work before we send your invoice.</p>
          <Button variant="hy" busy={signOff.isPending} onClick={() => signOff.mutate('happy')}>
            I confirm the work is complete
          </Button>
          <label>
            Something needs attention
            <textarea
              className="hs-field"
              value={completionReason}
              onChange={(event) => setCompletionReason(event.target.value)}
            />
          </label>
          <Button
            variant="line"
            disabled={!completionReason.trim() || signOff.isPending}
            onClick={() => signOff.mutate('not_happy')}
          >
            Ask Ben to help
          </Button>
          {signOff.isError && <p role="alert">Your confirmation could not be recorded. Try again.</p>}
        </div>
      )}
      {view.completion?.status === 'failed' && (
        <p role="status">
          Ben is checking an issue with the completed work. Your invoice will follow once it is resolved.
        </p>
      )}
      {canPay && (
        <a href={booking.balancePayUrl!} className="hs-btn hs-btn-hy hs-grow">
          Pay the {pounds(booking.balancePence)} balance
        </a>
      )}
      {photos.length > 0 && booking.balancePence > 0 && !booking.balancePayUrl && (
        <p role="status">
          Your bill is being prepared. We will not ask you to pay until it is here.
          {view.business.whatsapp ? ' Message us if you have a question.' : ''}
        </p>
      )}
      {booking.balancePence === 0 && <p>Nothing left to pay.</p>}
      {booking.invoiceUrl && <InvoiceLink href={booking.invoiceUrl} />}
      {thanks ? (
        <p role="status">{thanks}</p>
      ) : (
        <div className="hs-stack" role="group" aria-label="How was the visit?">
          <Button variant="line" onClick={() => setThanks('Thank you. Glad it went well.')}>
            It was great
          </Button>
          <Button variant="line" onClick={() => setThanks('Thank you. That is useful to know.')}>
            It was ok
          </Button>
          <Button
            variant="navy"
            disabled={tell.isPending}
            onClick={() => tell.mutate({ reason: 'not_happy' })}
          >
            Not happy
          </Button>
          <Button
            variant="ghost"
            disabled={tell.isPending}
            onClick={() => tell.mutate({ reason: 'not_right' })}
          >
            Something's not right
          </Button>
        </div>
      )}
      {tell.isError && (
        <p role="alert" className="hs-alert">
          {COULD_NOT_TELL}
        </p>
      )}
      {view.bookAgainPath && (
        <a href={view.bookAgainPath} className="hs-btn hs-btn-line hs-grow">
          Book again · ask for the same handyman
        </a>
      )}
      <p>
        Tell Handy about the new work. We’ll check the details and send a fresh quote. Message us from the
        number or email we already have and we’ll ask your previous handyman first; if they cannot take it,
        we’ll offer another vetted handyman for you to choose.
      </p>
      <DeskContact business={view.business} />
      <ProtectionSummary businessName={view.business.name} />
    </section>
  );
}

function InvoiceLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      Your invoice (PDF)
    </a>
  );
}

/** Extra work found on site: the new price, and the customer's answer before he starts it. */
function ExtraWork({
  view,
  client,
  onChanged,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onChanged: () => void;
}) {
  const extra = view.extraWork!;
  const paid = view.booking?.paidPence ?? 0;
  const balanceIfYes = Math.max(0, extra.totalPence - paid);
  const queries = useQueryClient();
  const answer = useMutation({
    mutationFn: (decision: 'accept' | 'decline') =>
      decision === 'accept'
        ? client.acceptExtraWork({ extraWorkId: extra.extraWorkId })
        : client.declineExtraWork({ extraWorkId: extra.extraWorkId }),
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: onChanged,
  });
  const name = view.handymanName ?? 'Your handyman';
  return (
    <section aria-label="Extra work" className="hs-stack">
      <Card tone="decision" className="hs-stack">
        <h2>{name} has found something extra</h2>
        <p>
          Extra work: {extra.title}, {pounds(extra.pricePence)}. He is at yours now. Nothing extra is done
          until you say yes.
          {extra.otherWorkChanged ? ' The time for the other work has been updated too.' : ''}
        </p>
        <p>
          <span className="hs-tiny hs-mut">New fixed price</span> <b>{pounds(extra.totalPence)}</b>
          {view.quote ? <span className="hs-tiny hs-mut"> was {pounds(view.quote.totalPence)}</span> : null}
          <span className="hs-tiny"> extra {pounds(extra.pricePence)}</span>
        </p>
        <ul aria-label="The job with the extra work" className="hs-stack">
          {extra.lines
            .filter((line) => line.answer !== 'declined')
            .map((line, index) => (
              <li key={index} className="hs-row hs-sp">
                <span>
                  {line.description === extra.title ? <b>New · </b> : null}
                  {line.description}
                </span>
                <span>{pounds(line.pricePence)}</span>
              </li>
            ))}
        </ul>
        <p style={{ fontWeight: 700 }}>New job total {pounds(extra.totalPence)}</p>
        <p className="hs-tiny hs-mut">
          Your {pounds(paid)} deposit stands. If you say yes, the balance when the work is done becomes{' '}
          {pounds(balanceIfYes)}.
        </p>
        <Button variant="hy" disabled={answer.isPending} onClick={() => answer.mutate('accept')}>
          Yes, do the extra · {pounds(extra.totalPence)} in all
        </Button>
        <Button variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate('decline')}>
          No, just the original work
        </Button>
        {view.business.whatsapp && (
          <a
            href={whatsappLink(
              view.business.whatsapp,
              `I have a question about the extra work: ${extra.title}`,
            )}
            className="hs-btn hs-btn-line hs-grow"
          >
            Ask a question
          </a>
        )}
        {answer.isError && (
          <p role="alert" className="hs-alert">
            {answer.error instanceof QuoteFailure && answer.error.code === 'below_paid'
              ? CANNOT_ACCEPT_ONLINE
              : COULD_NOT_ANSWER}
          </p>
        )}
      </Card>
    </section>
  );
}

function trustWords(trust: QuotePageView['trust']): string | null {
  if (!trust) return null;
  const parts = [trust.identity, trust.insured, trust.rating].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The short customer explanation, grounded in the signed guarantee and Handy booking record. */
function ProtectionSummary({ businessName }: { businessName: string }) {
  return (
    <section aria-label="Handy booking protection">
      <Card tone="note" className="hs-stack">
        <b>What booking through {businessName} means</b>
        <p>
          Your job and payment stay on one Handy record. If the work is not right, tell us and we will review
          it and put it right at no charge within 12 months of the job. Any agreed fix or return visit is
          recorded against your job. If extra work is needed, you accept a revised quote before it starts.
          Your legal rights still apply.
        </p>
      </Card>
    </section>
  );
}

function InsuranceProof({ insurance }: { insurance: NonNullable<QuotePageView['trust']>['insurance'] }) {
  if (!insurance) return null;
  return (
    <section aria-label="Insurance details">
      <Card className="hs-stack">
        <b>Insurance details</b>
        <p>{insurance.insurer}</p>
        <p>
          Policy period: {insuranceDate(insurance.validFrom)} to {insuranceDate(insurance.validUntil)}
        </p>
        <ul>
          {insurance.limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

function insuranceDate(day: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
}

function Handyman({
  name,
  minutes,
  trust,
}: {
  name: string;
  minutes?: number;
  trust?: QuotePageView['trust'];
}) {
  return (
    <section aria-label="Your handyman">
      <Card>
        <div className="hs-row">
          <Avatar initials={name.charAt(0).toUpperCase()} size={56} />
          <div>
            <p className="hs-ey">Your handyman</p>
            <p className="hs-big">{name}</p>
            {trustWords(trust) && <p className="hs-tiny hs-mut">{trustWords(trust)}</p>}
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

/** One desk and number throughout the job, including changes and problems. */
function DeskContact({ business }: { business: QuotePageView['business'] }) {
  return (
    <Card tone="note" className="hs-stack">
      <b>Handy is here to help</b>
      <p>
        Need to change something, report a problem, or tell us your handyman cannot come? Contact the Handy
        desk on the same number. We’ll help arrange a replacement if one is available and agree it with you.
      </p>
      {business.whatsapp && (
        <a href={whatsappLink(business.whatsapp)} className="hs-btn hs-btn-line">
          Message the Handy desk · {business.whatsapp}
        </a>
      )}
    </Card>
  );
}
