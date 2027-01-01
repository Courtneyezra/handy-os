import { useEffect, useRef, useState } from 'react';
import { LazyMotion, domAnimation } from 'framer-motion';
import { ChatPopup } from './chat-popup';
import { CityServices } from './city-services';
import { ComparisonSection } from './comparison';
import type { LandingConfig } from './config';
import { LandingContext, landingTags, useLiveOffer, useShowcase, visitCounter } from './context';
import { GoogleReviewsSection } from './google-reviews';
import { LandingHeader } from './header';
import { Hero, ReviewsBanner } from './hero';
import {
  BeforeAfterSection,
  EmergencySection,
  FooterSection,
  OneVisitSection,
  ProblemsSection,
  ProcessSection,
  PromisesSection,
  ServicesSection,
  TeamSection,
} from './home-sections';
import heroImage from './images/hero.webp';
import { JOBS, JobsSection } from './jobs';
import { LocalTrustSection } from './local-trust';
import { ReelsSection } from './reels';
import { type Segment, SegmentSwitcher } from './segment-switcher';
import { StickyBar } from './sticky-bar';
import { BusinessTab, RentalsTab } from './trade-tabs';

function HomeTab({ city, cityName }: LandingConfig) {
  return (
    <>
      <TeamSection />
      <ReelsSection
        intro={
          city === 'nottingham'
            ? 'Real Nottingham jobs, filmed on the day. Tap for sound.'
            : 'Real jobs, filmed on the day. Tap for sound.'
        }
      />
      <ProblemsSection />
      <EmergencySection />
      <ProcessSection />
      <ComparisonSection segment="home" />
      <ServicesSection />
      <JobsSection
        place={cityName}
        jobs={JOBS[city]}
        photo="object-cover transition-transform duration-500 group-hover:scale-105"
      />
      <BeforeAfterSection />
      <PromisesSection />
      <OneVisitSection />
      <GoogleReviewsSection />
      <CityServices />
      <FooterSection />
    </>
  );
}

export function LandingPage({ config }: { config: LandingConfig }) {
  const { city } = config;
  const showcase = useShowcase(config.showcasePath);
  const currentOffer = useLiveOffer(config.liveOffer, config.offerPath);
  const [segment, setSegment] = useState<Segment>('home');
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    visitCounter()?.register(landingTags(city));
    visitCounter()?.capture('landing_view', landingTags(city));
  }, [city]);

  const offerKey = currentOffer?.key;
  useEffect(() => {
    if (offerKey) visitCounter()?.capture('offer_view', { ...landingTags(city), offer: offerKey });
  }, [city, offerKey]);

  const choose = (next: Segment): void => {
    setSegment(next);
    // After the chosen tab has been drawn: it replaces the element this scrolls to.
    setTimeout(() => content.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
  };

  return (
    <LandingContext.Provider value={{ ...config, showcase, currentOffer }}>
      <LazyMotion features={domAnimation}>
        <div className="min-h-screen bg-slate-50 text-slate-900 font-medium">
          <LandingHeader />
          <div className="relative bg-slate-900">
            <div className="absolute inset-0 z-0">
              <img
                src={heroImage}
                alt=""
                className="w-full h-[900px] object-cover object-[24%_top] lg:object-top"
              />
              <div className="absolute inset-0 h-[900px] bg-gradient-to-b from-slate-900/55 via-slate-900/80 to-slate-900 lg:from-slate-900/10 lg:via-slate-900/10" />
              <div className="absolute inset-0 hidden lg:block bg-[linear-gradient(90deg,rgba(15,23,42,0.96),rgba(15,23,42,0.8)_40%,transparent_57%)]" />
            </div>
            <div className="relative z-10">
              <ReviewsBanner />
              <Hero />
              <SegmentSwitcher active={segment} onChange={choose} />
              <LocalTrustSection />
            </div>
          </div>
          <div ref={content} key={segment} className="animate-enter-up scroll-mt-24">
            {segment === 'home' && <HomeTab {...config} />}
            {segment === 'rentals' && <RentalsTab />}
            {segment === 'business' && <BusinessTab />}
          </div>
          <StickyBar />
          <ChatPopup />
        </div>
      </LazyMotion>
    </LandingContext.Provider>
  );
}
