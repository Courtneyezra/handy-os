/**
 * The offer, as the first state of the one job page: a fixed one-screen layout in five zones that
 * fills the phone (100dvh) and never scrolls the page. Top to bottom: the customer's photos and video
 * (or a quiet "No photos sent" panel, so the zone is always there) with the back button and the
 * countdown laid over it; his pay as the largest text, with the job title on one line; three equal
 * tiles for the day, the on-site time and the area; the job lines, at most three rows, where only
 * this zone gives way on a short screen; and Accept docked at the bottom, always in the same place.
 *
 * Everything else lives in one bottom sheet, "Job details": every job line with its time and
 * materials, what Ben heard on the call (PRD requirement 16), the days that suit his route with the
 * reason for each, and the material costs. No hourly rate is shown anywhere: the day, not the rate,
 * is the unit. One time figure: the priced quote's on-site minutes, which is what the pay is for.
 * Declining asks why, optionally, in a sheet over the footer: the reason is kept for Ben and never
 * counts against him. No street, customer name or customer price is ever on this screen.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type {
  JobSheet,
  OfferCard,
  OfferDeclineReason,
  OfferPackView,
  OfferPickDays,
  OfferRefusalReason,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, HandymanChip, OfferClock, OutlineIcon } from '@handy-os/ui';
import { Link } from 'wouter';
import { ApiFailure } from '../api/client';
import { offerClosed, offerDaysRefusal, useOfferAnswer, useRoute, type OfferDaysRefusal } from '../api/hooks';
import { minutesLabel, onSiteWords, plural } from '../lib/format';
import { MediaStrip, type MediaItem } from '../ui/MediaStrip';
import { Failed, Loading } from '../ui/states';

export function secondsLeft(offer: OfferCard, now: Date): number {
  const elapsed = offer.paused ? 0 : (now.getTime() - new Date(offer.clockAt).getTime()) / 1000;
  return Math.max(0, offer.workingSecondsLeft - elapsed);
}

/** The scope as short points: one per line, or one per sentence, else the titles of the tasks. */
export function scopePoints(sheet: JobSheet): string[] {
  const text = sheet.scope.summary?.trim() ?? '';
  const parts = text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((part) => part.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
  const points = parts.length ? parts : sheet.tasks.map((task) => task.title);
  return points.slice(0, 8);
}

function mediaOf(sheet: JobSheet): MediaItem[] {
  const sent = sheet.photos.filter(
    (photo) => (photo.kind === 'customer_photo' || photo.kind === 'customer_video') && photo.url,
  );
  return sent.map((photo, index) => ({
    url: photo.url!,
    kind: photo.kind === 'customer_video' ? 'video' : 'photo',
    label: `${photo.kind === 'customer_video' ? 'Video' : 'Photo'} ${index + 1} of ${sent.length}`,
    ...(photo.posterUrl ? { poster: photo.posterUrl } : {}),
  }));
}

/**
 * The accept transition's durations, in milliseconds, in one place. Total from a fast reply to the
 * next step is grow + confirm + settle (about 1.4 s). Plain and mutable on purpose: a test may
 * assign shorter values.
 */
export const ACCEPT_TIMING = {
  /** The amber grows from the button to the whole screen, and shrinks back on a refusal. */
  grow: 420,
  /** The tick and "Yours" are shown, once the server has confirmed and the amber covers the screen. */
  confirm: 720,
  /** The amber settles upward into the pinned header. */
  settle: 300,
  /** Reduced motion: the cross-fade in or out, with nothing growing or sliding. */
  calm: 200,
};

/** What the next step's pinned header carries over from the offer. */
export interface AcceptedJob {
  title: string;
  payPence: number;
  /** The first customer photo, else null and the header shows the "No photos sent" icon. */
  photoUrl: string | null;
}

type AcceptPhase = 'idle' | 'start' | 'cover' | 'covered' | 'confirmed' | 'settle' | 'back';
interface ButtonBox {
  top: number;
  right: number;
  bottom: number;
  left: number;
  radius: number;
  x: number;
  y: number;
}

const prefersCalm = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The outline icon for a job with no photo: the same one the offer's "No photos sent" panel uses. */
export function NoPhotoIcon() {
  return (
    <OutlineIcon>
      <rect x="3.5" y="5" width="17" height="14" rx="2" />
      <circle cx="9" cy="10.5" r="1.6" />
      <path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5" />
    </OutlineIcon>
  );
}

/** A refusal is an answer: an offer that has closed has no pack, and nothing is wrong. */
const refusedOutright = (error: unknown) =>
  error instanceof ApiFailure && error.status >= 400 && error.status < 500;

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
// Some browsers write "Thu, 8 Oct" for en-GB and some "Thu 8 Oct": the label is the same on all of them.
const dayLabel = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');
/** The tile's day: "Mon 2 Nov", or "Mon 2 +1" for several days, which have no room for the month. */
const dayTile = (days: string[]) =>
  days.length > 1
    ? `${dayLabel(days[0]!).split(' ').slice(0, 2).join(' ')} +${days.length - 1}`
    : dayLabel(days[0]!);
/** The customer's window in words, as the handyman reads it: "wants this done this week". */
export function windowWords(pick: OfferPickDays): string {
  switch (pick.urgency) {
    case 'urgent':
      return 'The customer wants this done urgently: today or in the next two days.';
    case 'this_week':
      return 'The customer wants this done this week.';
    case 'next_two_weeks':
      return 'The customer wants this done within two weeks.';
    case 'by_date':
      return `The customer wants this done by ${dayLabel(pick.through)}.`;
    default:
      return 'The customer is flexible on the date.';
  }
}

/** Why his days were refused, in a plain sentence. Nothing was saved. */
export const DAYS_REFUSAL_WORDS: Record<OfferDaysRefusal, string> = {
  days_needed: 'Pick at least one day you can do this job.',
  days_outside_window: 'One of those days is outside the customer’s dates. Pick again from the days shown.',
  days_dont_fit: 'The job does not fit those days. It may need more days than you picked. Pick again.',
  days_not_asked: 'This offer does not need days picked. Try accepting again.',
};

const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day' } as const;

/**
 * The area as it fits a tile: the postcode district alone ("NG2") when the area ends in one, since
 * "Nottingham NG2" is cut short at phone width and the district is the part he reads. Else the area.
 */
export function areaShort(area: string | null | undefined): string {
  const text = area?.trim() ?? '';
  return /\b([A-Z]{1,2}\d[A-Z\d]?)$/i.exec(text)?.[1]?.toUpperCase() ?? text;
}

/**
 * The offer's five zones as placeholders, shown while the job is still being found: the layout is
 * already in place when the offer arrives, so nothing jumps and the button lands where his thumb is.
 */
export function OfferSkeleton() {
  return (
    <section aria-label="Loading the job" aria-busy="true" role="status" className="hs-offer">
      <div className="hs-offer-media">
        <div className="hs-offer-skel" />
      </div>
      <div className="hs-offer-pay">
        <span className="hs-offer-bar" style={{ width: '45%', height: 52 }} />
        <span className="hs-offer-bar" style={{ width: '70%', height: 18, marginTop: 10 }} />
      </div>
      <div className="hs-offer-tiles">
        <span className="hs-offer-bar" style={{ height: 76 }} />
        <span className="hs-offer-bar" style={{ height: 76 }} />
        <span className="hs-offer-bar" style={{ height: 76 }} />
      </div>
      <div className="hs-offer-jobzone">
        <span className="hs-offer-bar" style={{ height: 18, marginTop: 12 }} />
        <span className="hs-offer-bar" style={{ width: '80%', height: 18, marginTop: 14 }} />
      </div>
      <footer className="hs-offer-foot">
        <span className="hs-offer-bar" style={{ height: 64, borderRadius: 999 }} />
      </footer>
    </section>
  );
}

/** The reasons he may give for declining, in his words. */
export const DECLINE_REASONS: ReadonlyArray<{ reason: OfferDeclineReason; label: string }> = [
  { reason: 'too_far', label: 'Too far' },
  { reason: 'busy', label: 'Busy that day' },
  { reason: 'not_my_trade', label: 'Not my trade' },
  { reason: 'pay_too_low', label: 'Pay too low' },
];

/** Miles to one decimal place, dropping a trailing ".0": "2", "2.5". */
const milesWords = (miles: number) => plural(Math.round(miles * 10) / 10, 'mile');

/** The job lines show at most this many rows; past it the third becomes "+N more". */
const MAX_ROWS = 3;

interface JobLine {
  text: string;
  minutes: number | null;
  materials: string[];
}

function Tile({
  icon,
  value,
  sub,
  over = false,
}: {
  icon: ReactNode;
  value: string;
  sub?: string | null;
  over?: boolean;
}) {
  return (
    <li className={over ? 'hs-offer-tile hs-offer-tile-over' : 'hs-offer-tile'}>
      <OutlineIcon>{icon}</OutlineIcon>
      <b title={value}>{value}</b>
      {sub && <small>{sub}</small>}
    </li>
  );
}

/** The one bottom sheet: everything the main screen leaves out. A modal with focus kept inside it. */
function DetailsSheet({
  lines,
  pack,
  materials,
  onClose,
}: {
  lines: JobLine[];
  pack: OfferPackView | undefined;
  materials: JobSheet['materials'];
  onClose: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !sheetRef.current) return;
      const focusable = sheetRef.current.querySelectorAll<HTMLElement>('button, [href], [tabindex]');
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [onClose]);
  const costed = materials.filter((material) => material.unitCostPence !== undefined);
  return (
    <div className="hs-offer-sheet-back" onClick={onClose}>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="hs-offer-sheet-title"
        className="hs-offer-sheet"
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="hs-offer-sheet-title">Job details</h2>
          <button ref={close} type="button" className="hs-linkbtn hs-tap" onClick={onClose}>
            Close
          </button>
        </header>
        {lines.length > 0 && (
          <section aria-label="All the job lines">
            <ul className="hs-offer-lines" aria-label="Draft quote lines">
              {lines.map((line, index) => (
                <li key={index}>
                  <span>{line.text}</span>
                  {line.minutes !== null && <em>{minutesLabel(line.minutes)}</em>}
                  {line.materials.length > 0 && <small>{line.materials.join(', ')}</small>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {pack?.callSummary && (
          <section>
            <h3>From Ben’s call</h3>
            <p>{pack.callSummary}</p>
          </section>
        )}
        {pack && pack.suggestedDays.length > 0 && (
          <section>
            <h3>Days that suit your route</h3>
            <ul aria-label="Suggested days" className="hs-offer-days">
              {pack.suggestedDays.map((day) => (
                <li key={day.day}>
                  <b>{dayLabel(day.day)}</b> <span>{day.reason}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {costed.length > 0 && (
          <section>
            <h3>Material costs</h3>
            <ul className="hs-offer-costs">
              {materials.map((material, index) => (
                <li key={index}>
                  <span>{material.name}</span>
                  {material.unitCostPence !== undefined && material.quantity !== null ? (
                    <span>
                      {formatPence(material.unitCostPence)} each ·{' '}
                      {formatPence(material.unitCostPence * material.quantity)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

export function JobOffer({
  offer,
  now,
  onAccepted,
  onDeclined,
  onClosed,
  onHolding,
  onConfirmed,
}: {
  offer: OfferCard;
  now: Date;
  /** The transition is over: the next step opens, with this job's details for its pinned header. */
  onAccepted: (accepted: AcceptedJob) => void;
  onDeclined: () => void;
  onClosed: (reason: OfferRefusalReason) => void;
  /** True from the tap until a refusal has shrunk back: the page keeps this offer mounted meanwhile. */
  onHolding?: (holding: boolean) => void;
  /** The server has confirmed: the page announces it once. */
  onConfirmed?: (title: string) => void;
}) {
  const { job, distanceMiles, distanceFromDistrict } = offer;
  // Read for the photos and the scope. The street address is never shown while he is only offered
  // the job, so the sheet's visit is not read here at all.
  const sheet = useRoute('jobSheet', { jobId: job.jobId });
  // The rest of the pack: Ben's call summary, the draft quote and the days, each with its route reason.
  const pack = useRoute('handymanOfferPack', { offerId: offer.offerId });
  const [phase, setPhase] = useState<AcceptPhase>('idle');
  const [result, setResult] = useState<'pending' | 'ok' | 'failed'>('pending');
  const [box, setBox] = useState<ButtonBox | null>(null);
  const [calm, setCalm] = useState(false);
  const cover = useRef<HTMLDivElement>(null);
  // Held in a ref: the page re-renders every second, and a timer must not restart with it.
  const live = useRef({ onAccepted, onClosed, onHolding, onConfirmed });
  live.current = { onAccepted, onClosed, onHolding, onConfirmed };
  const refusal = useRef<OfferRefusalReason | null>(null);
  const accepting = useRef(false);
  const answer = useOfferAnswer(
    (reason) => {
      // Told first, but an accept's closed state is shown only after the amber has shrunk back.
      if (accepting.current) refusal.current = reason;
      else onClosed(reason);
    },
    (answered) => {
      if (answered.response === 'accepted') setResult('ok');
      else onDeclined();
    },
  );
  const [declining, setDeclining] = useState(false);
  // He has opened no working days: he accepts by picking days inside the customer's window.
  const pickDays = offer.pickDays ?? pack.data?.pickDays ?? undefined;
  const [picked, setPicked] = useState<string[]>([]);
  const chosen = pickDays ? picked.filter((day) => pickDays.days.includes(day)) : [];
  const needsDays = !!pickDays && chosen.length === 0;
  const daysRefusal = offerDaysRefusal(answer.error);
  const togglePicked = (day: string) =>
    setPicked((now) => (now.includes(day) ? now.filter((d) => d !== day) : [...now, day].sort()));
  const [detailsOpen, setDetailsOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const openDetails = (event: React.MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget;
    setDetailsOpen(true);
  };
  const closeDetails = () => {
    setDetailsOpen(false);
    opener.current?.focus();
  };
  const media = sheet.data ? mediaOf(sheet.data) : [];
  const packData = pack.data;
  // One list: the draft quote's lines, else the tasks, else the scope as points.
  const lines: JobLine[] = packData?.draftQuote.length
    ? packData.draftQuote.map((line) => ({
        text: line.description,
        minutes: line.minutes,
        materials: line.materials.map((m) => `${m.name} × ${m.quantity}`),
      }))
    : sheet.data?.tasks.length
      ? sheet.data.tasks.map((task) => ({ text: task.title, minutes: null, materials: [] }))
      : sheet.data
        ? scopePoints(sheet.data).map((text) => ({ text, minutes: null, materials: [] }))
        : [];
  const shown = lines.length > MAX_ROWS ? lines.slice(0, MAX_ROWS - 1) : lines;
  const hidden = lines.length - shown.length;
  const costed = sheet.data?.materials.some((material) => material.unitCostPence !== undefined) ?? false;
  const hasDetails =
    !!packData?.callSummary ||
    (packData?.suggestedDays.length ?? 0) > 1 ||
    costed ||
    !!packData?.draftQuote.some((line) => line.materials.length > 0);
  // The one time figure: what the pay is for. The job's own estimate only when nothing is priced.
  const minutes = offer.payMinutes ?? job.estimatedMinutes;
  const [bestDay] = packData?.suggestedDays ?? [];

  const awaitingBookedDays = (job.stage === 'scheduled' || !!sheet.data?.booking) && !packData;

  const firstPhoto = media.find((item) => item.kind === 'photo')?.url ?? null;

  const respond = (response: 'accepted' | 'declined', declineReason?: OfferDeclineReason) => {
    if (answer.isPending || phase !== 'idle' || (response === 'accepted' && awaitingBookedDays)) return;
    answer.mutate({ offerId: offer.offerId, response, ...(declineReason ? { declineReason } : {}) });
  };

  // The tap is the start: the amber grows from the button's own rectangle before the server replies.
  const accept = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (answer.isPending || phase !== 'idle' || awaitingBookedDays || needsDays) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(event.currentTarget).borderTopLeftRadius) || 0;
    setBox({
      top: rect.top,
      left: rect.left,
      right: window.innerWidth - rect.right,
      bottom: window.innerHeight - rect.bottom,
      radius,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    setCalm(prefersCalm());
    setResult('pending');
    refusal.current = null;
    accepting.current = true;
    live.current.onHolding?.(true);
    setPhase('start');
    answer.mutate(
      { offerId: offer.offerId, response: 'accepted', ...(pickDays ? { days: chosen } : {}) },
      { onError: () => setResult('failed') },
    );
  };

  // Mounted clipped to the button; once painted that way, the next phase starts the transition.
  useLayoutEffect(() => {
    if (phase !== 'start') return;
    cover.current?.getBoundingClientRect();
    setPhase('cover');
  }, [phase]);

  // What the answer does to the transition: a refusal reverses it, a confirmation waits for the cover.
  useEffect(() => {
    if (phase !== 'cover' && phase !== 'covered') return;
    if (result === 'failed') setPhase('back');
    else if (result === 'ok' && phase === 'covered') {
      live.current.onConfirmed?.(job.title);
      setPhase('confirmed');
    }
  }, [phase, result, job.title]);

  // The timers, one per phase, restarting only when the phase changes.
  useEffect(() => {
    const grow = calm ? ACCEPT_TIMING.calm : ACCEPT_TIMING.grow;
    const after = (ms: number, next: () => void) => {
      const timer = window.setTimeout(next, ms);
      return () => window.clearTimeout(timer);
    };
    if (phase === 'cover') return after(grow, () => setPhase('covered'));
    if (phase === 'confirmed')
      return after(ACCEPT_TIMING.confirm, () => {
        if (calm) finish();
        else setPhase('settle');
      });
    if (phase === 'settle') return after(ACCEPT_TIMING.settle, finish);
    if (phase === 'back')
      return after(grow, () => {
        accepting.current = false;
        setPhase('idle');
        setResult('pending');
        const reason = refusal.current;
        refusal.current = null;
        live.current.onHolding?.(false);
        if (reason) live.current.onClosed(reason);
      });
    return undefined;
  }, [phase, calm]);

  function finish() {
    live.current.onAccepted({ title: job.title, payPence: offer.payPence, photoUrl: firstPhoto });
  }

  const day = packData?.booked
    ? { value: dayTile(packData.booked.days), sub: SLOT_WORDS[packData.booked.slot] }
    : bestDay
      ? { value: dayLabel(bestDay.day), sub: 'Best for route' }
      : job.customerTimeframe?.label
        ? { value: job.customerTimeframe.label, sub: null }
        : { value: 'Day to agree', sub: null };
  const outside = offer.outsideRadiusMiles;

  return (
    <section aria-label="New job offer" className="hs-offer">
      <Link href="/work" className="hs-offer-back hs-tap">
        <span aria-hidden="true">‹</span>
        <span className="hs-sr">Back to my work</span>
      </Link>
      <div className="hs-offer-timer">
        {offer.paused ? (
          <HandymanChip>Paused until 8am</HandymanChip>
        ) : (
          <OfferClock
            className="hs-clock-compact hs-clock-small"
            seconds={secondsLeft(offer, now)}
            total={offer.workingSecondsTotal}
          />
        )}
      </div>
      <div className="hs-offer-media">
        {sheet.isPending ? (
          // Until the job has been read nobody knows whether she sent photos: a placeholder, never
          // "No photos sent".
          <div className="hs-offer-skel" role="status" aria-label="Loading the customer's photos" />
        ) : media.length > 0 ? (
          <section aria-label="From the customer" className="hs-offer-hero">
            <MediaStrip items={media} hero wholePhoto />
          </section>
        ) : (
          <div className="hs-offer-nomedia">
            <NoPhotoIcon />
            <span>{sheet.isError ? 'Photos could not load' : 'No photos sent'}</span>
          </div>
        )}
      </div>
      <div className="hs-offer-pay">
        <h1 className="hs-pay">
          <span className="hs-pay-amt">{formatPence(offer.payPence).replace(/\.00$/, '')}</span>
        </h1>
        <div className="hs-offer-titlerow">
          <h2 title={job.title}>{job.title}</h2>
          {hasDetails && (
            <button type="button" className="hs-linkbtn" onClick={openDetails}>
              Details
            </button>
          )}
        </div>
      </div>
      <ul className="hs-offer-tiles" aria-label="When and where">
        <Tile
          icon={
            <>
              <rect x="4" y="5" width="16" height="15" rx="2" />
              <path d="M4 10h16M8 3v4M16 3v4" />
            </>
          }
          value={day.value}
          sub={day.sub}
        />
        <Tile
          icon={
            <>
              <circle cx="12" cy="12" r="8.5" />
              <path d="M12 7v5l3 2" />
            </>
          }
          value={minutes !== null ? onSiteWords(minutes) : 'Time to confirm'}
          sub={minutes !== null ? 'on site' : null}
        />
        <Tile
          icon={
            <>
              <path d="M12 21s6-5.6 6-11a6 6 0 1 0-12 0c0 5.4 6 11 6 11z" />
              <circle cx="12" cy="10" r="2.2" />
            </>
          }
          value={areaShort(job.area) || 'Area to confirm'}
          sub={
            outside !== null
              ? `${milesWords(outside)} past your area`
              : distanceMiles !== null
                ? `${milesWords(distanceMiles)}${distanceFromDistrict ? ' from the district' : ''}`
                : null
          }
          over={outside !== null}
        />
      </ul>
      <div className="hs-offer-jobzone">
        {sheet.isPending && <Loading label="Loading the job details" />}
        {sheet.isError && <Failed what="the job details" onRetry={() => void sheet.refetch()} />}
        {sheet.data && (
          <section aria-label="The job">
            {lines.length > 0 ? (
              <ul className="hs-offer-lines" aria-label="Job lines">
                {shown.map((line, index) => (
                  <li key={index}>
                    <span title={line.text}>{line.text}</span>
                    {line.minutes !== null && <em>{minutesLabel(line.minutes)}</em>}
                  </li>
                ))}
                {hidden > 0 && (
                  <li>
                    <button type="button" className="hs-offer-morebtn" onClick={openDetails}>
                      +{hidden} more
                    </button>
                  </li>
                )}
              </ul>
            ) : (
              <p className="hs-mut">No further scope details supplied.</p>
            )}
          </section>
        )}
        {pack.isError && !refusedOutright(pack.error) && (
          <Failed what="the call summary and the dates" onRetry={() => void pack.refetch()} />
        )}
      </div>
      <footer className="hs-offer-foot">
        {daysRefusal && <p role="alert">{DAYS_REFUSAL_WORDS[daysRefusal]}</p>}
        {answer.isError && !offerClosed(answer.error) && !daysRefusal && (
          <p role="alert">Accept or decline did not go through. The offer is still yours. Try again.</p>
        )}
        {pickDays && !declining && (
          <section
            aria-label="Pick your days"
            className="hs-offer-pick"
            style={{ maxHeight: '38dvh', overflowY: 'auto' }}
          >
            <p style={{ margin: '0 0 6px', fontWeight: 700 }}>
              You have no working days open. Pick the days you can do this job, then accept.
            </p>
            <p className="hs-mut" style={{ margin: '0 0 8px', fontSize: 13 }}>
              {windowWords(pickDays)} The days you pick become your working days.
            </p>
            <div
              role="group"
              aria-label="Days you can do this job"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 8,
                marginBottom: 10,
              }}
            >
              {pickDays.days.map((pickable) => {
                const on = chosen.includes(pickable);
                return (
                  <button
                    key={pickable}
                    type="button"
                    className="hs-offer-reason"
                    aria-pressed={on}
                    disabled={answer.isPending}
                    onClick={() => togglePicked(pickable)}
                    style={{
                      minHeight: 48,
                      ...(on ? { background: 'var(--amber-400)', color: 'var(--slate-900)' } : {}),
                    }}
                  >
                    {dayLabel(pickable)}
                  </button>
                );
              })}
            </div>
          </section>
        )}
        {declining ? (
          <div role="group" aria-label="Why not?" className="hs-offer-decline">
            <p>
              Why not? <span>Optional. It never counts against you.</span>
            </p>
            <div className="hs-offer-reasons">
              {DECLINE_REASONS.map(({ reason, label }) => (
                <button
                  key={reason}
                  type="button"
                  className="hs-offer-reason"
                  onClick={() => respond('declined', reason)}
                  disabled={answer.isPending}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="hs-offer-actions">
              <Button variant="slate" onClick={() => respond('declined')} busy={answer.isPending}>
                Decline without a reason
              </Button>
              <button
                type="button"
                className="hs-linkbtn"
                onClick={() => setDeclining(false)}
                disabled={answer.isPending}
              >
                Keep the offer
              </button>
            </div>
          </div>
        ) : (
          <div className="hs-offer-actions">
            <Button
              variant="amber"
              size="lg"
              onClick={accept}
              busy={answer.isPending}
              disabled={awaitingBookedDays || needsDays}
            >
              Accept job
            </Button>
            <button
              type="button"
              className="hs-linkbtn"
              onClick={() => setDeclining(true)}
              disabled={answer.isPending}
            >
              Decline
            </button>
          </div>
        )}
      </footer>
      {phase !== 'idle' && box && (
        <div
          ref={cover}
          className="hs-offer-cover"
          data-phase={phase}
          data-calm={calm || undefined}
          aria-hidden="true"
          style={
            {
              '--hs-from': `inset(${box.top}px ${box.right}px ${box.bottom}px ${box.left}px round ${box.radius}px)`,
              '--hs-grow': `${calm ? ACCEPT_TIMING.calm : ACCEPT_TIMING.grow}ms`,
              '--hs-settle': `${ACCEPT_TIMING.settle}ms`,
            } as CSSProperties
          }
        >
          <span className="hs-offer-working" style={{ left: box.x, top: box.y }}>
            <i />
            <i />
            <i />
          </span>
          {(phase === 'confirmed' || phase === 'settle') && (
            <div className="hs-offer-yours">
              <OutlineIcon>
                <circle cx="12" cy="12" r="9" />
                <path d="M7 12l3 3 7-7" />
              </OutlineIcon>
              <b>Yours</b>
              <span>{job.title}</span>
            </div>
          )}
        </div>
      )}
      {detailsOpen && (
        <DetailsSheet
          lines={lines}
          pack={packData}
          materials={sheet.data?.materials ?? []}
          onClose={closeDetails}
        />
      )}
    </section>
  );
}
