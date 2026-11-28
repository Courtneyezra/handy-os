/**
 * The old contextual quote's page sections, around the price card, with their markup and classes
 * (handyservices-app `PersonalizedQuotePage`'s live contextual branch, `WhyNotCheaperSection`,
 * `ContractorProfile`, `ValueGuarantee`, `ValueSocialProof`, `HassleComparisonCard`).
 *
 * The page carries the skin of the handyman who accepted the job (ruling 45): his first name, his
 * photo and introduction where the business has set them, and his trades. With no handyman yet, it
 * is the business's own. Every claim is one Handy OS records: the cover is the insurance the
 * business set, the guarantee is the 12-month put-right, said in the same words wherever it
 * appears, and the rating and reviews are the business's own Google ones, never his. A handyman
 * carries no rating, no job count and no check that is not on record for him. The work gallery is
 * the business's examples, labelled as examples and never tied to him. Each of reviews and gallery
 * is hidden while the business has set none.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { motion } from 'framer-motion';
import {
  CalendarDays,
  Check,
  Clock,
  MessageCircle,
  RotateCcw,
  ShieldCheck,
  Star,
  Wallet,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { PricedMark } from './picks/PricedMark';
import { AxaMark } from './QuoteCard';
import { isReel } from './Reels';
import { WistiaVideo } from './WistiaVideo';
import { tradeWords } from '../screens/handymanWords';
import { bookingLabel, durationLabel, pounds, whatsappLink } from './format';

/** The guarantee, in the one set of words every section uses. */
export const GUARANTEE_WORDS = '12-month workmanship guarantee';

/**
 * The business's cover in the one set of words every section uses: its insured line as it set it,
 * and the insurer when it has entered current proof ("£2M public liability, underwritten by AXA").
 * Null when the business has set neither.
 */
export function coverWords(trust: QuotePageView['trust']): string | null {
  const label = trust?.insured ?? (trust?.insurance ? 'Insured' : null);
  if (!label) return null;
  return trust?.insurance ? `${label}, underwritten by ${trust.insurance.insurer}` : label;
}

/** Who fronts the quote: the accepting handyman's skin, or null for the business's own. */
export interface Skin {
  name: string;
  photoUrl: string | null;
  intro: string | null;
  trades: string[];
  /** His banner, guarantee and estimator scenes, each absent while the business has not set it. */
  scenes: NonNullable<NonNullable<QuotePageView['skin']>['scenes']>;
}

export function skinOf(view: QuotePageView): Skin | null {
  if (!view.handymanName) return null;
  return {
    name: view.skin?.name ?? view.handymanName,
    photoUrl: view.skin?.photoUrl ?? null,
    intro: view.skin?.intro ?? null,
    trades: view.skin?.trades ?? [],
    scenes: view.skin?.scenes ?? {},
  };
}

/** The old page's `SectionWrapper`. */
function SectionWrapper({
  children,
  className = '',
  ...rest
}: { children: ReactNode; className?: string } & Record<string, unknown>) {
  return (
    <section
      className={`flex flex-col items-center justify-center p-6 text-center relative overflow-hidden ${className}`}
      {...rest}
    >
      {children}
    </section>
  );
}

/** A face: the skin's photo where the business has set one, else its initial on the old ring. */
export function Face({
  name,
  photoUrl,
  className,
  initial = null,
}: {
  name: string;
  photoUrl: string | null;
  className: string;
  /** The letter shown with no photo, in place of the name's first. */
  initial?: string | null;
}) {
  return (
    <div className={`rounded-full overflow-hidden border-2 border-[#7DB00E] ${className}`}>
      {photoUrl ? (
        <img src={photoUrl} alt={name} className="w-full h-full object-cover" />
      ) : (
        <span
          className="w-full h-full flex items-center justify-center bg-[#1D2D3D] text-white font-extrabold"
          aria-hidden="true"
        >
          {initial ?? name.charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );
}

/**
 * The old sticky contact header: a face, a name and the WhatsApp action, pinned to the top of every
 * screen. Once a handyman holds the job it wears his skin (ruling 45): his photo and first name, as
 * the business's handyman. Before that the face and name are the business's. The message always
 * goes to the business's number.
 */
export function StickyHeader({
  business,
  skin = null,
  outline = false,
  tagline = null,
  priced = false,
  initial = null,
}: {
  business?: QuotePageView['business'];
  skin?: QuotePageView['skin'];
  /** The line under the name in place of "Your handyman from ...": Handy AI's own. */
  tagline?: string | null;
  /** Handy AI's gold "priced" mark after the name. */
  priced?: boolean;
  /** The letter in the face with no photo, in place of the name's first. */
  initial?: string | null;
  /** The Express page keeps its one filled button for Book: "Message us" is drawn in outline there. */
  outline?: boolean;
}) {
  const businessName = business?.name ?? 'Your quote';
  const name = skin?.name ?? businessName;
  return (
    <header className="sticky top-0 z-50 w-full bg-[#0f172a]/95 backdrop-blur-md border-b border-white/10 shadow-lg">
      <div className="max-w-2xl md:max-w-3xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="relative shrink-0">
            <Face
              name={name}
              photoUrl={skin?.photoUrl ?? null}
              initial={initial}
              className="w-9 h-9 text-sm"
            />
            <span
              className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#7DB00E] ring-2 ring-[#0f172a]"
              aria-hidden="true"
            />
          </div>
          <div className="min-w-0 leading-tight">
            <p className="text-white text-sm font-bold leading-none truncate">
              {name}
              {priced && <PricedMark />}
            </p>
            {skin ? (
              <p className="text-[11px] text-slate-400 leading-none mt-1 truncate">
                {tagline ?? `Your handyman from ${businessName}`}
              </p>
            ) : (
              business?.whatsapp && (
                <p className="text-[11px] text-slate-400 leading-none mt-1 truncate">
                  Connect with us for answers.
                </p>
              )
            )}
          </div>
        </div>
        {business?.whatsapp && (
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={whatsappLink(business.whatsapp, 'Hi, I have a question about my quote')}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Message us"
              className={
                outline
                  ? 'w-9 h-9 rounded-full border-[1.5px] border-[#7DB00E]/70 text-[#a3d04a] flex items-center justify-center transition-colors hover:bg-white/5'
                  : 'w-9 h-9 rounded-full bg-[#7DB00E] text-white flex items-center justify-center shadow-sm transition-colors hover:bg-[#6a9a0c]'
              }
            >
              <MessageCircle className="w-4 h-4" aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    </header>
  );
}

/**
 * The old `ValueHero`: the large greeting, the job's outcome in italics, and who stands behind the
 * quote. The words are the approved version's own. Behind them is the photo the business set as
 * its hero (`heroImageUrl`), darkened so the words stay readable: decoration, never this customer's
 * job or the handyman's work, so it carries no caption. With none set the slot stays dark.
 */
export function ValueHero({
  view,
  greeting = null,
  children,
}: {
  view: QuotePageView;
  /** The line under her name in place of the job's headline: "your price is ready". */
  greeting?: string | null;
  children?: ReactNode;
}) {
  const skin = skinOf(view);
  const headline = view.quote?.headline ?? view.jobTitle;
  const photo = view.heroImageUrl ?? null;
  return (
    <SectionWrapper
      className={
        photo
          ? // A team photo: the people sit in its lower half, so the words go in the sky above them.
            'relative overflow-hidden bg-slate-900 min-h-[88vh] lg:min-h-[90vh] !justify-start pt-20 lg:pt-28'
          : 'relative overflow-hidden bg-slate-900 min-h-[68vh] lg:min-h-[82vh]'
      }
    >
      <div className="absolute inset-0 z-0 select-none" aria-hidden="true">
        {photo ? (
          <>
            <img
              src={photo}
              alt=""
              className="absolute inset-0 w-full h-full object-cover object-[50%_100%]"
              data-testid="hero-image"
            />
            {/* Dimmed all over, as the hero always was, so the photo sets the scene without pulling
                the eye from the price; darker still where the words are. */}
            <div className="absolute inset-0 bg-slate-950/60" />
            <div className="absolute inset-x-0 top-0 h-3/5 bg-gradient-to-b from-slate-950/80 via-slate-950/40 to-transparent" />
            {/* A deeper fade where the price card overlaps, so the card stands out against the photo. */}
            <div className="absolute inset-x-0 bottom-0 h-1/4 bg-gradient-to-t from-slate-950 via-slate-950/70 to-transparent" />
          </>
        ) : (
          <>
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 70% 55% at 50% 42%, rgba(100,116,139,0.55) 0%, rgba(30,41,59,0.7) 55%, rgba(15,23,42,0.9) 100%)',
              }}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-slate-900/70 via-transparent to-slate-900" />
          </>
        )}
      </div>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: [0.23, 1, 0.32, 1] }}
        viewport={{ once: true }}
        className="max-w-2xl lg:max-w-3xl z-10 relative"
      >
        <h1 className="text-5xl md:text-7xl lg:text-8xl font-extrabold tracking-tight mb-4 drop-shadow-sm text-white leading-tight">
          {view.customerFirstName ? `Hi ${view.customerFirstName},` : 'Hi there,'}
        </h1>
        {greeting ? (
          <p className="text-2xl lg:text-3xl font-bold text-white/90 mb-3 drop-shadow-sm">{greeting}</p>
        ) : (
          <p className="text-2xl lg:text-3xl font-bold text-white/90 italic mb-3 drop-shadow-sm">
            "{headline}"
          </p>
        )}
        {view.reviews ? (
          // The business's own Google rating, as it copied it, in place of the quote's message line:
          // plain, no bubble.
          <a
            href={view.reviews.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mb-4 inline-flex items-center gap-2 whitespace-nowrap text-[14px] font-semibold text-white"
          >
            <GoogleMark />
            <span>{view.reviews.rating.toFixed(1)}</span>
            <Stars rating={view.reviews.rating} className="w-4 h-4" />
            <span className="text-slate-300 font-medium">{view.reviews.count} reviews</span>
          </a>
        ) : (
          view.quote?.message && (
            <p className="text-base lg:text-lg text-slate-300 mb-4 max-w-xl mx-auto leading-relaxed">
              {view.quote.message}
            </p>
          )
        )}
        {view.repeatHandymanUnavailable && (
          <p className="text-base text-slate-300 mb-4 max-w-xl mx-auto leading-relaxed">
            Your previous handyman could not take this job. We’ve found another vetted handyman. Check their
            name and the fresh quote below, then book if you’re happy.
          </p>
        )}
        {skin && view.state !== 'unavailable' && (
          <div className="flex items-center justify-center gap-3 mb-10">
            <Face name={skin.name} photoUrl={skin.photoUrl} className="w-12 h-12 shadow-xl text-lg" />
            <div className="text-left">
              <div className="text-slate-400 text-xs uppercase tracking-wider font-semibold mb-0.5">
                Checked by
              </div>
              <div className="text-white font-bold text-lg leading-none">
                {skin.name}{' '}
                <span className="text-[#7DB00E] text-sm font-normal">from {view.business.name}</span>
              </div>
            </div>
          </div>
        )}
      </motion.div>
      {children}
    </SectionWrapper>
  );
}

type Accountability = { icon: LucideIcon; title: string; sub: string; axa?: boolean };

/** The business's cover is with AXA: its mark stands in for the shield. */
const isAxa = (trust: QuotePageView['trust']) => /^axa$/i.test(trust?.insurance?.insurer ?? '');

/**
 * "A cheap handyman is a gamble.": the old price-objection section, straight after the price. Each
 * card says only what Handy records it does; the cover card is there only when the business has
 * set its insurance.
 */
export function WhyNotCheaper({ view }: { view: QuotePageView }) {
  const cover = coverWords(view.trust);
  const cards: Accountability[] = [
    {
      icon: RotateCcw,
      title: 'We come back free',
      sub: 'Not right? Tell us within 12 months and we put it right at no charge.',
    },
    ...(cover
      ? [{ icon: ShieldCheck, title: 'You’re covered', sub: `${cover}.`, axa: isAxa(view.trust) }]
      : []),
    {
      icon: Wallet,
      title: 'You pay the rest when it’s done',
      sub: 'Your deposit books the date. The balance comes once the work is finished and you have seen the photos.',
    },
  ];
  return (
    <SectionWrapper className="bg-white" aria-labelledby="cheaper-heading">
      <div className="max-w-2xl md:max-w-3xl mx-auto w-full py-8 md:py-14">
        <div className="text-center mb-8">
          <h2
            id="cheaper-heading"
            className="text-3xl md:text-4xl lg:text-5xl font-extrabold text-slate-900 leading-[1.1] tracking-tight max-w-2xl mx-auto"
          >
            A cheap handyman is a gamble.
          </h2>
        </div>
        <div
          className={`grid ${cards.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-3 md:gap-4 max-w-3xl mx-auto`}
        >
          {cards.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="rounded-2xl border-2 border-[#7DB00E]/60 bg-white p-5 text-center shadow-lg shadow-[#7DB00E]/10"
              >
                {item.axa ? (
                  <div className="w-12 h-12 flex items-center justify-center mx-auto mb-3">
                    <AxaMark className="h-11 w-11" />
                  </div>
                ) : (
                  <div className="w-12 h-12 rounded-full bg-[#7DB00E]/10 text-[#5a8a00] flex items-center justify-center mx-auto mb-3">
                    <Icon className="w-6 h-6" strokeWidth={2.4} aria-hidden="true" />
                  </div>
                )}
                <div className="font-bold text-slate-900 text-[16px]">{item.title}</div>
                <div className="text-slate-600 text-[13.5px] mt-1.5 leading-snug">{item.sub}</div>
              </div>
            );
          })}
        </div>
        <div className="mt-6 rounded-xl bg-[#0b2a52] text-white text-center font-bold text-[15px] md:text-base py-3.5 px-4 max-w-3xl mx-auto">
          With us, it's not a gamble.
        </div>
      </div>
    </SectionWrapper>
  );
}

/**
 * "Meet your handyman": the old `ContractorProfile` on its dark band, for the handyman who accepted
 * the job. His photo and introduction are shown where the business has set them, and his trades as
 * his profile records them. No rating, job count, review or check is shown for him: the business's
 * own claims (its cover, its vetting line) are said as the business's elsewhere on the page, never
 * as his. A check passed by him will show here only once one is recorded against him.
 */
export function MeetHandyman({
  view,
  minutes,
  compact = false,
}: {
  view: QuotePageView;
  /** How long he expects to be on site, the welcome gift's time included when it stays on the visit. */
  minutes?: number | undefined;
  compact?: boolean;
}) {
  const skin = skinOf(view);
  if (!skin) return null;
  const trades = skin.trades.map(tradeWords);
  const profile = (
    <div className="w-full max-w-2xl md:max-w-3xl mx-auto">
      {skin.scenes.banner && (
        <img
          src={skin.scenes.banner}
          alt={`${skin.name} at work`}
          className={`w-full aspect-[16/9] object-cover object-[center_30%] rounded-2xl shadow-xl ring-1 ring-white/10 ${compact ? 'mb-5' : 'mb-8'}`}
          data-testid="handyman-banner"
        />
      )}
      {!compact && (
        <div className="text-center mb-8">
          <div className="text-xs md:text-sm font-bold uppercase tracking-[0.12em] mb-2 text-[#a3d65f]">
            Meet your handyman
          </div>
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-extrabold leading-[1.1] tracking-tight text-white">
            {skin.name} <span className="text-[#a3d65f]">does your job.</span>
          </h2>
        </div>
      )}
      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6 text-left">
        <div className="shrink-0">
          <div className="w-32 h-32 md:w-40 md:h-40 rounded-2xl overflow-hidden ring-4 ring-[#7DB00E] shadow-xl">
            {skin.photoUrl ? (
              <img
                src={skin.photoUrl}
                alt={`${skin.name}, your handyman`}
                className="w-full h-full object-cover"
              />
            ) : (
              <span
                className="w-full h-full flex items-center justify-center bg-slate-800 text-white text-5xl font-extrabold"
                aria-hidden="true"
              >
                {skin.name.charAt(0).toUpperCase()}
              </span>
            )}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-2xl font-extrabold text-white">{skin.name}</span>
            <span className="font-semibold text-[#a3d65f]">from {view.business.name}</span>
          </div>
          {minutes !== undefined && minutes > 0 && (
            <div className="flex items-center gap-2 mt-1.5 text-sm text-slate-300">
              <Clock className="w-4 h-4 text-[#7DB00E]" aria-hidden="true" />
              <span>Looked over your job: {durationLabel(minutes)} on site.</span>
            </div>
          )}
          <p className="mt-3 text-[15px] leading-relaxed text-slate-300">
            {skin.intro ?? `${skin.name} has checked your quote and will do the work.`}
          </p>
          {trades.length > 0 && (
            <ul className="flex flex-wrap items-center gap-2 mt-4" aria-label={`${skin.name}’s trades`}>
              {trades.map((trade) => (
                <li
                  key={trade}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold rounded-full px-3 py-1.5 text-slate-200 bg-white/10"
                >
                  <Wrench className="w-3.5 h-3.5 text-[#7DB00E]" aria-hidden="true" /> {trade}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
  if (compact)
    return (
      <section aria-label="Your handyman" className="bg-[#1D2D3D] rounded-3xl shadow-2xl px-5 py-6 sm:px-6">
        {profile}
      </section>
    );
  return (
    <SectionWrapper className="bg-[#1D2D3D] py-16 lg:py-24" aria-label="Meet your handyman">
      {profile}
    </SectionWrapper>
  );
}

/** "Buy cheap, buy twice.": the old quiet editorial beat, without its placeholder testimonial. */
export function BuyCheap({ dark = false }: { dark?: boolean } = {}) {
  return (
    <SectionWrapper className={dark ? 'bg-[#1D2D3D]' : 'bg-white'} aria-labelledby="buy-twice-heading">
      <div className="max-w-2xl md:max-w-3xl mx-auto w-full py-8 md:py-14">
        <h2
          id="buy-twice-heading"
          className={`text-3xl md:text-4xl lg:text-5xl font-extrabold leading-[1.1] tracking-tight ${dark ? 'text-white' : 'text-slate-900'}`}
        >
          Buy cheap, buy twice.
        </h2>
        <p
          className={`mt-5 text-base md:text-lg max-w-xl mx-auto leading-relaxed ${dark ? 'text-slate-300' : 'text-slate-500'}`}
        >
          The wrong handyman turns a small job into a big bill. We do it once,{' '}
          <span className={`font-semibold ${dark ? 'text-white' : 'text-slate-900'}`}>properly.</span>
        </p>
      </div>
    </SectionWrapper>
  );
}

/**
 * The guarantee and the cover, in one band: the old `ValueGuarantee` in the words of the recorded
 * guarantee, and the business's insurance as it set it, with the policy's own details when it has
 * entered current proof. The same words as every other mention on the page.
 */
export function Guarantee({
  businessName,
  trust,
  imageUrl,
}: {
  businessName: string;
  trust?: QuotePageView['trust'];
  /** The handyman's guarantee scene, when the business has set one. */
  imageUrl?: string | undefined;
}) {
  const cover = coverWords(trust);
  const policy = trust?.insurance;
  return (
    <SectionWrapper
      className="bg-[#1D2D3D] text-white relative py-16 lg:py-24"
      aria-labelledby="guarantee-heading"
    >
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '50px' }}
        transition={{ duration: 0.5, ease: [0.23, 1, 0.32, 1] }}
        className="w-full max-w-2xl md:max-w-3xl"
      >
        <p className="text-[#7DB00E] text-xs font-bold uppercase tracking-[0.2em] mb-4">
          {cover ? 'Guaranteed and insured' : 'Our guarantee'}
        </p>
        <h2 id="guarantee-heading" className="text-4xl md:text-5xl lg:text-6xl font-light mb-8 text-white">
          <span className="font-bold block leading-tight">
            Not right?
            <br />
            We return and fix it{' '}
            <span
              className="whitespace-nowrap"
              style={{
                backgroundImage:
                  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='12' viewBox='0 0 120 12'><path d='M2 8 C 30 2, 70 2, 118 7' stroke='%237DB00E' stroke-width='5' fill='none' stroke-linecap='round'/></svg>\")",
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'bottom left',
                backgroundSize: '100% 0.5em',
                paddingBottom: '0.12em',
              }}
            >
              free
            </span>
            .
          </span>
        </h2>
        <div className="grid gap-3 text-left max-w-xl mx-auto">
          {imageUrl && (
            <img
              src={imageUrl}
              alt=""
              className="w-full aspect-[4/3] object-cover object-[center_30%] rounded-2xl shadow-xl ring-1 ring-white/10"
              data-testid="guarantee-image"
            />
          )}
          <div className="rounded-2xl bg-white/[0.06] ring-1 ring-white/10 p-4">
            <p className="flex items-center gap-2 font-bold text-white">
              <RotateCcw className="w-5 h-5 text-[#7DB00E]" aria-hidden="true" />
              {GUARANTEE_WORDS}
            </p>
            <p className="mt-1 text-slate-300 text-[14px]">
              Not right within 12 months? {businessName} fixes it free.
            </p>
          </div>
          {cover && (
            <section
              className="rounded-2xl bg-white/[0.06] ring-1 ring-white/10 p-4"
              aria-label="Insurance details"
            >
              <p className="flex items-center gap-2 font-bold text-white">
                {isAxa(trust) ? (
                  <AxaMark className="h-5 w-5" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-[#7DB00E]" aria-hidden="true" />
                )}
                {cover}
              </p>
              {policy && (
                <p className="mt-1 text-slate-300 text-[13px]">
                  {policyDate(policy.validFrom)} to {policyDate(policy.validUntil)} ·{' '}
                  {policy.limits.join(' · ')}
                </p>
              )}
            </section>
          )}
          <p className="text-slate-400 text-[12px] text-center">Your legal rights still apply.</p>
        </div>
      </motion.div>
    </SectionWrapper>
  );
}

function policyDate(day: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
}

const REVIEW_DAY = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Stars out of five, for a figure to one decimal place. Decorative: the figure is said in words. */
/** Google's four-colour G, small, beside the rating. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5 flex-shrink-0" role="img" aria-label="Google">
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.8 6.1C12.3 13.6 17.6 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"
      />
      <path
        fill="#FBBC05"
        d="M10.4 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.9-4.7l-7.8-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.8-6.1z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.4 0-11.7-4.1-13.6-9.8l-7.8 6.1C6.6 42.6 14.6 48 24 48z"
      />
    </svg>
  );
}

function Stars({ rating, className }: { rating: number; className: string }) {
  return (
    <span className="inline-flex gap-0.5" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`${className} ${rating >= n - 0.25 ? 'fill-[#F5B301] text-[#F5B301]' : 'text-slate-300'}`}
        />
      ))}
    </span>
  );
}

/**
 * The business's own Google rating and a few of its Google reviews, as the business copied them
 * from its Google profile, with the link to read the rest there. Never one handyman's. Beside them,
 * the business's first video (`quoting.videos`), click to play, as the old page set its testimonial.
 * Hidden while the business has set neither.
 */
export function SocialProof({ view, dark = false }: { view: QuotePageView; dark?: boolean }) {
  const reviews = view.reviews;
  const video = view.videos?.[0];
  if (!reviews && !video) return null;
  return (
    <SectionWrapper
      className={`py-16 lg:py-24 ${dark ? 'bg-[#1D2D3D] text-white [&_figcaption]:text-slate-300' : 'bg-white text-slate-900'}`}
      aria-labelledby="proof-heading"
    >
      <div className="max-w-2xl md:max-w-5xl w-full">
        <div className={video ? 'grid gap-8 md:grid-cols-2 md:items-center' : ''}>
          <div className="text-center">
            <h2
              id="proof-heading"
              className={`text-4xl md:text-5xl font-bold tracking-tight leading-[1.08] mb-4 ${dark ? 'text-white' : 'text-[#1D2D3D]'}`}
            >
              {video ? 'What our customers say about us' : 'What our customers say'}
            </h2>
            {reviews && (
              <a
                href={reviews.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-2 text-[15px] font-semibold ${dark ? 'text-slate-200' : 'text-slate-700'}`}
              >
                <Stars rating={reviews.rating} className="w-5 h-5" />
                <span>
                  {reviews.rating.toFixed(1)} out of 5 from {reviews.count} Google reviews of{' '}
                  {view.business.name}
                </span>
              </a>
            )}
          </div>
          {video && (
            <div className="mx-auto w-full max-w-md">
              <WistiaVideo video={video} />
            </div>
          )}
        </div>
        {reviews && reviews.reviews.length > 0 && (
          <ul className="mt-8 grid gap-3 md:grid-cols-2 lg:grid-cols-3 text-left">
            {reviews.reviews.map((review) => (
              <li
                key={`${review.author}:${review.on}`}
                className={`rounded-2xl p-5 ${dark ? 'bg-white/[0.06] ring-1 ring-white/10' : 'border border-slate-200 bg-slate-50'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <Stars rating={review.stars} className="w-4 h-4" />
                  <span className="sr-only">{review.stars} out of 5</span>
                  <span className={`text-[12px] ${dark ? 'text-slate-400' : 'text-slate-500'}`}>
                    {REVIEW_DAY.format(new Date(`${review.on}T12:00:00Z`))}
                  </span>
                </div>
                <p
                  className={`mt-2 text-[14.5px] leading-relaxed ${dark ? 'text-slate-200' : 'text-slate-700'}`}
                >
                  {review.text}
                </p>
                <p className={`mt-2 text-[13px] font-semibold ${dark ? 'text-white' : 'text-slate-900'}`}>
                  {review.author}, on Google
                </p>
              </li>
            ))}
          </ul>
        )}
        {reviews && (
          <p className="mt-6 text-center text-[14px]">
            <a
              href={reviews.url}
              target="_blank"
              rel="noopener noreferrer"
              className={`font-semibold underline ${dark ? 'text-[#a3d04a]' : 'text-[#3f6b00]'}`}
            >
              Read all our reviews on Google
            </a>
          </p>
        )}
      </div>
    </SectionWrapper>
  );
}

/** What the gallery says of its items: examples, the business's own work, or some of each. */
function galleryNote(items: NonNullable<QuotePageView['workGallery']>): string | null {
  const real = items.filter((item) => item.real).length;
  if (!items.length) return null;
  if (real === 0)
    return 'Example images of the work we take on. They are illustrations, not photos of your handyman’s jobs.';
  if (real === items.length) return 'Photos and films from jobs we have done.';
  return 'Items marked “Our work” are from jobs we have done. Items marked “Example” are illustrations of the work we take on.';
}

/**
 * "The kind of work we do": the business's curated photos and short videos, and its videos after
 * the first. An item is an illustration, labelled "Example", unless the business marked it as its
 * own work, labelled "Our work". Neither is tied to the handyman on this quote. A video of its own
 * work is a reel (`Reels`), not a tile here. Hidden while the business has added none.
 */
export function WorkGallery({ view }: { view: QuotePageView }) {
  // The business's own clips are its reels, shown in their own row above: never again as tiles.
  const items = (view.workGallery ?? []).filter((item) => !isReel(item));
  const videos = view.videos?.slice(1) ?? [];
  if (!items.length && !videos.length) return null;
  const note = galleryNote(items);
  return (
    <SectionWrapper className="bg-slate-50 py-14 lg:py-20" aria-labelledby="gallery-heading">
      <div className="max-w-2xl md:max-w-5xl w-full">
        <h2
          id="gallery-heading"
          className="text-3xl md:text-4xl font-extrabold text-slate-900 leading-[1.1] tracking-tight"
        >
          The kind of work we do
        </h2>
        {videos.length > 0 && (
          <div className="mt-6 grid gap-6 md:grid-cols-2">
            {videos.map((video) => (
              <div key={video.wistiaId} className="mx-auto w-full max-w-md">
                <WistiaVideo video={video} />
              </div>
            ))}
          </div>
        )}
        {note && <p className="mt-3 text-[14px] text-slate-500 max-w-md mx-auto">{note}</p>}
        {items.length > 0 && (
          <ul className="mt-6 grid grid-cols-2 md:grid-cols-3 gap-3 text-left">
            {items.map((item) => {
              const label = item.real ? 'Our work' : 'Example';
              return (
                <li key={item.url} className="rounded-2xl overflow-hidden bg-white ring-1 ring-slate-200">
                  <figure>
                    <div className="relative aspect-square bg-slate-200">
                      {item.media === 'video' ? (
                        <video
                          src={item.url}
                          className="w-full h-full object-cover"
                          muted
                          playsInline
                          loop
                          controls
                          preload="metadata"
                          aria-label={`${label}: ${item.caption}`}
                        />
                      ) : (
                        <img
                          src={item.url}
                          alt={`${label}: ${item.caption}`}
                          className="w-full h-full object-cover"
                          loading="lazy"
                          decoding="async"
                        />
                      )}
                      <span className="absolute top-2 left-2 rounded-full bg-slate-900/75 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                        {label}
                      </span>
                    </div>
                    <figcaption className="px-3 py-2 text-[12.5px] font-medium text-slate-700 leading-snug">
                      {item.caption}
                    </figcaption>
                  </figure>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SectionWrapper>
  );
}

/** What Handy does on every job, in the old comparison table. Nothing is claimed of anyone else. */
const COMMITMENTS = [
  'Fixed price',
  'Extra work only with your yes',
  'Photos before the balance',
  'Proper invoice',
  'One number for the whole job',
  GUARANTEE_WORDS,
];

/** "Everything a handyman should be": the old `HassleComparisonCard` section, with Handy's column only. */
export function Compare() {
  return (
    <SectionWrapper className="bg-white" aria-labelledby="compare-heading">
      <div className="max-w-2xl md:max-w-3xl mx-auto w-full">
        <div className="text-center mb-8">
          <h2
            id="compare-heading"
            className="text-3xl md:text-4xl lg:text-5xl font-extrabold text-slate-900 leading-[1.1] tracking-tight"
          >
            Everything a handyman <span className="text-[#5a8209]">should be</span>, and usually isn’t.
          </h2>
        </div>
        <div className="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden">
          <div className="p-4 sm:p-6">
            <div className="relative">
              <div
                className="pointer-events-none absolute inset-y-0 right-0 w-16 rounded-xl bg-gradient-to-b from-[#7DB00E] to-[#6a9a0c] shadow-lg shadow-[#7DB00E]/25"
                aria-hidden="true"
              />
              <table className="relative w-full">
                <thead>
                  <tr>
                    <th scope="col" className="text-left">
                      <span className="sr-only">What you get</span>
                    </th>
                    <th
                      scope="col"
                      className="w-16 py-2.5 text-center text-[11px] font-bold uppercase tracking-wide text-white"
                    >
                      Us
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {COMMITMENTS.map((item) => (
                    <tr key={item}>
                      <td className="py-3 pr-3 text-left text-sm font-semibold text-slate-800 leading-tight">
                        {item}
                      </td>
                      <td className="w-16 py-3" aria-label="Yes">
                        <span className="mx-auto w-5 h-5 rounded-full bg-white flex items-center justify-center shadow-sm">
                          <Check className="w-3 h-3 text-[#5f8209]" strokeWidth={3.5} aria-hidden="true" />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <p className="text-center text-slate-600 mt-6 max-w-lg mx-auto font-medium">
          That’s what your price pays for, and{' '}
          <span className="text-slate-900 font-bold">if it’s not right, we come back and fix it free.</span>
        </p>
      </div>
    </SectionWrapper>
  );
}

/** The old compact footer, with the VAT position the invoice carries and the link to the privacy notice. */
export function Footer({ business }: { business: QuotePageView['business'] }) {
  return (
    <footer className="bg-slate-50 py-5 px-6 border-t border-slate-200 relative">
      <div className="max-w-lg mx-auto flex flex-col items-center gap-1 text-center">
        <p className="text-[11px] font-semibold text-slate-500">{business.name}</p>
        <p className="text-[10px] text-slate-400">
          {business.vatNumber
            ? `Prices include VAT. VAT registration ${business.vatNumber}.`
            : 'Not registered for VAT: there is none to add.'}
        </p>
        <p className="text-[10px] text-slate-400">
          &copy; {new Date().getFullYear()} {business.name}. All rights reserved.
        </p>
        <p className="text-[12px]">
          <PrivacyLink />
        </p>
      </div>
    </footer>
  );
}

/**
 * The old `PaidBookingHero`: the confirmation first on every reopen after paying. The date, the job
 * and what was paid and is left are the booking's own.
 */
export function calendarLink(view: QuotePageView, booking: NonNullable<QuotePageView['booking']>) {
  const days = [...booking.days].sort();
  if (!days.length || !booking.slot) return null;
  const escape = (value: string) =>
    value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');
  const end = new Date(`${days.at(-1)}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  const content = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Handy OS//Booking//EN',
    'BEGIN:VEVENT',
    `UID:${view.quote?.versionId ?? days[0]}@handy-os`,
    `DTSTAMP:${new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '')}`,
    `DTSTART;VALUE=DATE:${days[0]!.replaceAll('-', '')}`,
    `DTEND;VALUE=DATE:${end.toISOString().slice(0, 10).replaceAll('-', '')}`,
    `SUMMARY:${escape(view.jobTitle)}`,
    `DESCRIPTION:${escape(bookingLabel(days, booking.slot))}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(content)}`;
}

export function PaidHero({
  view,
  booking,
}: {
  view: QuotePageView;
  booking: NonNullable<QuotePageView['booking']>;
}) {
  const first = view.customerFirstName;
  const when = booking.slot && booking.days.length > 0 ? bookingLabel(booking.days, booking.slot) : null;
  const settled = booking.balancePence === 0;
  const calendar = calendarLink(view, booking);
  return (
    <motion.section
      aria-label="You're booked"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="bg-[#1D2D3D] rounded-3xl overflow-hidden shadow-2xl"
    >
      <div className="px-5 py-7 sm:px-8 sm:py-8 text-center">
        <div className="relative inline-flex items-center justify-center w-16 h-16 mx-auto mb-4">
          <div className="absolute inset-0 bg-[#7DB00E] rounded-full shadow-lg shadow-[#7DB00E]/30 ring-4 ring-[#7DB00E]/25" />
          <Check className="relative z-10 w-8 h-8 text-white" strokeWidth={3} aria-hidden="true" />
        </div>
        <p className="text-3xl sm:text-4xl font-black text-white mb-1.5">You're booked</p>
        <p className="text-white/70 text-[15px] leading-snug max-w-sm mx-auto">
          All confirmed{first ? `, ${first}` : ''}. Nothing more to do: we'll take it from here.
        </p>
        <div className="mt-5 bg-[#7DB00E] rounded-2xl px-5 py-4">
          <div className="flex items-center justify-center gap-2 text-white/85 text-xs font-semibold uppercase tracking-wide mb-0.5">
            <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
            Your job date
          </div>
          <div className="text-white text-2xl font-black leading-tight">
            {when ?? "We're confirming your date"}
          </div>
        </div>
        <div className="mt-4 flex flex-wrap justify-center gap-4 text-white underline">
          {calendar && (
            <a href={calendar} download="handy-booking.ics">
              Add to calendar
            </a>
          )}
          {view.business.phone && <a href={`tel:${view.business.phone}`}>Call us</a>}
          <a href="#cancellation-policy">Cancellation policy</a>
        </div>
        <div id="cancellation-policy" className="mt-4 text-sm text-white/70">
          Cancel free until 48 hours before your visit; after that, your deposit is kept. Reschedule free
          until 24 hours before your visit; after that, £15.
        </div>
        <p className="mt-4 text-white/60 text-sm leading-snug max-w-sm mx-auto line-clamp-2">
          {view.jobTitle}
        </p>
        <div className="mt-5 bg-white/[0.06] border border-white/10 rounded-2xl divide-y divide-white/10 text-left">
          <div className="flex items-center justify-between px-4 py-2.5">
            <span className="text-white/60 text-sm">Job total</span>
            <span className="text-white font-bold tabular-nums">
              {pounds(booking.paidPence + booking.balancePence)}
            </span>
          </div>
          <div className="flex items-center justify-between px-4 py-2.5">
            <span className="flex items-center gap-1.5 text-white/60 text-sm">
              <span className="w-4 h-4 rounded-full bg-[#7DB00E] flex items-center justify-center">
                <Check className="w-2.5 h-2.5 text-white" strokeWidth={3.5} aria-hidden="true" />
              </span>
              {settled ? 'Paid in full' : 'Deposit paid'}
            </span>
            <span className="text-[#a3d65f] font-bold tabular-nums">{pounds(booking.paidPence)}</span>
          </div>
          <div className="flex items-center justify-between px-4 py-2.5">
            <span className="text-white/60 text-sm">
              {settled ? 'Left to pay' : 'Balance due on completion'}
            </span>
            <span className={`font-bold tabular-nums ${settled ? 'text-[#a3d65f]' : 'text-white'}`}>
              {settled ? 'Nothing' : pounds(booking.balancePence)}
            </span>
          </div>
        </div>
      </div>
    </motion.section>
  );
}
