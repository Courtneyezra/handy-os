import { useEffect, useRef } from 'react';
import {
  CalendarCheck,
  CheckCircle,
  Clock,
  Gift,
  ListChecks,
  MessageCircle,
  Shield,
  Snowflake,
  Users,
} from 'lucide-react';
import { PRICE_FIRST } from '../content/page-tests';
import { useCtaClick, useLanding, whatsappUrl } from './context';
import { LeadForm } from './lead-form';
import { AxaLogo, GoogleIcon, HERO_BUTTON, Stars, WhatsAppIcon, reviewSummary } from './parts';
import { ROSTER } from './roster';
import { startSnow } from './snow';

export function ReviewsBanner() {
  const { reviews } = useLanding().showcase;
  return (
    <div className="bg-amber-500 text-slate-900 py-1.5 px-4 flex items-center justify-center gap-x-2 font-bold">
      <GoogleIcon className="w-3.5 h-3.5" />
      {reviews && (
        <span className="flex items-center gap-0.5">
          <Stars
            filled={Math.round(reviews.rating)}
            empty="w-3 h-3"
            className="w-3 h-3 fill-slate-900 text-slate-900"
          />
        </span>
      )}
      <span className="text-xs md:text-sm">{reviews ? reviewSummary(reviews) : 'Google reviews'}</span>
    </div>
  );
}

function TrustRow() {
  return (
    <div className="flex flex-wrap items-center justify-center lg:justify-start gap-6 text-white/80">
      <div className="flex items-center gap-2">
        <Clock className="w-5 h-5 text-amber-400" />
        <span>Next-day service</span>
      </div>
      <div className="flex items-center gap-2">
        <MessageCircle className="w-5 h-5 text-amber-400" />
        <span>Quick response</span>
      </div>
      <div className="flex items-center gap-2">
        <Shield className="w-5 h-5 text-amber-400" />
        <span>Fully insured</span>
        <AxaLogo className="w-4 h-4 rounded-[2px]" />
      </div>
      <div className="flex items-center gap-2">
        <CheckCircle className="w-5 h-5 text-amber-400" />
        <span>DBS checked</span>
      </div>
    </div>
  );
}

/** Snow behind a hero's words and form: the canvas takes no pointer input and screen readers skip it. */
function Snow() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? startSnow(canvas.current) : undefined), []);
  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className="absolute inset-0 z-0 w-full h-full pointer-events-none"
    />
  );
}

export function Hero() {
  const { currentOffer } = useLanding();
  return currentOffer ? <OfferHero /> : <PlainHero />;
}

function PlainHero() {
  const { cityName, phoneE164, whatsappDigits, version } = useLanding();
  const priceFirst = version === 'price-first';
  const clicked = useCtaClick();
  return (
    <section
      id="hero"
      className="relative px-4 lg:px-8 py-12 lg:py-20 font-medium min-h-[600px] lg:min-h-[750px] flex items-center overflow-hidden"
    >
      <div className="max-w-7xl mx-auto relative z-10 w-full">
        <div className="grid lg:grid-cols-2 gap-12 items-center">
          <div className="text-center lg:text-left order-2 lg:order-1">
            <div className="inline-flex items-center gap-2.5 rounded-full mb-6 mx-auto lg:mx-0 w-fit pl-1.5 pr-4 py-1.5 bg-white/10 backdrop-blur-md border border-white/15 shadow-lg shadow-black/20">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-amber-400 text-slate-900 shrink-0">
                <Users className="w-4 h-4" strokeWidth={2.5} />
              </span>
              <span className="text-white font-semibold text-xs md:text-sm uppercase tracking-[0.16em]">
                Meet your handymen
              </span>
            </div>

            <div className="lg:hidden flex flex-col items-center mb-6">
              <div className="relative flex items-center -space-x-5">
                {ROSTER.slice(0, 4).map((person, i) => (
                  <div
                    key={person.name}
                    className={`w-20 h-20 rounded-full overflow-hidden border-[3px] shadow-lg relative animate-avatar-pop motion-reduce:animate-none ${i === 0 ? 'border-amber-400 shadow-amber-400/30' : 'border-slate-900'}`}
                    style={{ zIndex: 20 - i * 2, animationDelay: `${0.05 + i * 0.08}s` }}
                  >
                    <img
                      src={person.avatar}
                      alt={`${person.name}, your ${cityName} handyman`}
                      className="w-full h-full object-cover"
                    />
                  </div>
                ))}
                <span
                  className="absolute -bottom-0.5 left-16 w-4 h-4 rounded-full bg-green-500 border-2 border-slate-900 z-30 animate-avatar-live motion-reduce:animate-none"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-3 text-white/90 text-sm text-center">
                <span className="font-bold text-white">
                  {ROSTER.slice(0, 3)
                    .map((person) => person.name)
                    .join(', ')}
                </span>{' '}
                &amp; the local team
              </p>
            </div>

            <h1 className="font-bold leading-[0.95] mb-6 max-w-3xl mx-auto lg:mx-0">
              <span className="block text-5xl md:text-6xl lg:text-7xl xl:text-8xl text-white mb-2 drop-shadow-xl">
                {cityName}
              </span>
              <span className="block text-3xl md:text-4xl lg:text-5xl xl:text-6xl text-amber-400 mb-4 drop-shadow-lg">
                Local Handyman
              </span>
              <span className="block text-lg md:text-xl lg:text-2xl xl:text-3xl text-slate-200 font-medium drop-shadow-md">
                {priceFirst ? PRICE_FIRST.city.tagline : 'Trusted local pros • Next-day slots'}
              </span>
            </h1>

            {/* The hyphen in "fixed‑price" is a non-breaking one, so a phone never ends a line at "fixed-". */}
            <p className="text-xl text-slate-200 font-medium mb-10 max-w-xl mx-auto lg:mx-0 drop-shadow-md [text-wrap:balance]">
              {priceFirst
                ? PRICE_FIRST.city.lede(cityName)
                : `Your local ${cityName} handyman — call or WhatsApp for an instant fixed‑price quote`}
            </p>

            <div className="lg:hidden flex flex-col sm:flex-row gap-4 max-w-xl mx-auto mb-10 text-xl md:text-2xl">
              <a
                href={`tel:${phoneE164}`}
                onClick={() => clicked('hero_call')}
                className={`${HERO_BUTTON} flex-1 py-4 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full shadow-lg shadow-amber-400/20`}
              >
                Call Now
              </a>
              <a
                href={whatsappUrl(whatsappDigits)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => clicked('hero_whatsapp')}
                className={`${HERO_BUTTON} flex-1 py-4 bg-green-500 hover:bg-green-600 text-white font-bold rounded-full shadow-lg shadow-green-500/20`}
              >
                <WhatsAppIcon />
                WhatsApp Us
              </a>
            </div>

            <TrustRow />
          </div>

          <div className="order-1 lg:order-2 hidden lg:flex justify-end animate-enter-right">
            <LeadForm />
          </div>
        </div>
      </div>
    </section>
  );
}

/** The live offer in the landlord page's format: one big figure and a date, with the form kept beside it. */
function OfferHero() {
  const { cityName, phoneE164, whatsappDigits, currentOffer } = useLanding();
  const clicked = useCtaClick();
  if (!currentOffer) return null;
  const { eyebrow, figure, per, note, headline, lede, datePill, terms, whatsapp, snow } = currentOffer;
  return (
    <section
      id="hero"
      className="relative px-4 lg:px-8 py-10 lg:py-16 font-medium lg:min-h-[750px] flex items-center overflow-hidden"
    >
      {snow && <Snow />}
      <div className="max-w-7xl mx-auto relative z-10 w-full">
        <div className="grid lg:grid-cols-2 gap-12 items-center">
          <div className="text-center lg:text-left">
            <h1 className="text-white/90 font-bold text-lg md:text-xl mb-3 drop-shadow-md">
              Handyman in {cityName}
            </h1>
            <div className="inline-flex items-center gap-2.5 rounded-full mb-5 w-fit pl-1.5 pr-4 py-1.5 bg-white/10 backdrop-blur-md border border-white/15 shadow-lg shadow-black/20">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-amber-400 text-slate-900 shrink-0">
                {snow ? (
                  <Snowflake className="w-4 h-4" strokeWidth={2.5} />
                ) : (
                  <ListChecks className="w-4 h-4" strokeWidth={2.5} />
                )}
              </span>
              <span className="text-white font-semibold text-xs md:text-sm uppercase tracking-[0.16em]">
                {eyebrow}
              </span>
            </div>

            <p className="flex items-center justify-center lg:justify-start gap-3 md:gap-5 mb-5">
              <span className="text-[5.5rem] md:text-[8rem] lg:text-[9rem] font-extrabold leading-[0.8] tracking-tight text-amber-400 drop-shadow-xl">
                {figure}
              </span>
              <span className="text-left">
                <span className="block text-xl md:text-3xl font-bold text-white leading-tight max-w-[9ch]">
                  {per}
                </span>
                <span className="block mt-1.5 text-xs md:text-sm font-semibold uppercase tracking-[0.14em] text-slate-300">
                  {note}
                </span>
              </span>
            </p>

            <h2 className="text-3xl md:text-5xl font-bold text-white leading-[1.08] mb-4 drop-shadow-xl [text-wrap:balance]">
              {headline.split(/(?<=\.) /).map((sentence, i) => (
                <span key={sentence} className={i === 0 ? 'block' : 'block text-amber-400'}>
                  {sentence}
                </span>
              ))}
            </h2>
            <p className="text-lg md:text-xl text-slate-200 max-w-xl mx-auto lg:mx-0 mb-5 drop-shadow-md [text-wrap:balance]">
              {lede}
            </p>

            <p className="inline-flex items-center gap-2.5 rounded-full mb-6 w-fit pl-1.5 pr-4 py-1.5 bg-amber-400 text-slate-900 font-bold text-xs md:text-sm shadow-lg shadow-amber-400/25">
              <span className="flex items-center justify-center w-7 h-7 rounded-full bg-slate-900 text-amber-400 shrink-0">
                <CalendarCheck className="w-4 h-4" />
              </span>
              {datePill}
            </p>

            <div className="lg:hidden flex flex-col sm:flex-row gap-4 max-w-xl mx-auto mb-6 text-xl md:text-2xl">
              <a
                href={`tel:${phoneE164}`}
                onClick={() => clicked('hero_call')}
                className={`${HERO_BUTTON} flex-1 py-4 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full shadow-lg shadow-amber-400/20`}
              >
                Call Now
              </a>
              <a
                href={whatsappUrl(whatsappDigits, whatsapp)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => clicked('hero_whatsapp')}
                className={`${HERO_BUTTON} flex-1 py-4 bg-green-500 hover:bg-green-600 text-white font-bold rounded-full shadow-lg shadow-green-500/20`}
              >
                <WhatsAppIcon />
                WhatsApp Us
              </a>
            </div>

            <p className="flex items-start justify-center lg:justify-start gap-2 text-xs text-slate-400 max-w-xl mx-auto lg:mx-0 mb-6 text-left">
              <Gift className="w-4 h-4 text-amber-400 shrink-0 mt-px" />
              {terms}
            </p>

            <TrustRow />
          </div>

          <div className="hidden lg:flex justify-end animate-enter-right">
            <LeadForm />
          </div>
        </div>
      </div>
    </section>
  );
}
