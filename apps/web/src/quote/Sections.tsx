/**
 * The old contextual quote's page sections, around the price card, with their markup and classes
 * (handyservices-app `PersonalizedQuotePage`'s live contextual branch, `WhyNotCheaperSection`,
 * `ContractorProfile`, `ValueGuarantee`, `ValueSocialProof`, `HassleComparisonCard`).
 *
 * The page carries the skin of the handyman who accepted the job (ruling 45): his first name, and
 * his photo and introduction where the business has set them. With no handyman yet, it is the
 * business's own. Every claim is one Handy OS records: the cover is the insurance the business
 * set, the guarantee is the 12-month put-right, and the rating is the business's, said as its own.
 * The old page's stock photos, hardcoded insurer, default ratings and job counts, placeholder
 * reviews and testimonial video have no verified equivalent and are not shown.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { motion } from 'framer-motion';
import {
  BadgeCheck,
  CalendarDays,
  Check,
  Clock,
  MessageCircle,
  RotateCcw,
  ShieldCheck,
  Star,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { bookingLabel, durationLabel, pounds, whatsappLink } from './format';

/** Who fronts the quote: the accepting handyman's skin, or null for the business's own. */
export interface Skin {
  name: string;
  photoUrl: string | null;
  intro: string | null;
}

export function skinOf(view: QuotePageView): Skin | null {
  if (!view.handymanName) return null;
  return {
    name: view.skin?.name ?? view.handymanName,
    photoUrl: view.skin?.photoUrl ?? null,
    intro: view.skin?.intro ?? null,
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
}: {
  name: string;
  photoUrl: string | null;
  className: string;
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
          {name.charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );
}

/**
 * The old sticky contact header: a face, a name and the WhatsApp action, pinned to the top of every
 * screen. The face and name are the business's; the message goes to its number.
 */
export function StickyHeader({
  business,
  outline = false,
}: {
  business?: QuotePageView['business'];
  /** The Express page keeps its one filled button for Book: "Message us" is drawn in outline there. */
  outline?: boolean;
}) {
  const name = business?.name ?? 'Your quote';
  return (
    <header className="sticky top-0 z-50 w-full bg-[#0f172a]/95 backdrop-blur-md border-b border-white/10 shadow-lg">
      <div className="max-w-2xl md:max-w-3xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="relative shrink-0">
            <Face name={name} photoUrl={null} className="w-9 h-9 text-sm" />
            <span
              className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#7DB00E] ring-2 ring-[#0f172a]"
              aria-hidden="true"
            />
          </div>
          <div className="min-w-0 leading-tight">
            <p className="text-white text-sm font-bold leading-none truncate">{name}</p>
            {business?.whatsapp && (
              <p className="text-[11px] text-slate-400 leading-none mt-1 truncate">
                Connect with us for answers.
              </p>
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
 * quote. The words are the approved version's own; the photo slot behind them stays dark until
 * there is a classified image to put there.
 */
export function ValueHero({ view, children }: { view: QuotePageView; children?: ReactNode }) {
  const skin = skinOf(view);
  const headline = view.quote?.headline ?? view.jobTitle;
  return (
    <SectionWrapper className="relative overflow-hidden bg-slate-900 min-h-[68vh] lg:min-h-[82vh]">
      <div className="absolute inset-0 z-0 select-none" aria-hidden="true">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 70% 55% at 50% 42%, rgba(100,116,139,0.55) 0%, rgba(30,41,59,0.7) 55%, rgba(15,23,42,0.9) 100%)',
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-slate-900/70 via-transparent to-slate-900" />
      </div>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: [0.23, 1, 0.32, 1] }}
        viewport={{ once: true }}
        className="max-w-2xl lg:max-w-3xl z-10 relative"
      >
        <h1 className="text-5xl md:text-7xl lg:text-8xl font-extrabold tracking-tight mb-4 drop-shadow-sm text-white leading-tight">
          {view.customerFirstName ? `Hi ${view.customerFirstName},` : 'Hello,'}
        </h1>
        <p className="text-2xl lg:text-3xl font-bold text-white/90 italic mb-3 drop-shadow-sm">
          "{headline}"
        </p>
        {view.quote?.message && (
          <p className="text-base lg:text-lg text-slate-300 mb-4 max-w-xl mx-auto leading-relaxed">
            {view.quote.message}
          </p>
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

type Accountability = { icon: LucideIcon; title: string; sub: string };

/**
 * "A cheap handyman is a gamble.": the old price-objection section, straight after the price. Each
 * card says only what Handy records it does; the cover card is there only when the business has
 * set its insurance.
 */
export function WhyNotCheaper({ view }: { view: QuotePageView }) {
  const cover = view.trust?.insured ?? (view.trust?.insurance ? 'Insured' : null);
  const cards: Accountability[] = [
    {
      icon: RotateCcw,
      title: 'We come back free',
      sub: 'Not right? Tell us within 12 months and we put it right at no charge.',
    },
    ...(cover
      ? [
          {
            icon: ShieldCheck,
            title: 'You’re covered',
            sub: view.trust?.insurance ? `${cover}, with ${view.trust.insurance.insurer}.` : `${cover}.`,
          },
        ]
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
                <div className="w-12 h-12 rounded-full bg-[#7DB00E]/10 text-[#5a8a00] flex items-center justify-center mx-auto mb-3">
                  <Icon className="w-6 h-6" strokeWidth={2.4} aria-hidden="true" />
                </div>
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
 * the job. His photo and introduction are shown where the business has set them; the badges are its
 * own settings and the recorded guarantee. No rating, job count, gallery or review is invented.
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
  const badges = [view.trust?.identity, view.trust?.insured, '12-month guarantee'].filter(
    (badge): badge is string => Boolean(badge),
  );
  const profile = (
    <div className="w-full max-w-2xl md:max-w-3xl mx-auto">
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
          <div className="flex flex-wrap items-center gap-2 mt-4">
            {badges.map((badge) => (
              <span
                key={badge}
                className="inline-flex items-center gap-1.5 text-xs font-semibold rounded-full px-3 py-1.5 text-slate-200 bg-white/10"
              >
                <BadgeCheck className="w-3.5 h-3.5 text-[#7DB00E]" aria-hidden="true" /> {badge}
              </span>
            ))}
          </div>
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
export function BuyCheap() {
  return (
    <SectionWrapper className="bg-white" aria-labelledby="buy-twice-heading">
      <div className="max-w-2xl md:max-w-3xl mx-auto w-full py-8 md:py-14">
        <h2
          id="buy-twice-heading"
          className="text-3xl md:text-4xl lg:text-5xl font-extrabold text-slate-900 leading-[1.1] tracking-tight"
        >
          Buy cheap, buy twice.
        </h2>
        <p className="text-slate-500 mt-5 text-base md:text-lg max-w-xl mx-auto leading-relaxed">
          The wrong handyman turns a small job into a big bill. We do it once &mdash;{' '}
          <span className="text-slate-900 font-semibold">properly.</span>
        </p>
      </div>
    </SectionWrapper>
  );
}

/** The old `ValueGuarantee` band, in the words of the recorded guarantee. */
export function Guarantee({
  businessName,
  photoUrl = null,
}: {
  businessName: string;
  photoUrl?: string | null;
}) {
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
        className={`w-full ${photoUrl ? 'max-w-2xl md:max-w-6xl' : 'max-w-2xl md:max-w-3xl'}`}
      >
        <div className={photoUrl ? 'md:grid md:grid-cols-2 md:gap-14 md:items-center' : ''}>
          {/* The old band's image slot: the handyman's own photo where the business has set one. */}
          {photoUrl && (
            <div className="flex justify-center mb-10 md:mb-0">
              <div className="relative w-full aspect-video rounded-2xl overflow-hidden bg-slate-900 shadow-xl border-4 border-white/10 ring-1 ring-slate-900/10">
                <div className="absolute inset-0 bg-gradient-to-t from-[#1D2D3D] via-transparent to-transparent opacity-60 z-10" />
                <img src={photoUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
              </div>
            </div>
          )}
          <div className={photoUrl ? 'md:text-left' : ''}>
            <p className="text-[#7DB00E] text-xs font-bold uppercase tracking-[0.2em] mb-4">Our guarantee</p>
            <h2
              id="guarantee-heading"
              className="text-4xl md:text-5xl lg:text-6xl font-light mb-8 text-white"
            >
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
            <p
              className={`text-slate-300 text-base md:text-lg leading-relaxed max-w-xl ${photoUrl ? '' : 'mx-auto'}`}
            >
              If the work is not right, tell {businessName} within 12 months of the job. We review it and put
              it right at no charge, and any fix or return visit is recorded against your job. Your legal
              rights still apply.
            </p>
          </div>
        </div>
      </motion.div>
    </SectionWrapper>
  );
}

/**
 * Proof after the guarantee: the old `ValueSocialProof` header, with only the rating the business
 * has set, said as the business's. No review card, counter or video until there is a verified one.
 */
export function SocialProof({ view }: { view: QuotePageView }) {
  if (!view.trust?.rating) return null;
  return (
    <SectionWrapper className="bg-white text-slate-900 py-16 lg:py-24" aria-labelledby="proof-heading">
      <div className="max-w-2xl md:max-w-6xl w-full">
        <div className="text-center">
          <div className="flex items-center justify-center gap-1.5 mb-4 text-[13px] font-semibold uppercase tracking-wider text-slate-500">
            <Star className="w-4 h-4 fill-[#7DB00E] text-[#7DB00E]" aria-hidden="true" />
            <span className="text-[#1D2D3D]">{view.trust.rating}</span>
          </div>
          <h2
            id="proof-heading"
            className="text-4xl md:text-5xl lg:text-6xl font-bold text-[#1D2D3D] tracking-tight leading-[1.08] mb-4"
          >
            Trusted by your area <span className="text-[#7DB00E]">homeowners</span>
          </h2>
        </div>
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
  '12-month guarantee',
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
            Everything a handyman <span className="text-[#5a8209]">should be</span> — and usually isn’t.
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
          That’s what your price pays for — and{' '}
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
          All confirmed{first ? `, ${first}` : ''}. Nothing more to do — we'll take it from here.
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
