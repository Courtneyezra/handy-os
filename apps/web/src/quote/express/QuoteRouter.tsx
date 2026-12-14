/**
 * Which page a quote link shows, and the two things every page shares: the skeleton while the
 * quote and its handymen's prices load, and payment confirmation once the customer pays.
 *
 * The page test has three arms. The price-first page and the Express page it replaced
 * (docs/handover/quote-express) are one booking page in two layouts (`ExpressPage`); the page that
 * was live before both is the third arm, and is still what shows a quote that is accepted, expired or
 * being revised, with a new booked overlay only for a dated booking. Which of them every link opens
 * while the test is off is the business's standard page, so the Express page is one setting away. A
 * landlord's page for a tenant's repair is always the live page's landlord layout, outside the
 * experiment. Which arm a link is in is the API's answer (`express.variation`), so it is known only
 * once the quote has loaded; until then every arm shows the same skeleton.
 */
import { QUOTE_PAGE_BASELINE, type QuotePageView } from '@handy-os/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QuoteClient } from '../api';
import { QuotePage, type QuotePageProps } from '../QuotePage';
import { AccessStep } from './AccessStep';
import { AddressStep } from './AddressStep';
import { AfterPayment } from './AfterPayment';
import { BookedSheet, type PaidFor } from './BookedSheet';
import { ExpressPage, type EXPRESS_PACE } from './ExpressPage';
import { recapOf } from './recap';
import { ExpressSkeleton } from './Skeleton';
import { PicksBooked } from '../picks/PicksBooked';
import { payingThrough, usePicks } from '../picks/usePicks';
import { trackFailure, useTrack } from './track';
import { PAYMENT_POLL_FOR_MS, useQuoteView } from './useQuoteView';
import type { CardLoader, WalletLoader } from './wallet';

export interface QuoteRouterProps {
  client: QuoteClient;
  returnedFromPaying: boolean;
  /** Back from the card page by its back link: nothing was paid there. */
  leftPaying?: boolean;
  onPay: (payUrl: string) => void;
  /** A first visit to this link on this browser. */
  firstVisit: boolean;
  onSeen: () => void;
  /** The welcome gift kept with the link: an id, `none` once declined, or null when never chosen. */
  storedGift: string | null;
  onGiftChange: (gift: string | null) => void;
  loadWallet?: WalletLoader | undefined;
  loadCard?: CardLoader | undefined;
  /** The live page's own props, for the arm that shows it. */
  live: Pick<QuotePageProps, 'intro' | 'onIntroDone' | 'gift' | 'returning'>;
  pace?: typeof EXPRESS_PACE;
}

/** The recap on a first open stays about this long from the page starting, and at least `RECAP_MIN_AFTER_LOAD_MS` once the quote is in. */
export const RECAP_HOLD_MS = 2000;
const RECAP_MIN_AFTER_LOAD_MS = 800;

/** Declined is kept as a word, so "no thanks" survives a reload and the default is not made again. */
export const GIFT_DECLINED = 'none';

/** The gift on the visit: the one kept with the link, else the first on offer (it costs nothing). */
export function giftOnVisit(view: QuotePageView, stored: string | null): string | null {
  const options = view.welcomeGift?.options ?? [];
  if (!options.length || stored === GIFT_DECLINED) return null;
  return options.some((option) => option.id === stored) ? stored : options[0]!.id;
}

export function QuoteRouter({
  client,
  returnedFromPaying,
  leftPaying = false,
  onPay,
  firstVisit,
  onSeen,
  storedGift,
  onGiftChange,
  loadWallet,
  loadCard,
  live,
  pace,
}: QuoteRouterProps) {
  const [walletActive, setWalletActive] = useState(false);
  const [walletFailure, setWalletFailure] = useState<number | null>(null);
  const lastOpen = useRef<QuotePageView | null>(null);
  const mountedAt = useRef(Date.now());
  /** A payment made here or on the card page whose booking the API has still to confirm: since when. */
  const [paidAt, setPaidAt] = useState<number | null>(() => (returnedFromPaying ? Date.now() : null));
  const [paidFor, setPaidFor] = useState<PaidFor | null>(null);
  const [bookedShown, setBookedShown] = useState(returnedFromPaying);
  const [waitedTooLong, setWaitedTooLong] = useState(false);
  const page = useQuoteView(client, paidAt);
  const view = page.data;
  const picksRead = usePicks(client);
  const picks = picksRead ?? null;
  // At Handy's price the days on offer are the ones an eligible handyman could start it, not one handyman's diary.
  const instantDays = picks?.instant?.days ?? null;
  const instantOffered = Boolean(picks?.instant);
  const payClient = useMemo(() => payingThrough(client, instantOffered), [client, instantOffered]);
  const track = useTrack(client, view?.quote?.versionId);
  const variation = view?.express?.variation ?? QUOTE_PAGE_BASELINE;
  // A landlord's page for a tenant's repair has one layout whichever variation is running: it
  // reassures and approves rather than sells, so the express experiments do not apply to it.
  const express = !view?.landlord && (walletActive || variation.page !== 'live');

  // The skeleton stays until the picks read has answered too. The quote usually comes first (the boot
  // script asks for it early), and the page drawn without picks shows what picks hides, such as the
  // job's explanation in the hero, for the moment until they come.
  const ready = picksRead !== undefined;
  // Report opening once per displayed version in any arm, with how long the skeleton showed. On a
  // first open this fires when the quote has loaded, while the recap is still up.
  const loaded = view !== undefined && ready;
  useEffect(() => {
    if (!loaded) return;
    // A landlord's page is in no experiment, so it reports none of the page's readings.
    if (view?.landlord) return onSeen();
    track({ name: 'quote_opened' });
    // Back from paying: it says nothing about whether the money has landed yet.
    if (returnedFromPaying) track({ name: 'payment_returned' });
    if (leftPaying) track({ name: 'payment_left' });
    track({ name: 'skeleton_ms', ms: Math.max(0, Date.now() - mountedAt.current) });
    onSeen();
  }, [loaded, view?.landlord, track, onSeen, returnedFromPaying, leftPaying]);

  // The recap shows only on a link's first open, on the price-first or the Express page (never a
  // landlord's, which is outside the page test), for a quote still open with no payment under way;
  // the earlier page opens with its own intro, and anyone else sees the outline and then the quote
  // with no hold.
  const recapView =
    firstVisit &&
    !returnedFromPaying &&
    !leftPaying &&
    loaded &&
    express &&
    view?.state === 'open' &&
    view.quote &&
    !view.checkout
      ? view
      : null;
  const recapShown = recapView !== null;
  const [recapOver, setRecapOver] = useState(false);
  useEffect(() => {
    if (!recapShown) return;
    const wait = Math.max(mountedAt.current + RECAP_HOLD_MS - Date.now(), RECAP_MIN_AFTER_LOAD_MS);
    const timer = setTimeout(() => setRecapOver(true), wait);
    return () => clearTimeout(timer);
  }, [recapShown]);

  // A payment that has not been confirmed in the time the page keeps asking is said plainly.
  const confirming = paidAt !== null && view?.state === 'open';
  useEffect(() => {
    if (!confirming || paidAt === null) return setWaitedTooLong(false);
    const left = paidAt + PAYMENT_POLL_FOR_MS - Date.now();
    const timer = setTimeout(() => setWaitedTooLong(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [confirming, paidAt]);
  useEffect(() => {
    if (waitedTooLong) track({ name: 'payment_unconfirmed' });
  }, [waitedTooLong, track]);

  const refetch = page.refetch;
  const changed = useCallback(() => void refetch(), [refetch]);
  const walletPaid = useCallback(
    (what: PaidFor) => {
      setPaidFor(what);
      setPaidAt(Date.now());
      setBookedShown(true);
      void refetch();
    },
    [refetch],
  );

  const walletActivity = useCallback((active: boolean) => {
    setWalletActive(active);
    if (active) setWalletFailure(null);
  }, []);
  const walletFailed = useCallback(() => {
    setWalletFailure(page.dataUpdatedAt);
    setPaidAt(Date.now());
    void client
      .cancel()
      .catch((error: unknown) => trackFailure(track, 'cancel', error))
      .then(() => refetch());
  }, [client, refetch, page.dataUpdatedAt, track]);
  const failureRead = walletFailure !== null && page.dataUpdatedAt !== walletFailure;
  useEffect(() => {
    if (!failureRead) return;
    if (view?.state === 'accepted') {
      if (view.booking?.slot && view.booking.days.length > 0) setBookedShown(true);
      setPaidAt(null);
    } else if (view?.state === 'open' && !view.checkout) setPaidAt(null);
  }, [failureRead, view]);
  const failureMessage =
    walletFailure === null
      ? null
      : !failureRead
        ? 'We could not confirm your payment. We are checking its status.'
        : view?.state === 'open'
          ? view.checkout
            ? 'Your payment is still in progress. Please wait while its status is confirmed.'
            : 'Nothing was taken. You can book again, or pay by card.'
          : null;
  const failureNotice = failureMessage ? <p role="alert">{failureMessage}</p> : null;

  if (recapView && !recapOver)
    return <ExpressSkeleton recap={recapOf(recapView, instantDays ?? recapView.dates)} />;
  if (page.isPending || !ready) return <ExpressSkeleton />;
  // An error, and every state but an open quote, is the live page's: those were not redesigned.
  const currentOpen = view?.state === 'open' && view.quote ? view : null;
  if (currentOpen) lastOpen.current = currentOpen;
  const open = currentOpen ?? (walletActive ? lastOpen.current : null);
  // The booked screen is for a visit just booked. A customer back from paying the balance of a
  // finished job comes back to the job, not to "you're booked".
  const justBooked =
    view?.state === 'accepted' &&
    Boolean(view.booking?.slot && view.booking.days.length > 0) &&
    (view.visit ?? 'booked') === 'booked';
  // Shown first on whichever booked page this is, and only once: the overlay's while it is up. The
  // address comes first; the offers after payment sit under it.
  const addressStep =
    view?.state === 'accepted' ? (
      <>
        <AddressStep
          view={view}
          client={client}
          track={track}
          suggestion={paidFor?.billing}
          onSaved={changed}
        />
        <AfterPayment view={view} client={client} onSaved={changed} />
      </>
    ) : null;
  // The price-first page's getting-in ask is optional, so it sits under the day and who is coming,
  // not above them with the address. Once too: the overlay's while it is up.
  const accessStep =
    view?.state === 'accepted' ? <AccessStep view={view} client={client} onSaved={changed} /> : null;
  const booked =
    express && bookedShown && view && (justBooked || confirming) ? (
      <BookedSheet
        view={view}
        paidFor={paidFor}
        waitedTooLong={waitedTooLong}
        onClose={() => setBookedShown(false)}
        addressStep={addressStep}
        accessStep={accessStep}
      />
    ) : null;
  // Handy's price paid for and no handyman has taken the job yet: booked, with the first available handyman.
  if (view?.state === 'accepted' && picks?.booked && !(view.booking?.slot && view.booking.days.length > 0))
    return (
      <>
        {failureNotice}
        <PicksBooked
          client={client}
          view={view}
          booked={picks.booked}
          addressStep={addressStep}
          accessStep={accessStep}
        />
      </>
    );
  if (!express || !open)
    return (
      <>
        {failureNotice}
        <QuotePage
          client={view?.landlord ? payClient : client}
          returnedFromPaying={returnedFromPaying}
          leftPaying={leftPaying}
          onPay={onPay}
          instantDays={instantDays}
          {...(express || view?.landlord ? {} : live)}
          {...(view?.landlord ? {} : { track })}
          addressStep={booked ? null : addressStep}
          accessStep={booked ? null : accessStep}
        />
        {booked}
      </>
    );
  return (
    <>
      <ExpressPage
        view={instantDays ? { ...open, dates: instantDays } : open}
        quote={open.quote!}
        client={payClient}
        variation={variation}
        onPay={onPay}
        onChanged={changed}
        gift={variation.giftCard === 'shown' ? giftOnVisit(open, storedGift) : null}
        onGiftChange={(next) => onGiftChange(next ?? GIFT_DECLINED)}
        firstVisit={firstVisit}
        track={track}
        loadWallet={loadWallet}
        loadCard={loadCard}
        paymentNotice={failureMessage}
        onWalletPaid={walletPaid}
        onWalletActive={walletActivity}
        onWalletFailed={walletFailed}
        leftPaying={leftPaying}
        picks={picks}
        {...(pace ? { pace } : {})}
      />
      {booked}
    </>
  );
}
