/**
 * The customer's quote page: the quote behind a link, the date picked on it, and paid for once.
 *
 * The layout is the contextual quote page customers know from the current app, restated for this
 * one: a sticky contact bar, the headline the pricing engine wrote for this customer, and one card
 * that carries the price, the jobs, the date and the payment. Below it, who is coming and what is
 * included. No file was copied from the old repository.
 *
 * The page decides nothing. The price, the deposit, the dates on offer and whether the price is
 * still held are what the API answered (`QuotePageView`); pressing pay asks the API to hold the date
 * and start the payment, and sends the customer where it says.
 */
import type {
  DiarySlot,
  PaymentOption,
  QuoteCheckoutRefusal,
  QuoteCheckoutRequest,
  QuotePageView,
} from '@handy-os/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, Check, Clock, LoaderCircle, Lock, MessageCircle, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNow } from '../lib/clock';
import { cn } from '../lib/cn';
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
        <Message title="Opening your quote">
          <LoaderCircle aria-hidden className="mx-auto h-5 w-5 animate-spin text-slate-400" />
        </Message>
      </Frame>
    );
  if (page.isError)
    return (
      <Frame>
        {page.error instanceof QuoteFailure && page.error.status === 404 ? (
          <Message title="This link does not open a quote">
            Check the link in the message we sent you, or message us and we will send it again.
          </Message>
        ) : (
          <Message
            title="We could not load your quote"
            action={<PrimaryButton onClick={() => void page.refetch()}>Try again</PrimaryButton>}
          >
            Check your connection and try again.
          </Message>
        )}
      </Frame>
    );

  const view = page.data;
  return (
    <Frame business={view.business}>
      <Hero view={view} />
      <main className="mx-auto -mt-16 flex w-full max-w-3xl flex-col gap-8 px-4 pb-16">
        {view.state === 'unavailable' || !view.quote ? (
          <Panel>
            <Message title="Your quote is being updated">
              We are making a change to your quote. This page will show it as soon as it is ready.
            </Message>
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

// ---------------------------------------------------------------- the frame

function Frame({ business, children }: { business?: QuotePageView['business']; children: ReactNode }) {
  return (
    // The rest of the app is dark; a customer's page is light, as their quote page has always been.
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-900" style={{ colorScheme: 'light' }}>
      <header className="sticky top-0 z-10 border-b border-white/10 bg-slate-900/95 backdrop-blur">
        <div className="mx-auto flex min-h-14 max-w-3xl items-center justify-between gap-3 px-4">
          <span className="text-base font-extrabold tracking-[-0.02em] text-white">
            {business?.name ?? 'Your quote'}
          </span>
          {business?.whatsapp && (
            <a
              href={whatsappLink(business.whatsapp)}
              className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-semibold text-white hover:text-brand"
            >
              <MessageCircle aria-hidden className="h-4 w-4" />
              Message us
            </a>
          )}
        </div>
      </header>
      {children}
    </div>
  );
}

function Hero({ view }: { view: QuotePageView }) {
  const headline = view.quote?.headline ?? view.jobTitle;
  return (
    <section className="bg-gradient-to-b from-slate-900 to-navy px-4 pt-10 pb-24 text-white">
      <div className="mx-auto flex max-w-3xl flex-col items-start gap-4">
        <p className="rounded-full border border-brand/40 bg-brand/10 px-3 py-1 text-xs font-bold tracking-[0.08em] text-brand uppercase">
          Your quote{view.customerFirstName ? `, ${view.customerFirstName}` : ''}
        </p>
        <h1 className="text-4xl leading-[1.05] font-extrabold tracking-tight sm:text-5xl">{headline}</h1>
        {view.quote?.message && <p className="max-w-xl text-lg text-slate-300">{view.quote.message}</p>}
      </div>
    </section>
  );
}

/** The card everything to do with the price sits in. */
function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'rounded-3xl bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 p-4 shadow-2xl sm:p-6',
        className,
      )}
    >
      <div className="flex flex-col gap-6 rounded-2xl bg-white p-5 sm:p-6">{children}</div>
    </div>
  );
}

function Message({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-12 text-center">
      <h2 className="text-xl font-extrabold tracking-tight text-slate-900">{title}</h2>
      {children && <div className="text-sm text-slate-600">{children}</div>}
      {action}
    </div>
  );
}

function PrimaryButton({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-brand px-5 text-lg font-extrabold text-slate-900 transition-colors hover:bg-brand-dark hover:text-white active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500',
        className,
      )}
      {...props}
    />
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  const id = `step-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-lg font-extrabold tracking-tight text-slate-900">
        {title}
      </h2>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- the price

function Price({ view, quote, held }: { view: QuotePageView; quote: Quote; held?: ReactNode }) {
  return (
    <section
      aria-label="Your price"
      className="flex flex-col gap-4 rounded-2xl border-2 border-brand bg-gradient-to-br from-green-50 to-emerald-50 p-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold tracking-[0.08em] text-brand-dark uppercase">Fixed price</p>
          <p className="text-5xl leading-none font-extrabold tracking-tight text-slate-900">
            {pounds(quote.totalPence)}
          </p>
          <p className="mt-1 text-sm text-slate-600">
            {quote.vatPence > 0 ? `Includes ${pounds(quote.vatPence)} VAT` : 'No VAT to add'}
          </p>
        </div>
        {held}
      </div>
      <ul className="flex flex-col divide-y divide-brand/20 border-t border-brand/30">
        {quote.lines.map((line, index) => (
          <li key={index} className="flex flex-col gap-0.5 py-3">
            <div className="flex items-baseline justify-between gap-4">
              <span className="font-semibold text-slate-900">{line.description}</span>
              <span className="shrink-0 font-semibold text-slate-900">{pounds(line.pricePence)}</span>
            </div>
            {line.includesMaterials && <span className="text-sm text-slate-600">Materials included</span>}
            {line.notIncluded.length > 0 && (
              <span className="text-sm text-slate-600">Not included: {line.notIncluded.join(', ')}</span>
            )}
          </li>
        ))}
      </ul>
      {view.handymanName && (
        <p className="text-sm text-slate-700">
          <span className="font-semibold text-slate-900">{view.handymanName}</span> will do the work,{' '}
          {durationLabel(quote.estimatedMinutes)} on site.
        </p>
      )}
    </section>
  );
}

/** The seal that says the price is held, and for how much longer. */
function PriceHeld({ until }: { until: string }) {
  const now = useNow(1_000);
  return (
    <p className="inline-flex items-center gap-2 rounded-full bg-slate-900 px-3 py-1.5 text-xs font-bold tracking-[0.06em] text-white uppercase">
      <Lock aria-hidden className="h-3.5 w-3.5 text-brand" />
      Price held for {countdownLabel(until, now)}
    </p>
  );
}

// ---------------------------------------------------------------- book and pay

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
    <p
      role="status"
      className="flex items-center gap-2 rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-700"
    >
      <LoaderCircle aria-hidden className="h-4 w-4 shrink-0 animate-spin" />
      Checking your payment. This page will update when it arrives.
    </p>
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
          <p className="rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-700">
            We have no dates to show online just now.
            {view.business.whatsapp ? ' Message us and we will find you one.' : ''}
          </p>
        ) : (
          <>
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {shown.map((date) => (
                <li key={date.day}>
                  <button
                    type="button"
                    aria-pressed={date.day === day}
                    onClick={() => pick(date.day)}
                    className={cn(
                      'min-h-12 w-full rounded-xl border-2 px-2 text-sm font-semibold transition-colors',
                      date.day === day
                        ? 'border-brand bg-brand/10 text-slate-900'
                        : 'border-slate-200 text-slate-700 hover:border-brand/60',
                    )}
                  >
                    {dayLabel(date.day)}
                  </button>
                </li>
              ))}
            </ul>
            {!showAll && view.dates.length > DATES_SHOWN && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="min-h-11 self-start text-sm font-semibold text-brand-dark underline"
              >
                Show more dates
              </button>
            )}
            {chosen && (
              <div
                role="group"
                aria-label={`Time on ${dayLabel(chosen.day)}`}
                className="grid grid-cols-2 gap-2"
              >
                {chosen.slots.map((part) => (
                  <button
                    key={part}
                    type="button"
                    aria-pressed={part === slot}
                    onClick={() => {
                      setSlot(part);
                      setProblem(null);
                    }}
                    className={cn(
                      'flex min-h-14 flex-col items-center justify-center rounded-xl border-2 px-3 py-2 text-sm transition-colors',
                      part === slot
                        ? 'border-brand bg-brand/10 text-slate-900'
                        : 'border-slate-200 text-slate-700 hover:border-brand/60',
                    )}
                  >
                    <span className="font-semibold">{SLOT_LABELS[part].name}</span>
                    <span className="text-xs text-slate-500">{SLOT_LABELS[part].hours}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </Step>

      <Step title="How would you like to pay?">
        <div role="radiogroup" aria-label="How would you like to pay?" className="grid gap-2 sm:grid-cols-2">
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
        <p className="text-sm text-slate-600">
          {option === 'pay_in_full'
            ? 'Paid in full today: nothing more to pay when the job is done.'
            : 'Your deposit covers your materials in full, plus part of the labour. The rest is due when the job is done.'}
        </p>
      </Step>

      <div className="flex flex-col gap-3">
        {problem && (
          <p
            role="alert"
            className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {problem}
          </p>
        )}
        <PrimaryButton
          disabled={!day || !slot || pay.isPending}
          onClick={() => {
            if (!day || !slot) return;
            setProblem(null);
            pay.mutate({ day, slot, paymentOption: option });
          }}
        >
          {pay.isPending && <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" />}
          {option === 'pay_in_full' ? `Pay ${pounds(due)} now` : `Pay ${pounds(due)} deposit`}
        </PrimaryButton>
        <p className="text-center text-sm text-slate-600">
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
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onChoose}
      className={cn(
        'flex min-h-16 flex-col items-start justify-center rounded-xl border-2 px-4 py-3 text-left transition-colors',
        checked ? 'border-brand bg-brand/10' : 'border-slate-200 hover:border-brand/60',
      )}
    >
      <span className="font-semibold text-slate-900">{title}</span>
      <span className="text-sm text-slate-600">{terms}</span>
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
    <section
      aria-label="Your payment"
      className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4"
    >
      <h2 className="text-lg font-extrabold tracking-tight text-slate-900">Payment in progress</h2>
      <p className="flex items-start gap-2 text-sm text-slate-700">
        <Clock aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark" />
        <span>
          Your payment for{' '}
          <span className="font-semibold text-slate-900">{bookingLabel([checkout.day], checkout.slot)}</span>{' '}
          is under way. It stays open until {clockLabel(checkout.holdExpiresAt)}; after that, or if you cancel
          it, you can choose again at the same price.
        </span>
      </p>
      <a
        href={checkout.payUrl}
        className="inline-flex min-h-12 items-center justify-center rounded-xl bg-slate-900 px-5 text-base font-bold text-white hover:bg-slate-700"
      >
        Finish paying {pounds(checkout.amountPence)}
      </a>
      <button
        type="button"
        disabled={cancel.isPending}
        onClick={() => cancel.mutate()}
        className="min-h-11 text-sm font-semibold text-slate-700 underline disabled:text-slate-400"
      >
        Cancel this payment and choose again
      </button>
      {cancel.isError && (
        <p role="alert" className="text-sm text-red-700">
          {COULD_NOT_CANCEL}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- expired, accepted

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
      <section aria-label="This quote has expired" className="flex flex-col gap-3">
        <p className="text-xs font-bold tracking-[0.08em] text-red-700 uppercase">Price lock lapsed</p>
        <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">This quote has expired</h2>
        <p className="text-slate-600">
          We held your price of {pounds(quote.totalPence)} for a few days after you first opened it.{' '}
          {view.canRefresh
            ? 'You can refresh it here: the new price is five per cent more, rounded up to the pound, and is held again from when you see it.'
            : 'Message us and we will issue your quote again.'}
        </p>
        {view.canRefresh && (
          <PrimaryButton disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            {refresh.isPending ? 'Refreshing your quote' : 'Refresh my quote'}
          </PrimaryButton>
        )}
        {refresh.isError && (
          <p role="alert" className="text-sm text-red-700">
            {COULD_NOT_REFRESH}
          </p>
        )}
        {view.business.whatsapp && (
          <a
            href={whatsappLink(view.business.whatsapp)}
            className="inline-flex min-h-14 items-center justify-center gap-2 rounded-xl bg-brand px-5 text-lg font-extrabold text-slate-900 hover:bg-brand-dark hover:text-white"
          >
            <MessageCircle aria-hidden className="h-5 w-5" />
            Message us
          </a>
        )}
      </section>
      <ul aria-label="What was quoted" className="flex flex-col gap-1 text-sm text-slate-500">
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
      <section aria-label="Your booking" className="flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <CalendarCheck aria-hidden className="mt-1 h-7 w-7 shrink-0 text-brand-dark" />
          <div>
            <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">
              {dated
                ? `You're booked in${view.customerFirstName ? `, ${view.customerFirstName}` : ''}`
                : 'We have your payment'}
            </h2>
            <p className="text-slate-600">
              {dated && booking.slot
                ? `${bookingLabel(booking.days, booking.slot)}${view.handymanName ? `, with ${view.handymanName}` : ''}.`
                : 'The date you chose was taken while your payment went through. We will be in touch to arrange one that suits you.'}
            </p>
          </div>
        </div>
        {booking && (
          <dl className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-100 p-4 text-sm">
            <div>
              <dt className="text-slate-500">Paid</dt>
              <dd className="text-lg font-extrabold text-slate-900">{pounds(booking.paidPence)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">
                {booking.balancePence > 0 ? 'Due when the job is done' : 'Left to pay'}
              </dt>
              <dd className="text-lg font-extrabold text-slate-900">
                {booking.balancePence > 0 ? pounds(booking.balancePence) : 'Nothing'}
              </dd>
            </div>
          </dl>
        )}
        {booking?.invoiceUrl && (
          <a
            href={booking.invoiceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-brand-dark underline"
          >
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
    <section
      aria-label="Extra work"
      className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4"
    >
      <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
        Extra work: {extra.title}, {pounds(extra.pricePence)}
      </h2>
      <p className="text-slate-600">
        {handymanName ?? 'Your handyman'} found this on site and starts it only once you accept.
        {extra.otherWorkChanged ? ' The time for the other work has been updated too.' : ''}
      </p>
      <ul aria-label="The job with the extra work" className="flex flex-col gap-1 text-sm text-slate-700">
        {extra.lines.map((line, index) => (
          <li key={index} className="flex justify-between gap-3">
            <span>{line.description}</span>
            <span className="font-semibold">{pounds(line.pricePence)}</span>
          </li>
        ))}
      </ul>
      <p className="font-bold text-slate-900">New job total {pounds(extra.totalPence)}</p>
      <PrimaryButton disabled={answer.isPending} onClick={() => answer.mutate('accept')}>
        Accept the extra work
      </PrimaryButton>
      <button
        type="button"
        disabled={answer.isPending}
        onClick={() => answer.mutate('decline')}
        className="min-h-11 text-sm font-semibold text-slate-700 underline disabled:text-slate-400"
      >
        Decline it
      </button>
      {answer.isError && (
        <p role="alert" className="text-sm text-red-700">
          {COULD_NOT_ANSWER}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- below the card

function Handyman({ name, minutes }: { name: string; minutes?: number }) {
  return (
    <section
      aria-label="Your handyman"
      className="flex items-center gap-4 rounded-3xl bg-navy p-6 text-white"
    >
      <span
        aria-hidden
        className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-brand text-2xl font-extrabold text-slate-900"
      >
        {name.charAt(0).toUpperCase()}
      </span>
      <div>
        <p className="text-xs font-bold tracking-[0.08em] text-brand uppercase">Your handyman</p>
        <p className="text-xl font-extrabold tracking-tight">{name}</p>
        {minutes !== undefined && minutes > 0 && (
          <p className="text-sm text-slate-300">Looked over your job: {durationLabel(minutes)} on site.</p>
        )}
      </div>
    </section>
  );
}

function Included({ bullets }: { bullets: string[] }) {
  return (
    <section aria-label="What is included" className="flex flex-col gap-3 rounded-3xl bg-white p-6 shadow-sm">
      <h2 className="text-lg font-extrabold tracking-tight text-slate-900">What is included</h2>
      <ul className="flex flex-col gap-2">
        {bullets.map((bullet) => (
          <li key={bullet} className="flex items-start gap-2 text-slate-700">
            <Check aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-brand-dark" />
            {bullet}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Footer({ business }: { business: QuotePageView['business'] }) {
  return (
    <footer className="mt-auto bg-slate-900 px-4 py-8 text-sm text-slate-400">
      <div className="mx-auto flex max-w-3xl flex-col gap-1">
        <p className="flex items-center gap-2 font-semibold text-white">
          <ShieldCheck aria-hidden className="h-4 w-4 text-brand" />
          {business.name}
        </p>
        <p>
          {business.vatNumber
            ? `Prices include VAT. VAT registration ${business.vatNumber}.`
            : 'Not registered for VAT: there is none to add.'}
        </p>
      </div>
    </footer>
  );
}
