/**
 * The price-first quote page's own parts (the `price_first` arm of the page test). The page is the
 * Express page's booking with another order: the total, the jobs, the ways to book and Book on the
 * first phone screen, and under them what the customer asks before paying, each said once: what
 * happens next, who is coming, the work, the reviews, the guarantee, and the move and cancel terms.
 *
 * Nothing here is a price or a term of its own. The cancellation words are the business's, from the
 * API (`express.terms`); moving a day is the booking rule's own constants; the steps name only what
 * the system does.
 */
import {
  DATE_CHANGE_FEE_PENCE,
  DATE_CHANGE_FREE_HOURS,
  FLEXIBLE_DAY_NOTICE_HOURS,
  QUOTE_GUARANTEE_MONTHS,
  type QuotePageView,
} from '@handy-os/contracts';
import { CalendarCheck, Camera, ChevronRight, MessageSquareText, ShieldCheck, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { durationLabel, pounds } from '../format';
import { insuredWords } from '../Protection';
import { REELS_LEDE, reelItems, ReelsRow } from '../Reels';
import { GalleryTiles, hasGallery, MeetHandyman } from '../Sections';
import { TeamStrip } from '../TeamStrip';
import { longDay, type Quote, type VisitChoice } from './choice';

/**
 * The welcome in one line, and the job. No photo, badge or rating: the price card follows at once.
 * `fixed` is false for a job with only a guide range, which has no price to call fixed.
 */
export function PriceFirstHero({
  view,
  fixed,
  children,
}: {
  view: QuotePageView;
  fixed: boolean;
  children?: ReactNode;
}) {
  const hello = view.context?.returning ? 'Welcome back' : 'Hi';
  const name = view.customerFirstName;
  const what = fixed ? 'here is your fixed price' : 'here is your quote';
  return (
    <section className="pf-hero" aria-label="Your quote">
      <h1>{name ? `${hello} ${name}, ${what}` : `${hello}, ${what}`}</h1>
      <p className="pf-hero-job">“{view.quote?.headline ?? view.jobTitle}”</p>
      {view.repairHome && <p className="pf-hero-note">Your tenant’s repair at {view.repairHome}</p>}
      {view.repeatHandymanUnavailable && (
        <p className="pf-hero-note">
          Your previous handyman could not take this job. We’ve found another vetted handyman. Check their
          name and the fresh quote below, then book if you’re happy.
        </p>
      )}
      {children}
    </section>
  );
}

/** What the in-card Book button says: the day where one is chosen, and what is paid now. */
export function bookWords(choice: VisitChoice, todayPence: number | null): string {
  const day =
    choice.kind === 'day' || choice.kind === 'priority' || choice.kind === 'today'
      ? longDay(choice.day)
      : choice.kind === 'nearby' && choice.days.length === 1
        ? longDay(choice.days[0]!)
        : null;
  const book = day ? `Book ${day}` : 'Book';
  return todayPence === null ? book : `${book} · pay ${pounds(todayPence)} now`;
}

/** The card's Book button: the page's own Book, which the sticky bar repeats. */
export function CardBook({
  choice,
  todayPence,
  busy,
  onBook,
}: {
  choice: VisitChoice;
  todayPence: number | null;
  busy: boolean;
  onBook: () => void;
}) {
  return (
    <button type="button" className="ex-book pf-book" disabled={busy} onClick={onBook}>
      {bookWords(choice, todayPence)}
      <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
    </button>
  );
}

/**
 * One line of proof under Book: the guarantee, the cover and the Google rating, each in the words
 * the rest of the page uses, and each left out while the business has not set it.
 */
export function ProofLine({ view }: { view: QuotePageView }) {
  const insured = insuredWords(view.trust);
  const reviews = view.reviews;
  return (
    <ul className="pf-proof" aria-label="What stands behind this price">
      <li>
        <ShieldCheck size={14} strokeWidth={2.4} aria-hidden="true" />
        Put right free for {QUOTE_GUARANTEE_MONTHS} months
      </li>
      {insured && (
        <li>
          <ShieldCheck size={14} strokeWidth={2.4} aria-hidden="true" />
          {insured}
        </li>
      )}
      {reviews && (
        <li>
          <Star size={14} strokeWidth={2.4} aria-hidden="true" />
          <a href={reviews.url} target="_blank" rel="noopener noreferrer">
            {reviews.rating.toFixed(1)} from {reviews.count} Google reviews
          </a>
        </li>
      )}
    </ul>
  );
}

/**
 * The three steps after booking, as the system takes them: paying books the visit, the evening
 * before it the booking reminder names who is coming, and the finished work's photos come before
 * anything else is asked for.
 */
export function NextSteps({ payInFull, wePickTheDay }: { payInFull: boolean; wePickTheDay: boolean }) {
  const paying = payInFull ? 'Your payment' : 'Your deposit';
  const steps = [
    {
      icon: <CalendarCheck size={18} strokeWidth={2.2} aria-hidden="true" />,
      text: wePickTheDay
        ? `${paying} books your visit. We tell you the day at least ${FLEXIBLE_DAY_NOTICE_HOURS} hours before.`
        : `${paying} books the day you chose.`,
    },
    {
      icon: <MessageSquareText size={18} strokeWidth={2.2} aria-hidden="true" />,
      text: 'The evening before, we message you who is coming and when to expect them.',
    },
    {
      icon: <Camera size={18} strokeWidth={2.2} aria-hidden="true" />,
      text: payInFull
        ? 'When the job is done you see the photos of the finished work.'
        : 'When the job is done you see the photos, then pay the rest.',
    },
  ];
  return (
    <section className="pf-section" aria-labelledby="pf-next-heading">
      <div className="pf-inner">
        <h2 id="pf-next-heading">What happens after you book</h2>
        <ol className="pf-steps">
          {steps.map((step, index) => (
            <li key={step.text}>
              <span className="pf-step-mark" aria-hidden="true">
                {step.icon}
              </span>
              <span>
                <span className="sr-only">Step {index + 1}: </span>
                {step.text}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/**
 * Who is coming. A handyman the job is already his is named, with his trades and the team; where
 * none holds it yet (Handy's price books the day first), the page says when he is named.
 */
export function WhoIsComing({ view, minutes }: { view: QuotePageView; minutes: number }) {
  if (view.handymanName)
    return (
      <MeetHandyman view={view} minutes={minutes} coming={{ day: null }}>
        <TeamStrip team={view.team} />
      </MeetHandyman>
    );
  const onSite = minutes > 0 ? durationLabel(minutes) : null;
  return (
    <section className="pf-who bg-[#1D2D3D]" aria-labelledby="pf-who-heading">
      <div className="pf-inner">
        <p className="pf-eyebrow">Who is coming</p>
        <h2 id="pf-who-heading">We name your handyman when your day is booked.</h2>
        {onSite && (
          <p className="pf-who-note">{`${onSite.charAt(0).toUpperCase()}${onSite.slice(1)} on site.`}</p>
        )}
        <TeamStrip team={view.team} />
      </div>
    </section>
  );
}

/**
 * The business's clips, its videos and its example work, under one heading. The first video sits
 * beside the reviews (`SocialProof`); while the business shows no reviews it is here with the rest,
 * so the page has one "See us at work". Nothing while the business has set none of them.
 */
export function AtWork({ view }: { view: QuotePageView }) {
  const reels = reelItems(view).length > 0;
  const everyVideo = !view.reviews;
  if (!reels && !hasGallery(view, everyVideo)) return null;
  return (
    <section className="pf-section pf-work" aria-labelledby="pf-work-heading">
      <div className="pf-inner pf-inner-wide px-6">
        <h2 id="pf-work-heading">See us at work</h2>
        {reels && <p className="pf-lede">{REELS_LEDE}</p>}
        <ReelsRow view={view} />
        <GalleryTiles view={view} everyVideo={everyVideo} />
      </div>
    </section>
  );
}

const sentence = (clause: string) => `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;

/** Who brings the materials, from the jobs on the visit: never a claim the quote does not make. */
function materialsAnswer(lines: Quote['lines']): string {
  const materials = lines.flatMap((line) => line.materials ?? []);
  if (materials.length === 0) return 'No materials are needed for this work.';
  if (materials.every((material) => material.customerSupplies))
    return 'You supply the materials named on each job.';
  return materials.some((material) => material.customerSupplies)
    ? 'The ones named on each job are included, except those marked “You supply”.'
    : 'The ones named on each job are included.';
}

/**
 * The answers a customer wants before paying: moving the day, cancelling, extra work and materials.
 * The cancellation terms are the business's own (`cancellation`, from its settings); the page is
 * silent on cancelling while the API sent none.
 */
export function BeforeYouBook({
  cancellation,
  lines,
}: {
  cancellation: string | null;
  lines: Quote['lines'];
}) {
  const answers = [
    {
      question: 'Can I move my day?',
      answer: `Free up to ${DATE_CHANGE_FREE_HOURS} hours before your visit, then ${pounds(DATE_CHANGE_FEE_PENCE)}.`,
    },
    ...(cancellation ? [{ question: 'Can I cancel?', answer: sentence(cancellation) }] : []),
    {
      question: 'What if more work is needed?',
      answer: 'We price it and you say yes before it starts.',
    },
    { question: 'Who brings the materials?', answer: materialsAnswer(lines) },
  ];
  return (
    <section className="pf-section" aria-labelledby="pf-answers-heading">
      <div className="pf-inner">
        <h2 id="pf-answers-heading">Before you book</h2>
        <dl className="pf-answers">
          {answers.map((item) => (
            <div key={item.question}>
              <dt>{item.question}</dt>
              <dd>{item.answer}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
