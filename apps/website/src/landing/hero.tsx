import { CheckCircle, Clock, MessageCircle, Shield, Users } from 'lucide-react';
import { useCtaClick, useLanding, whatsappUrl } from './context';
import { LeadForm } from './lead-form';
import { AxaLogo, GoogleIcon, HERO_BUTTON, Stars, WhatsAppIcon } from './parts';
import { ROSTER } from './roster';

export function ReviewsBanner() {
  const { reviews } = useLanding().showcase;
  return (
    <div className="bg-amber-500 text-slate-900 py-1.5 px-4 flex items-center justify-center gap-x-2 font-bold">
      <GoogleIcon className="w-3.5 h-3.5" />
      <span className="flex items-center gap-0.5">
        <Stars className="w-3 h-3 fill-slate-900 text-slate-900" />
      </span>
      <span className="text-xs md:text-sm whitespace-nowrap">
        {reviews ? `${reviews.rating.toFixed(1)} · ${reviews.count} Google reviews` : 'Google reviews'}
      </span>
    </div>
  );
}

export function Hero() {
  const { cityName, phoneE164, whatsappDigits } = useLanding();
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
                Trusted local pros • Next-day slots
              </span>
            </h1>

            {/* The hyphen in "fixed‑price" is a non-breaking one, so a phone never ends a line at "fixed-". */}
            <p className="text-xl text-slate-200 font-medium mb-10 max-w-xl mx-auto lg:mx-0 drop-shadow-md [text-wrap:balance]">
              Your local {cityName} handyman — call or WhatsApp for an instant fixed‑price quote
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
          </div>

          <div className="order-1 lg:order-2 hidden lg:flex justify-end animate-enter-right">
            <LeadForm />
          </div>
        </div>
      </div>
    </section>
  );
}
