import { useEffect } from 'react';
import { LazyMotion, domAnimation } from 'framer-motion';
import type { OfferConfig } from './config';
import { LandingContext, OFFER_TAGS, useShowcase, visitCounter } from './context';
import { GoogleReviewsSection } from './google-reviews';
import { LandingHeader } from './header';
import { ReviewsBanner } from './hero';
import heroImage from './images/hero.webp';
import {
  JoinLink,
  OfferDemo,
  OfferFacts,
  OfferGets,
  OfferHero,
  OfferQuestions,
  OfferSteps,
  OfferStickyBar,
  OfferTeam,
  OfferWork,
  useFoundingLine,
} from './offer-sections';
import { OfferStory } from './story';

/**
 * The landlord offer page, down to its questions. The join form and the footer are written after it
 * by the build (`pages/landlord-offer.ts`), outside what this script takes over.
 */
export function LandlordOfferPage({ config }: { config: OfferConfig }) {
  const showcase = useShowcase(config.showcasePath);
  const founding = useFoundingLine(config.offer);
  const { steps, faq, cta } = config.offer.content;

  useEffect(() => {
    visitCounter()?.register(OFFER_TAGS);
    visitCounter()?.capture('landing_view', OFFER_TAGS);
  }, []);

  return (
    <LandingContext.Provider value={{ ...config, showcase }}>
      <LazyMotion features={domAnimation}>
        <div className="bg-slate-50 text-slate-900 font-medium">
          <LandingHeader
            unrated="Google reviews"
            links={[
              { href: '#how', label: steps.heading },
              { href: '#faq', label: faq.heading },
            ]}
            action={
              <JoinLink
                source="header_join"
                className="flex items-center whitespace-nowrap px-4 py-2 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full transition-colors"
              >
                {cta.join}
              </JoinLink>
            }
          />
          <div className="relative bg-slate-900">
            <div className="absolute inset-0 z-0">
              <img src={heroImage} alt="" className="w-full h-full object-cover object-top" />
              <div className="absolute inset-0 bg-slate-900/80 backdrop-grayscale-[30%]" />
              <div className="absolute inset-0 bg-gradient-to-b from-transparent via-slate-900/60 to-slate-900" />
            </div>
            <div className="relative z-10">
              <ReviewsBanner />
              <OfferHero founding={founding} />
            </div>
          </div>
          <OfferStory />
          <OfferDemo />
          <OfferGets />
          <OfferFacts />
          <OfferSteps />
          <OfferTeam />
          <GoogleReviewsSection />
          <OfferWork />
          <OfferQuestions />
          <OfferStickyBar founding={founding} />
        </div>
      </LazyMotion>
    </LandingContext.Provider>
  );
}
