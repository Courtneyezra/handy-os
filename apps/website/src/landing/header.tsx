import type { ReactNode } from 'react';
import { Phone } from 'lucide-react';
import { useCtaClick, useLanding, whatsappUrl } from './context';
import { GoogleIcon, HandLogo, Stars, WhatsAppIcon, rated, reviewSummary } from './parts';

const LINKS = [
  { href: '#services', label: 'Services' },
  { href: '#team', label: 'Our Team' },
  { href: '/landlords', label: 'Landlords' },
  { href: '/businesses', label: 'For Business' },
];

/**
 * The bar over a landing page. A page may name its own links, and its own button in place of the
 * WhatsApp one a phone is shown.
 */
export function LandingHeader({
  links = LINKS,
  action,
  unrated = '300+ homeowners served',
}: {
  links?: { href: string; label: string }[];
  action?: ReactNode;
  /** What the bar says before the public read gives a rating; a page whose plan has no such count says only that it has reviews. */
  unrated?: string;
}) {
  const { city, offer, tree, brandName, phoneE164, phoneDisplay, whatsappDigits, showcase } = useLanding();
  const clicked = useCtaClick();
  const cityPage = !tree && !offer;
  return (
    <header className="sticky top-0 z-50 bg-slate-800 px-4 lg:px-8 py-3">
      <div className="max-w-7xl mx-auto flex items-center justify-between">
        <a href={offer || tree ? '/' : `/${city}`} className="flex items-center gap-3">
          <HandLogo className="w-10 h-10 md:w-12 md:h-12" />
          <span className="text-white font-bold text-lg md:text-xl">{brandName}</span>
        </a>

        <div className="hidden md:flex items-center gap-8">
          <nav className="flex items-center gap-6">
            {links.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                className="text-white/80 hover:text-white transition-colors whitespace-nowrap"
              >
                {label}
              </a>
            ))}
          </nav>
          <div
            className={
              cityPage ? 'hidden xl:flex items-center gap-2 text-white' : 'flex items-center gap-2 text-white'
            }
          >
            {(!cityPage || showcase.reviews) && (
              <>
                <GoogleIcon className="w-5 h-5" />
                <div className="flex items-center gap-0.5">
                  <Stars
                    filled={cityPage && showcase.reviews ? Math.round(showcase.reviews.rating) : 5}
                    empty="w-4 h-4 text-slate-400"
                    className="w-4 h-4 fill-amber-400 text-amber-400"
                  />
                </div>
              </>
            )}
            <span className="text-sm font-medium">
              {cityPage
                ? showcase.reviews
                  ? reviewSummary(showcase.reviews)
                  : unrated
                : rated(showcase.reviews?.rating, unrated)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <a
            href={`tel:${phoneE164}`}
            onClick={() => clicked('header_call')}
            className="hidden lg:flex items-center gap-2 px-4 py-2 text-white border border-white/30 rounded-full hover:bg-white/10 transition-colors"
          >
            <Phone className="w-4 h-4" />
            <span>{phoneDisplay}</span>
          </a>
          {action ?? (
            <a
              href={whatsappUrl(whatsappDigits, `I'm interested in ${brandName}`)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => clicked('header_whatsapp')}
              aria-label="Chat on WhatsApp"
              className="flex lg:hidden items-center gap-2 px-4 py-2 bg-green-500 hover:bg-green-600 text-white font-semibold rounded-full transition-colors"
            >
              <WhatsAppIcon className="w-4 h-4" />
              <span className="hidden sm:inline">Chat Now</span>
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
