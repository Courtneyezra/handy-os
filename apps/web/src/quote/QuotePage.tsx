/**
 * The customer's quote page: the quote behind a link, the date picked on it, and paid for once.
 *
 * An exact port of the old contextual quote (handyservices-app `PersonalizedQuotePage`'s live
 * contextual branch): the sticky contact header, the value hero, the price card raised into the
 * hero's seam (`QuoteCard`, the old `UnifiedQuoteCard`, with Handy OS's date tiers, Flex among
 * them), then the Handy Guarantee, "meet your handyman", "buy cheap, buy twice", the proof and the
 * comparison. The page wears the skin of the handyman who accepted
 * the job (ruling 45), or the business's own while nobody holds it.
 *
 * The page decides nothing. The price, the deposit, the dates on offer and whether the price is
 * still held are what the API answered (`QuotePageView`); pressing pay asks the API to hold the date
 * and start the payment, and sends the customer where it says. A trust line is shown only when the
 * view carries one from business settings: nothing here invents "insured" or a rating. The page
 * takes the deposit (today's rule) and does not offer pay later.
 */
import type {
  DiarySlot,
  QuoteConcernRequest,
  QuotePageLine,
  QuotePageView,
  ServiceOption,
  TenantAtHome,
} from '@handy-os/contracts';
import { Avatar, Button, Card, CheckItem, KeyValue, Photos } from '@handy-os/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useNow } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { declinedKeys, visitLines } from './eitherOr';
import type { Track } from './express/track';
import { useQuoteView } from './express/useQuoteView';
import { AgreedPrice, Lines, QuoteCard } from './QuoteCard';
import { LandlordApproval } from './LandlordApproval';
import { Reels } from './Reels';
import { PayerApprovalPage } from '../r15/handyman/PayerApprovalPage';
import type { PayerLine } from '../r15/handyman/types';
import { QuoteIntro, type INTRO_PACE } from './QuoteIntro';
import {
  BuyCheap,
  Compare,
  Footer,
  HandyGuarantee,
  type DaysOnOffer,
  MeetHandyman,
  PaidHero,
  SocialProof,
  StickyHeader,
  ValueHero,
} from './Sections';
import { EarlierTime } from './picks/EarlierTime';
import './tailwind.css';
import {
  bookingLabel,
  dayLabel,
  durationLabel,
  firstSlot,
  pounds,
  SLOT_LABELS,
  ukDayOf,
  whatsappLink,
} from './format';

type Quote = NonNullable<QuotePageView['quote']>;

const COULD_NOT_REFRESH = 'We could not refresh your quote. Please message us and we will issue it again.';
const COULD_NOT_ANSWER = 'We could not record your answer. Please try again in a moment.';
const ANSWER_REFUSALS: Partial<Record<string, string>> = {
  below_paid: 'This change cannot be accepted online. Handy will be in touch.',
  visit_changed: 'When the extra work would be done has changed. Please check it above and answer again.',
  no_day: 'The extra work was not added, as there is no free day for it. Nothing has changed.',
};
const COULD_NOT_TELL = 'We could not send that. Please message us, or try again in a moment.';

export interface QuotePageProps {
  client: QuoteClient;
  /** Whether the customer has just come back from paying. */
  returnedFromPaying?: boolean;
  /** Back from the card page by its back link: nothing was paid there. */
  leftPaying?: boolean;
  /** Send the customer to pay. The browser's own navigation when not given. */
  onPay?: (payUrl: string) => void;
  /** Play the opening stage and the welcome offer before the quote: a first visit's. */
  intro?: boolean;
  /** The opening is over; `gift` is the welcome gift picked on it, or null. */
  onIntroDone?: (gift: string | null) => void;
  /** The welcome gift the customer picked, by id, and a change to it. */
  gift?: string | null;
  onGiftChange?: (gift: string | null) => void;
  /** The opening's beats; the old app's unless a test shortens them. */
  introPace?: typeof INTRO_PACE;
  /** A return visit to the link: the price seal is calm, as the old page showed a returning customer. */
  returning?: boolean;
  /** The page's record of what the customer does. */
  track?: Track | undefined;
  /** A paid job still without its address: the step that asks for it, until saved. */
  addressStep?: ReactNode;
  /** The days Handy's instant price can start, which a landlord's pay sheet offers in place of a diary's. */
  instantDays?: QuotePageView['dates'] | null;
}

export function QuotePage({
  client,
  returnedFromPaying = false,
  leftPaying = false,
  onPay,
  intro = false,
  onIntroDone,
  gift = null,
  onGiftChange,
  introPace,
  returning = false,
  track,
  addressStep,
  instantDays = null,
}: QuotePageProps) {
  const [pickedOptions, setPickedOptions] = useState<ServiceOption[]>([]);
  const [offers, setOffers] = useState<DaysOnOffer | null>(null);
  const [tenant, setTenant] = useState<TenantAtHome>({ firstName: '', mobile: '' });
  const [chosenDeclines, setDeclined] = useState<string[]>([]);
  const cameBackAt = useRef(Date.now());
  const page = useQuoteView(client, returnedFromPaying ? cameBackAt.current : null);

  // The opening is for a quote still to be booked. A paid, expired or changing quote, or a payment
  // under way, opens straight onto the page.
  const fresh = page.data?.state === 'open' && !page.data.checkout;
  const staging = intro && !returnedFromPaying && !leftPaying && !page.isError && (page.isPending || fresh);
  const skipped = intro && !staging;
  useEffect(() => {
    if (skipped) onIntroDone?.(null);
  }, [skipped, onIntroDone]);
  if (staging)
    return (
      <QuoteIntro
        view={page.data ?? null}
        onDone={(picked) => onIntroDone?.(picked)}
        {...(introPace ? { pace: introPace } : {})}
      />
    );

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
  const declined = view.quote ? declinedKeys(view.quote, chosenDeclines) : [];
  const giftOption = view.welcomeGift?.options.find((option) => option.id === gift);
  const keptPence = visitLines(view.quote?.lines ?? [], declined).reduce(
    (sum, line) => sum + line.pricePence,
    0,
  );
  const optionMinutes =
    client.price && !view.quote?.lines.some((line) => line.serviceOption)
      ? (view.serviceOptions ?? [])
          .filter((option) => pickedOptions.includes(option.option))
          .reduce((sum, option) => sum + option.minutes, 0)
      : 0;
  const visitMinutes =
    (view.quote?.estimatedMinutes ?? 0) +
    optionMinutes +
    (giftOption && keptPence >= view.welcomeGift!.minQuotePence ? giftOption.minutes : 0);

  if (view.state === 'open' && view.quote && view.landlord)
    return (
      <Frame business={view.business} skin={view.skin ?? null}>
        <LandlordApproval
          view={view}
          landlord={view.landlord}
          days={instantDays ?? view.dates}
          client={client}
          onChanged={() => void page.refetch()}
          returnedFromPaying={returnedFromPaying}
          offered={view.serviceOptions ?? []}
          picked={pickedOptions}
          setPicked={setPickedOptions}
          tenant={tenant}
          setTenant={setTenant}
          payCard={
            <QuoteCard
              view={instantDays ? { ...view, dates: instantDays } : view}
              quote={view.quote}
              client={client}
              waitingForPayment={returnedFromPaying}
              leftPaying={leftPaying}
              onPay={onPay ?? ((url) => window.location.assign(url))}
              onChanged={() => void page.refetch()}
              declined={declined}
              setDeclined={setDeclined}
              picked={pickedOptions}
              setPicked={setPickedOptions}
              tenant={tenant}
              gift={gift}
              onGiftChange={onGiftChange}
              calm={returning}
              track={track}
              onOffers={setOffers}
            />
          }
          below={
            <>
              <HandyGuarantee view={view} imageUrl={view.skin?.scenes?.guarantee} offers={offers} />
              <MeetHandyman view={view} minutes={visitMinutes} />
              <Reels view={view} />
              <InsuranceProof insurance={view.trust?.insurance} />
              {view.quote.bullets.length > 0 && <Included bullets={view.quote.bullets} />}
              <Footer business={view.business} />
              <div className="h-16 bg-slate-50" aria-hidden="true" />
            </>
          }
        />
      </Frame>
    );

  if (view.state === 'open' && view.quote)
    return (
      <Frame business={view.business} skin={view.skin ?? null}>
        <ValueHero view={view}>
          {view.quote.explanation && <Explanation text={view.quote.explanation} />}
        </ValueHero>
        {/* The price card straddles the hero's seam, as the old page lifted it. */}
        <div className="relative z-30 -mt-20 md:-mt-28 mb-4 px-4">
          <div className="w-full max-w-2xl md:max-w-5xl mx-auto">
            <QuoteCard
              view={view}
              quote={view.quote}
              client={client}
              waitingForPayment={returnedFromPaying}
              leftPaying={leftPaying}
              onPay={onPay ?? ((url) => window.location.assign(url))}
              onChanged={() => void page.refetch()}
              declined={declined}
              setDeclined={setDeclined}
              picked={pickedOptions}
              setPicked={setPickedOptions}
              gift={gift}
              onGiftChange={onGiftChange}
              calm={returning}
              track={track}
              onOffers={setOffers}
            />
          </div>
        </div>
        <HandyGuarantee view={view} imageUrl={view.skin?.scenes?.guarantee} offers={offers} />
        <MeetHandyman view={view} minutes={visitMinutes} />
        <BuyCheap />
        <SocialProof view={view} />
        <Compare />
        <Footer business={view.business} />
        {/* Room under the footer for the sticky booking bar, so the footer and its link to the
            privacy notice can be scrolled clear of it. */}
        <div className="h-32 bg-slate-50" aria-hidden="true" />
      </Frame>
    );

  // Every other state is the old paid hub's column: the confirmation first, never the pitch.
  return (
    <Frame business={view.business} skin={view.skin ?? null}>
      <div className="px-4 pt-8 pb-16">
        <div className="w-full max-w-lg mx-auto space-y-6">
          {/* An amendment waiting for their answer comes first: he is waiting at the door. */}
          {view.state === 'accepted' && view.quote && view.extraWork && (
            <ExtraWork view={view} quote={view.quote} client={client} onChanged={() => void page.refetch()} />
          )}
          {view.repairHome && (
            <Panel>
              <p className="font-semibold">
                {view.landlord?.ownJob ? 'Your job' : 'Your tenant’s repair'} at {view.repairHome}
              </p>
              {view.landlord?.bookedUnderLimit && (
                <p>Booked under your {pounds(view.landlord.limitPence)} limit.</p>
              )}
            </Panel>
          )}
          {view.quote?.explanation && view.state !== 'unavailable' && (
            <Panel>
              <Explanation text={view.quote.explanation} light />
            </Panel>
          )}
          {view.cancelled ? (
            <Panel>
              <Quiet title="We have had to cancel this job">
                {view.cancelled.paid
                  ? 'We’re sorry. As the Handy Guarantee promises, what you paid goes back to the card you paid with. A refund can take 5 to 10 working days to reach it.'
                  : 'We’re sorry. There is nothing to pay.'}
              </Quiet>
            </Panel>
          ) : view.state === 'unavailable' || !view.quote ? (
            <Panel>
              <Quiet title="Your quote is being updated">
                We are making a change to your quote. This page will show it as soon as it is ready.
              </Quiet>
            </Panel>
          ) : view.state === 'accepted' ? (
            <Accepted
              view={view}
              quote={view.quote}
              client={client}
              onChanged={() => void page.refetch()}
              addressStep={addressStep}
            />
          ) : (
            <Expired view={view} quote={view.quote} client={client} onChanged={() => void page.refetch()} />
          )}
          {view.state !== 'unavailable' && (
            <MeetHandyman view={view} minutes={view.quote?.estimatedMinutes} compact />
          )}
          <InsuranceProof insurance={view.trust?.insurance} />
          {view.quote && view.quote.bullets.length > 0 && <Included bullets={view.quote.bullets} />}
        </div>
      </div>
      <Footer business={view.business} />
    </Frame>
  );
}

/** The page's frame: the old page's root, and its sticky contact header. */
function Frame({
  business,
  skin = null,
  children,
}: {
  business?: QuotePageView['business'];
  skin?: QuotePageView['skin'];
  children: ReactNode;
}) {
  return (
    <div className="cq-tw">
      <div className="min-h-screen bg-slate-50 font-sans selection:bg-[#7DB00E] selection:text-white relative text-slate-900">
        <StickyHeader business={business} skin={skin} />
        {children}
      </div>
    </div>
  );
}

/**
 * The plain-English explanation the page leads with: what the work is, and why it costs what it does.
 * In the hero a long one is cut to three lines (four on a computer) so the price card stays in view;
 * the paid and expired pages' light panel always shows it whole.
 */
export function Explanation({ text, light = false }: { text: string; light?: boolean }) {
  const [open, setOpen] = useState(false);
  const wordsId = useId();
  const { runsOver, words, allowance } = useRunsOver(text);
  const cut = !light && runsOver && !open;
  return (
    <section
      aria-labelledby="explanation-heading"
      className={
        light
          ? 'text-left space-y-2'
          : 'relative z-10 w-full max-w-xl mx-auto mb-24 md:mb-32 text-center space-y-3 rounded-2xl bg-white/[0.06] ring-1 ring-white/10 backdrop-blur-sm px-6 py-6'
      }
    >
      <h2
        id="explanation-heading"
        className={`text-xs font-bold uppercase tracking-[0.2em] ${light ? 'text-slate-500' : 'text-[#7DB00E]'}`}
      >
        What we will do
      </h2>
      <div className="relative">
        {/* Cut short, the paragraphs run on with no space between them, so the cut falls between lines. */}
        <div
          id={wordsId}
          ref={words}
          className={cut ? `overflow-hidden ${HERO_CUT}` : light ? 'space-y-2' : 'space-y-3'}
        >
          {text.split(/\n{2,}/).map((paragraph) => (
            <p
              key={paragraph}
              className={`text-[15px] leading-relaxed text-pretty ${light ? 'text-slate-700' : 'text-slate-200'}`}
            >
              {paragraph}
            </p>
          ))}
        </div>
        {!light && (
          <>
            {/* As tall as the lines allowed, to measure the words against at this width. */}
            <div
              ref={allowance}
              aria-hidden="true"
              data-testid="explanation-allowance"
              className={`invisible absolute left-0 top-0 w-0 text-[15px] ${HERO_LINES}`}
            />
            {runsOver && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={wordsId}
                onClick={() => setOpen(!open)}
                className="mt-1.5 min-h-8 px-3 text-[13px] font-bold text-[#a3d65f]"
              >
                {open ? 'Read less' : 'Read more'}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** Three lines of the explanation's type, four from a computer's width. 1.625 is `leading-relaxed`. */
const HERO_LINES = 'h-[calc(1.625em*3)] md:h-[calc(1.625em*4)]';
const HERO_CUT =
  'max-h-[calc(1.625*15px*3)] md:max-h-[calc(1.625*15px*4)] [mask-image:linear-gradient(#000_60%,transparent)] [-webkit-mask-image:linear-gradient(#000_60%,transparent)]';

/**
 * Whether the words need more lines than allowed. It adds up the paragraphs' own heights, which are
 * the same cut or open, so the answer cannot flip when the cut or the space between them changes.
 */
function useRunsOver(text: string) {
  const words = useRef<HTMLDivElement>(null);
  const allowance = useRef<HTMLDivElement>(null);
  const [runsOver, setRunsOver] = useState(false);
  useLayoutEffect(() => {
    const box = words.current;
    const limit = allowance.current;
    if (!box || !limit) return;
    const paragraphs = Array.from(box.querySelectorAll('p'));
    const measure = () => {
      const needed = paragraphs.reduce((sum, paragraph) => sum + paragraph.offsetHeight, 0);
      // Heights are whole pixels and a line is not, so a few pixels over is still the same lines.
      setRunsOver(needed > limit.offsetHeight + 3);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // The paragraphs too: a late font changes their height while the cut box keeps its own.
    const watch = new ResizeObserver(measure);
    for (const element of [limit, ...paragraphs]) watch.observe(element);
    return () => watch.disconnect();
  }, [text]);
  return { runsOver, words, allowance };
}

/** The card everything to do with the price sits in. */
function Panel({ children }: { children: ReactNode }) {
  return <Card className="hs-stack">{children}</Card>;
}

function Quiet({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="px-4 py-16">
      <div className="max-w-md mx-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 p-8 text-center space-y-4">
        <h2 className="text-2xl font-bold text-slate-900">{title}</h2>
        {children && <div className="text-slate-600">{children}</div>}
        {action}
      </div>
    </div>
  );
}

/** The value bullets the approved version carries, on the paid hub. */
function Included({ bullets }: { bullets: string[] }) {
  return (
    <section aria-label="What is included">
      <Card className="hs-stack">
        <h2 className="text-lg font-bold">What is included</h2>
        {bullets.map((bullet) => (
          <CheckItem key={bullet} done title={bullet} />
        ))}
      </Card>
    </section>
  );
}

/** The agreed price on the paid hub, and what booking through the business means. */
function Price({ view, quote }: { view: QuotePageView; quote: Quote }) {
  return (
    <div className="space-y-3">
      <AgreedPrice view={view} quote={quote} />
      {view.handymanName && (
        <p className="text-[12px] text-center text-slate-600">
          <span className="font-bold">{view.handymanName}</span> will do the work,{' '}
          {durationLabel(quote.estimatedMinutes)} on site.
        </p>
      )}
      <ProtectionSummary businessName={view.business.name} />
    </div>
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
          <li key={index}>
            {line.eitherOr && !line.eitherOr.counted ? 'Or: ' : ''}
            {line.description}
          </li>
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
  addressStep,
}: {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  onChanged: () => void;
  addressStep?: ReactNode;
}) {
  const booking = view.booking;
  const dated = Boolean(booking && booking.slot && booking.days.length > 0);
  const record = view.extraWorkRecord ? <ChangeRecord record={view.extraWorkRecord} /> : null;
  if (view.visit === 'done' && booking)
    return (
      <>
        <Panel>
          <JobDone view={view} quote={quote} booking={booking} client={client} onChanged={onChanged} />
        </Panel>
        {record}
      </>
    );
  if (!dated || !booking?.slot)
    return (
      <>
        <Panel>
          <EarlierTime client={client} />
          <section aria-label="Your booking" className="hs-stack">
            <h2>We have your payment</h2>
            <p>
              {view.pickDay
                ? 'Your job has no day yet, sorry. Your price and what you have paid stay the same, and there is no fee.'
                : 'The date you chose was taken while your payment went through. We will be in touch to arrange one that suits you.'}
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
          {addressStep}
          {view.pickDay && <PickDay view={view} client={client} onChanged={onChanged} />}
          <Price view={view} quote={quote} />
        </Panel>
        {record}
      </>
    );
  // The old paid hub: the confirmation first, then what is next and what can still change.
  return (
    <>
      <EarlierTime client={client} />
      {/* Above the confirmation: under it, on a phone, the form starts below the first screen. */}
      {addressStep}
      <PaidHero view={view} booking={booking} />
      <Panel>
        <Tracker view={view} quote={quote} booking={{ ...booking, slot: booking.slot }} client={client} />
        {view.dateChangeFeePence !== undefined && (
          <ChangeDate view={view} client={client} onChanged={onChanged} />
        )}
      </Panel>
      {record}
      <Price view={view} quote={quote} />
    </>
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
  const [held, setHeld] = useState<{
    changeId: string;
    feePence: number;
    eveningPence?: number;
    windowPence?: number;
  } | null>(null);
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
      return client.confirmDateChange({
        changeId: held.changeId,
        acceptedFeePence: held.feePence,
        ...(held.eveningPence ? { acceptedEveningPence: held.eveningPence } : {}),
        ...(held.windowPence ? { acceptedWindowPence: held.windowPence } : {}),
      });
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
  return (
    <section id="change-date" aria-label="Change your date" className="hs-stack">
      <h2>{view.dateChangeAsked ? 'Choose a new day' : 'Change your date'}</h2>
      <p>
        {view.dateChangeAsked
          ? 'We need to move your booking to another day. Your price and your deposit stay the same, and there is no fee.'
          : view.dateChangeFeePence
            ? 'Moving inside 24 hours adds £15 to your invoice.'
            : 'You can move your date free of charge at least 24 hours ahead.'}{' '}
        Your current booking stays until you confirm.
      </p>
      {held ? (
        <>
          <p>
            Confirm {bookingLabel([day], slot)}
            {held.feePence ? ' and add £15 to your invoice' : ' with no fee'}
            {held.eveningPence
              ? held.eveningPence > 0
                ? `, plus ${pounds(held.eveningPence)} for the evening visit`
                : `, and the ${pounds(-held.eveningPence)} evening fee comes off`
              : ''}
            {held.windowPence
              ? `. The two-hour arrival window is for daytime, so it ends and its ${pounds(held.windowPence)} comes off your invoice; your visit is between 6pm and 9pm`
              : ''}
            ?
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
              <DayFields
                labels={{ day: 'New date', slot: 'New time' }}
                dates={view.dates}
                day={day}
                slot={slot}
                onDay={setDay}
                onSlot={setSlot}
              />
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

/** A day from the diary, then the part of it, starting at the first that day still has. */
function DayFields({
  labels,
  dates,
  day,
  slot,
  onDay,
  onSlot,
}: {
  labels: { day: string; slot: string };
  dates: QuotePageView['dates'];
  day: string;
  slot: DiarySlot;
  onDay: (day: string) => void;
  onSlot: (slot: DiarySlot) => void;
}) {
  const chosen = dates.find((d) => d.day === day);
  return (
    <>
      <label>
        {labels.day}
        <select
          aria-label={labels.day}
          value={day}
          onChange={(e) => {
            const next = dates.find((d) => d.day === e.target.value);
            onDay(e.target.value);
            onSlot(next ? firstSlot(next.slots) : 'am');
          }}
        >
          <option value="">Choose a date</option>
          {dates.map((d) => (
            <option key={d.day} value={d.day}>
              {dayLabel(d.day)}
            </option>
          ))}
        </select>
      </label>
      {chosen && (
        <label>
          Time
          <select aria-label={labels.slot} value={slot} onChange={(e) => onSlot(e.target.value as DiarySlot)}>
            {chosen.slots.map((s) => (
              <option key={s} value={s}>
                {s === 'full_day' ? 'Full day' : SLOT_LABELS[s].name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

/** A paid job with no day: the customer books one at the price already paid. */
function PickDay({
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
  const [confirming, setConfirming] = useState(false);
  // An evening she did not pay for adds its fee; a daytime day gives back an evening she did pay for.
  const eveningPence =
    slot === 'evening' ? (view.pickDayEvening?.chargePence ?? 0) : -(view.pickDayEvening?.refundPence ?? 0);
  // A paid two-hour window is daytime-only: an evening day ends it, with her agreement.
  const windowPence = slot === 'evening' ? (view.pickDayEvening?.windowPence ?? 0) : 0;
  const book = useMutation({
    mutationFn: async () => {
      if (!client.pickDay) throw new Error('unavailable');
      return client.pickDay({
        day,
        slot,
        ...(eveningPence ? { acceptedEveningPence: eveningPence } : {}),
        ...(windowPence ? { acceptedWindowPence: windowPence } : {}),
      });
    },
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: () => {
      setConfirming(false);
      setDay('');
      onChanged();
    },
  });
  return (
    <section id="pick-day" aria-label="Pick your day" className="hs-stack">
      <h2>Pick your day</h2>
      {view.dates.length === 0 ? (
        <p>No days are free just now. We will message you when one opens.</p>
      ) : confirming ? (
        <>
          <p>
            Book {bookingLabel([day], slot)}
            {eveningPence > 0
              ? ` for ${pounds(eveningPence)} more, added to your invoice`
              : eveningPence < 0
                ? `, and the ${pounds(-eveningPence)} evening fee comes off`
                : ''}
            {windowPence
              ? `. The two-hour arrival window is for daytime, so it ends and its ${pounds(windowPence)} comes off your invoice; your visit is between 6pm and 9pm`
              : ''}
            ?
          </p>
          <Button variant="hy" busy={book.isPending} onClick={() => book.mutate()}>
            Book this day
          </Button>
          <Button variant="ghost" disabled={book.isPending} onClick={() => setConfirming(false)}>
            Choose another day
          </Button>
        </>
      ) : (
        <>
          <DayFields
            labels={{ day: 'Day', slot: 'Time of day' }}
            dates={view.dates}
            day={day}
            slot={slot}
            onDay={setDay}
            onSlot={setSlot}
          />
          <Button variant="hy" disabled={!day} onClick={() => setConfirming(true)}>
            Choose this day
          </Button>
        </>
      )}
      {book.isError && <p role="alert">That day could not be booked. Please choose again.</p>}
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
  // The jobs approved: a service option added to the visit is not one of them.
  const approved = quote.lines.filter((line) => line.answer !== 'declined' && !line.serviceOption).length;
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
      {booking.extraVisits?.map((extra) => (
        <p key={extra.days[0]}>Extra work: {bookingLabel(extra.days, extra.slot)}.</p>
      ))}
      {name && (
        <div className="hs-row">
          <Avatar initials={name.charAt(0).toUpperCase()} photoUrl={view.skin?.photoUrl ?? null} size={42} />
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
  // Only a landlord's page says where a confirm stands once given; a homeowner's keeps its own flow.
  const answered = Boolean(view.landlord && view.completion?.customerSigned);
  const canPay = photos.length > 0 && booking.balancePence > 0 && Boolean(booking.balancePayUrl);
  return (
    <section aria-label="The finished work" className="hs-stack">
      <h2>
        {view.landlord && view.completion && view.completion.status !== 'passed'
          ? 'Work finished'
          : 'All done'}
        {view.customerFirstName ? `, ${view.customerFirstName}` : ''}
      </h2>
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
          {answered ? (
            <p role="status">
              {view.completion.verdict === 'not_happy'
                ? 'You asked Handy to look at it. Once it is put right, confirm the corrected work here.'
                : 'You confirmed it. Handy is checking it. Your invoice will follow once it is done.'}
            </p>
          ) : (
            <p>
              Your handyman has signed off. Please confirm the completed work before we send your invoice.
            </p>
          )}
          {/* A confirm already given is not asked for again; corrected work after a dispute is. */}
          {!(answered && view.completion.verdict === 'happy') && (
            <Button variant="hy" busy={signOff.isPending} onClick={() => signOff.mutate('happy')}>
              I confirm the work is complete
            </Button>
          )}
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
      {view.completion?.status === 'failed' && !answered && (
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
      {booking.balancePence === 0 && (
        <p>
          {view.landlord && view.completion?.status === 'passed' && booking.invoiceUrl
            ? 'Paid in full.'
            : 'Nothing left to pay.'}
        </p>
      )}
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
        another vetted handyman will.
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

const priceChange = (pence: number) => (pence < 0 ? `${pounds(-pence)} less` : pounds(pence));

type ShownChange = NonNullable<QuotePageView['extraWork']>['changes'][number];

const CHANGE_WORDS = { added: 'Added', changed: 'Changed', removed: 'Taken off' } as const;

const CHANGE_COLOURS = {
  added: 'text-[#a3d65f]',
  changed: 'text-[#FFE500]',
  removed: 'text-slate-400',
} as const;

/** Each line added, changed or taken off, and what it moves the price by. */
function Changes({ changes }: { changes: readonly ShownChange[] }) {
  return (
    <ul aria-label="What changes" className="space-y-1.5 text-left">
      {changes.map((change, index) => (
        <li key={index} className="flex justify-between gap-3 rounded-lg bg-white/5 px-2.5 py-2 text-[13px]">
          <span className="text-slate-100">
            <b className={CHANGE_COLOURS[change.change]}>{CHANGE_WORDS[change.change]}</b> · {change.title}
            {change.was && change.was !== change.title ? `, instead of ${change.was}` : ''}
          </span>
          <span className="shrink-0 font-bold tabular-nums text-white">
            {change.pricePence < 0 ? '−' : '+'}
            {pounds(Math.abs(change.pricePence))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The day in the UK, where the work is. */
const answeredOn = (at: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Europe/London',
  }).format(new Date(at));

function WorkVideo({ url, label }: { url: string; label: string }) {
  return (
    <video
      className="w-full max-h-[60vh] rounded-2xl bg-black"
      src={url}
      aria-label={label}
      controls
      playsInline
      preload="metadata"
    />
  );
}

/**
 * What he showed of the work: his video, or, where he sent none (a voice note stands in for it and is
 * never played here), his photos.
 */
function WorkMedia({
  videoUrl,
  photoUrls,
  videoLabel,
  photoLabel,
}: {
  videoUrl: string | null;
  photoUrls: readonly string[] | undefined;
  videoLabel: string;
  photoLabel: string;
}) {
  if (videoUrl) return <WorkVideo url={videoUrl} label={videoLabel} />;
  if (!photoUrls?.length) return null;
  return (
    <ul className="grid grid-cols-2 gap-2">
      {photoUrls.map((url, index) => (
        <li key={url}>
          <img
            src={url}
            alt={`${photoLabel} ${index + 1}`}
            className="w-full rounded-2xl bg-black object-cover"
            loading="lazy"
          />
        </li>
      ))}
    </ul>
  );
}

/** The quote's own dark price card, which an amendment to it and its record are drawn in. */
const QUOTE_CARD =
  'text-center bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 rounded-3xl shadow-2xl p-6';

/** The changes the customer has already answered, kept for their record with the video of each. */
function ChangeRecord({ record }: { record: NonNullable<QuotePageView['extraWorkRecord']> }) {
  return (
    <section aria-label="Changes to your job" className={`${QUOTE_CARD} space-y-3`}>
      <h2 className="text-lg font-bold text-white">Changes to your job</h2>
      {record.map((entry) => (
        <div key={entry.extraWorkId} className="space-y-2 border-t border-white/10 pt-3">
          <p className="text-left text-sm font-bold text-white">
            {entry.outcome === 'accepted' ? 'You said yes' : 'You said no'} on {answeredOn(entry.at)}
          </p>
          <Changes changes={entry.changes} />
          <WorkMedia
            videoUrl={entry.videoUrl}
            photoUrls={entry.photoUrls}
            videoLabel={`Video of ${entry.title}`}
            photoLabel={`Photo of ${entry.title}`}
          />
        </div>
      ))}
    </section>
  );
}

/**
 * Extra or changed work found on site: the quote as it would stand, drawn as the quote they were
 * sent, and the customer's answer before he starts it.
 */
function ExtraWork({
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
  const extra = view.extraWork!;
  const paid = view.booking?.paidPence ?? 0;
  const balanceIfYes = Math.max(0, extra.totalPence - paid);
  const queries = useQueryClient();
  const answer = useMutation({
    mutationFn: (decision: 'accept' | 'decline') =>
      decision === 'accept'
        ? client.acceptExtraWork({
            extraWorkId: extra.extraWorkId,
            ...(extra.later ? { later: extra.later } : {}),
          })
        : client.declineExtraWork({ extraWorkId: extra.extraWorkId }),
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: onChanged,
  });
  const name = view.handymanName ?? 'Your handyman';
  // A change to agreed work, not only more of it, is worded as one.
  const altered = extra.changes.some((change) => change.change !== 'added');
  const lines = extra.lines.filter((line) => line.answer !== 'declined');
  // By the quote line's key, so two lines of one name are told apart; a change without a key, from before
  // the key was sent, is matched by title.
  const changeOf = (line: QuotePageLine) =>
    extra.changes.find((c) => c.change !== 'removed' && c.lineKey === line.key) ??
    extra.changes.find((c) => c.change !== 'removed' && !c.lineKey && c.title === line.description);
  const tags = new Map(
    lines.flatMap((line) => {
      const change = changeOf(line);
      return change ? [[line.key, change.change === 'added' ? 'New' : 'Changed'] as const] : [];
    }),
  );
  const whenWords = extra.later ? (
    <>
      It does not fit the visit already booked, which stays as it is. Only the extra work would be done on{' '}
      <b>{bookingLabel([extra.later.day], extra.later.slot)}</b>, by {name}.
    </>
  ) : extra.noDay ? (
    `${name} has no free day for it in the next four weeks, so it cannot be added here yet.`
  ) : (
    'It fits the visit already booked.'
  );
  const scope = (
    <Lines
      quote={{ ...quote, lines, answerable: false }}
      label={altered ? 'The job with the change' : 'The job with the extra work'}
      tags={tags}
      declined={[]}
      onCross={() => undefined}
      onKeep={() => undefined}
      gift={null}
      onRemoveGift={undefined}
      giftStillYours={null}
      options={null}
      totalPence={extra.totalPence}
    />
  );
  if (extra.payerPage) {
    return (
      <PayerApprovalPage
        heading={`${view.customerFirstName ? `${view.customerFirstName}, ` : ''}${name} ${altered ? 'suggests a change to the work' : 'has found something extra'}`}
        intro={`He is at yours now. Nothing ${altered ? 'changes' : 'extra is done'} until you say yes.${extra.otherWorkChanged ? ' The time for the other work has been updated too.' : ''}`}
        lines={[
          ...lines.map((line): PayerLine => {
            const change = changeOf(line);
            return {
              id: line.key,
              title: line.description,
              ...(change?.was && change.was !== change.title ? { detail: `Instead of ${change.was}` } : {}),
              price: pounds(line.pricePence),
              kind: !change ? 'agreed' : change.change === 'added' ? 'new' : 'changed',
            };
          }),
          ...extra.changes
            .filter((c) => c.change === 'removed')
            .map((c, index): PayerLine => ({
              id: `removed-${index}`,
              title: c.title,
              price: pounds(Math.abs(c.pricePence)),
              kind: 'removed',
            })),
        ]}
        newTotal={pounds(extra.totalPence)}
        previousTotal={pounds(quote.totalPence)}
        outcome="ask"
        contact={name}
        live={{
          label: 'Extra work',
          busy: answer.isPending,
          approveBlocked: extra.noDay,
          onApprove: () => answer.mutate('accept'),
          onDecline: () => answer.mutate('decline'),
          approveLabel: `${altered ? 'Yes, make the change' : 'Yes, do the extra'} · ${pounds(extra.totalPence)} in all`,
          declineLabel: altered ? 'No, keep the work as agreed' : 'No, just the original work',
          media: extra.videoUrl ? (
            <WorkVideo url={extra.videoUrl} label={`${name}’s video of the work`} />
          ) : null,
          notes: (
            <>
              <div className="r15p-card">
                <p>
                  <b>Fixed price, VAT included.</b> The new total is what you pay for the whole job.
                </p>
                <p>{whenWords}</p>
                <p>
                  Your {pounds(paid)} deposit stands. If you say yes, the balance when the work is done
                  becomes {pounds(balanceIfYes)}.
                </p>
              </div>
              <details className="r15p-scope">
                <summary>What is included</summary>
                <div className={`${QUOTE_CARD} mt-3`}>{scope}</div>
              </details>
            </>
          ),
          after: (
            <>
              {view.business.whatsapp && (
                <a
                  className="r15p-ask"
                  href={whatsappLink(
                    view.business.whatsapp,
                    `I have a question about the ${altered ? 'change to the' : 'extra'} work: ${extra.title}`,
                  )}
                >
                  Ask a question
                </a>
              )}
              {answer.isError && (
                <p role="alert">
                  {(answer.error instanceof QuoteFailure && ANSWER_REFUSALS[answer.error.code]) ||
                    COULD_NOT_ANSWER}
                </p>
              )}
            </>
          ),
        }}
      />
    );
  }
  return (
    <section aria-label="Extra work" className={`${QUOTE_CARD} space-y-4`}>
      <div>
        <p className="text-slate-400 text-sm mb-1">
          {view.customerFirstName ? `${view.customerFirstName}, your amended quote` : 'Your amended quote'}
        </p>
        <h2 className="text-lg font-bold leading-snug text-white">
          {name} {altered ? 'suggests a change to the work' : 'has found something extra'}
        </h2>
      </div>
      <div>
        <p className="text-xs font-bold text-white">
          New job total{' '}
          <span className="block text-5xl font-black tabular-nums">{pounds(extra.totalPence)}</span>
        </p>
        <p className="mt-1 text-xs text-slate-400">
          <span className="font-bold text-white">All-in fixed price.</span> Was {pounds(quote.totalPence)},{' '}
          {extra.pricePence < 0 ? 'less' : 'extra'} {pounds(Math.abs(extra.pricePence))}
        </p>
      </div>
      <p className="text-sm leading-relaxed text-slate-200">
        {/* A change is named line by line below, so only added work is summed up here. */}
        {altered ? '' : `Extra work: ${extra.title}, ${priceChange(extra.pricePence)}. `}He is at yours now.
        Nothing {altered ? 'changes' : 'extra is done'} until you say yes.
        {extra.otherWorkChanged ? ' The time for the other work has been updated too.' : ''}
      </p>
      <WorkMedia
        videoUrl={extra.videoUrl}
        photoUrls={extra.photoUrls}
        videoLabel={`${name}’s video of the work`}
        photoLabel={`${name}’s photo of the work`}
      />
      {altered && <Changes changes={extra.changes} />}
      {scope}
      <p className="text-sm text-slate-200">
        {extra.later ? (
          <>
            It does not fit the visit already booked, which stays as it is. Only the extra work would be done
            on <b className="text-white">{bookingLabel([extra.later.day], extra.later.slot)}</b>, by {name}.
          </>
        ) : extra.noDay ? (
          `${name} has no free day for it in the next four weeks, so it cannot be added here yet.`
        ) : (
          'It fits the visit already booked.'
        )}
      </p>
      <p className="rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3 text-sm text-slate-200">
        Your {pounds(paid)} deposit stands. If you say yes, the balance when the work is done becomes{' '}
        {pounds(balanceIfYes)}.
      </p>
      <div className="space-y-3">
        <button
          type="button"
          className="w-full min-h-14 rounded-2xl px-4 py-3 font-bold text-lg bg-[#FFE500] hover:brightness-[0.95] text-handy-navy disabled:opacity-60"
          disabled={answer.isPending || extra.noDay}
          onClick={() => answer.mutate('accept')}
        >
          {altered ? 'Yes, make the change' : 'Yes, do the extra'} · {pounds(extra.totalPence)} in all
        </button>
        <button
          type="button"
          className="w-full min-h-12 rounded-2xl px-4 py-2 font-bold border border-white/25 text-white hover:bg-white/10 disabled:opacity-60"
          disabled={answer.isPending}
          onClick={() => answer.mutate('decline')}
        >
          {altered ? 'No, keep the work as agreed' : 'No, just the original work'}
        </button>
        {view.business.whatsapp && (
          <a
            href={whatsappLink(
              view.business.whatsapp,
              `I have a question about the ${altered ? 'change to the' : 'extra'} work: ${extra.title}`,
            )}
            className="flex min-h-11 items-center justify-center text-sm text-slate-300 underline"
          >
            Ask a question
          </a>
        )}
        {answer.isError && (
          <p role="alert" className="text-sm font-semibold text-[#FFE500]">
            {(answer.error instanceof QuoteFailure && ANSWER_REFUSALS[answer.error.code]) || COULD_NOT_ANSWER}
          </p>
        )}
      </div>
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

/** The policy the business has entered current proof of: its insurer, period and limits. */
export function InsuranceProof({
  insurance,
}: {
  insurance: NonNullable<QuotePageView['trust']>['insurance'];
}) {
  if (!insurance) return null;
  return (
    <section aria-label="Insurance details" className="bg-white px-6 pb-10">
      <div className="max-w-2xl md:max-w-3xl mx-auto rounded-2xl bg-slate-50 ring-1 ring-slate-200 p-5 text-left">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Insurance details</p>
        <p className="mt-1 font-bold text-slate-900">{insurance.insurer}</p>
        <p className="text-[13px] text-slate-600">
          Policy period: {insuranceDate(insurance.validFrom)} to {insuranceDate(insurance.validUntil)}
        </p>
        <ul className="mt-2 space-y-0.5">
          {insurance.limits.map((limit) => (
            <li key={limit} className="text-[13px] text-slate-600">
              {limit}
            </li>
          ))}
        </ul>
      </div>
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
