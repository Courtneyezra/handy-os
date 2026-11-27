/**
 * Which page a quote link shows, and the two things every page shares: the skeleton while the
 * quote loads, and payment confirmation once the customer pays.
 *
 * The Express page is the baseline (docs/handover/quote-express). The page that was live before it
 * stays reachable as the other arm of the first A/B test, and is still what shows a quote that is
 * accepted, expired or being revised, with a new booked overlay only for a dated booking. Which arm a link is in is the
 * API's answer (`express.variation`), so it is known only once the quote has loaded; until then
 * both arms show the same skeleton.
 */
import { QUOTE_PAGE_BASELINE, type QuotePageView } from '@handy-os/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QuoteClient } from '../api';
import { QuotePage, type QuotePageProps } from '../QuotePage';
import { BookedSheet, type PaidFor } from './BookedSheet';
import { ExpressPage, type EXPRESS_PACE } from './ExpressPage';
import {
  ExpressSkeleton,
  prefersReducedMotion,
  SKELETON_REVEAL,
  SKELETON_REVEAL_STILL,
  type SkeletonReveal,
  type SkeletonTeam,
} from './Skeleton';
import { PicksBooked } from '../picks/PicksBooked';
import { payingThrough, usePicksPage } from '../picks/usePicksPage';
import { usePicks } from '../picks/usePicks';
import { useTrack } from './track';
import { PAYMENT_POLL_FOR_MS, useQuoteView } from './useQuoteView';
import type { WalletLoader } from './wallet';

export interface QuoteRouterProps {
  client: QuoteClient;
  returnedFromPaying: boolean;
  onPay: (payUrl: string) => void;
  /** A first visit to this link on this browser. */
  firstVisit: boolean;
  onSeen: () => void;
  /** The handymen's prices seen on this link when she last left, or null when none are kept. */
  seenOffers?: readonly string[] | null;
  /** Keep the handymen's prices she has now seen. */
  onOffersSeen?: (ids: string[]) => void;
  /** The welcome gift kept with the link: an id, `none` once declined, or null when never chosen. */
  storedGift: string | null;
  onGiftChange: (gift: string | null) => void;
  loadWallet?: WalletLoader | undefined;
  /** The live page's own props, for the arm that shows it. */
  live: Pick<QuotePageProps, 'intro' | 'onIntroDone' | 'gift' | 'returning'>;
  pace?: typeof EXPRESS_PACE;
  /**
   * The staged reveal the skeleton plays on the first open of a link, or null for none. The default
   * is the full reveal, or the shorter still one under reduced motion.
   */
  reveal?: SkeletonReveal | null;
}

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
  onPay,
  firstVisit,
  onSeen,
  seenOffers = null,
  onOffersSeen,
  storedGift,
  onGiftChange,
  loadWallet,
  live,
  pace,
  reveal,
}: QuoteRouterProps) {
  const [walletActive, setWalletActive] = useState(false);
  const [walletFailure, setWalletFailure] = useState<number | null>(null);
  const lastOpen = useRef<QuotePageView | null>(null);
  const mountedAt = useRef(Date.now());
  // Only the first open of the link plays the reveal: never a return from paying, never a link
  // opened before, and once per visit (it is decided once, when the page mounts).
  const [staged] = useState<SkeletonReveal | null>(() =>
    firstVisit && !returnedFromPaying
      ? reveal !== undefined
        ? reveal
        : prefersReducedMotion()
          ? SKELETON_REVEAL_STILL
          : SKELETON_REVEAL
      : null,
  );
  const [revealed, setRevealed] = useState(staged === null);
  useEffect(() => {
    if (staged === null) return;
    const timer = setTimeout(() => setRevealed(true), staged.minMs);
    return () => clearTimeout(timer);
  }, [staged]);
  /** A payment made here or on the card page whose booking the API has still to confirm: since when. */
  const [paidAt, setPaidAt] = useState<number | null>(() => (returnedFromPaying ? Date.now() : null));
  const [paidFor, setPaidFor] = useState<PaidFor | null>(null);
  const [bookedShown, setBookedShown] = useState(returnedFromPaying);
  const [waitedTooLong, setWaitedTooLong] = useState(false);
  const page = useQuoteView(client, paidAt);
  const view = page.data;
  const picks = usePicksPage(client, onPay);
  // Who has priced the job, for the opening: unknown while the offers are read, none without picks.
  const picksRead = usePicks(client);
  const team: SkeletonTeam = picksRead.isPending
    ? undefined
    : picksRead.data
      ? {
          instant: Boolean(picksRead.data.instant),
          offers: picksRead.data.offers.map((o) => ({
            id: o.id,
            firstName: o.firstName,
            photoUrl: o.photoUrl,
          })),
        }
      : null;
  // At Handy's price the days on offer are the ones an eligible handyman could start it, not one handyman's diary.
  const instantDays = picks?.view.instant?.days ?? null;
  const instantOffered = Boolean(picks?.view.instant);
  const payClient = useMemo(() => payingThrough(client, instantOffered), [client, instantOffered]);
  const track = useTrack(client, view?.quote?.versionId);
  const variation = view?.express?.variation ?? QUOTE_PAGE_BASELINE;
  const express = walletActive || variation.page === 'express';

  // Report opening once per displayed version in either arm, with how long the skeleton showed.
  const loaded = view !== undefined && revealed;
  useEffect(() => {
    if (!loaded) return;
    track({ name: 'quote_opened' });
    track({ name: 'skeleton_ms', ms: Math.max(0, Date.now() - mountedAt.current) });
    onSeen();
  }, [loaded, track, onSeen]);

  // A payment that has not been confirmed in the time the page keeps asking is said plainly.
  const confirming = paidAt !== null && view?.state === 'open';
  useEffect(() => {
    if (!confirming || paidAt === null) return setWaitedTooLong(false);
    const left = paidAt + PAYMENT_POLL_FOR_MS - Date.now();
    const timer = setTimeout(() => setWaitedTooLong(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [confirming, paidAt]);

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
      .catch(() => undefined)
      .then(() => refetch());
  }, [client, refetch, page.dataUpdatedAt]);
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

  if (page.isPending || !revealed) return <ExpressSkeleton reveal={staged} team={team} />;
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
  const booked =
    express && bookedShown && view && (justBooked || confirming) ? (
      <BookedSheet
        view={view}
        paidFor={paidFor}
        waitedTooLong={waitedTooLong}
        onClose={() => setBookedShown(false)}
      />
    ) : null;
  // Handy's price paid for and no handyman holds the day yet: booked, with the first available handyman.
  if (
    view?.state === 'accepted' &&
    picks?.view.booked &&
    !(view.booking?.slot && view.booking.days.length > 0)
  )
    return (
      <>
        {failureNotice}
        <PicksBooked
          view={view}
          booked={picks.view.booked}
          checkFirst={Boolean(picks.view.instant?.checkFirst) || (view.quote?.fixedPriceCoverPence ?? 0) > 0}
        />
      </>
    );
  if (!express || !open)
    return (
      <>
        {failureNotice}
        <QuotePage
          client={client}
          returnedFromPaying={returnedFromPaying}
          onPay={onPay}
          {...(express ? {} : live)}
        />
        {booked}
      </>
    );
  return (
    <>
      {failureNotice}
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
        onWalletPaid={walletPaid}
        onWalletActive={walletActivity}
        onWalletFailed={walletFailed}
        picks={picks}
        seenOffers={seenOffers}
        {...(onOffersSeen ? { onOffersSeen } : {})}
        {...(pace ? { pace } : {})}
      />
      {booked}
    </>
  );
}
