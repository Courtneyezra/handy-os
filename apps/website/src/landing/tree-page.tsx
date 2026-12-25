import { useEffect } from 'react';
import { LazyMotion, domAnimation } from 'framer-motion';
import type { LandingConfig } from './config';
import { LandingContext, TREE_TAGS, useShowcase, visitCounter } from './context';
import { LandingHeader } from './header';
import { ReviewsBanner } from './hero';
import heroImage from './images/hero.webp';
import {
  TreeAreas,
  TreeBefore,
  TreeClosing,
  TreeHero,
  TreePhoneForm,
  TreeQuestions,
  TreeStickyBar,
  TreeSteps,
  TreeWork,
} from './tree-sections';

/** The tree surgeon page, down to its closing call. The footer is written after it by the build, outside what the script takes over. */
export function TreeSurgeonPage({ config }: { config: LandingConfig }) {
  const showcase = useShowcase(config.showcasePath);

  useEffect(() => {
    visitCounter()?.register(TREE_TAGS);
    visitCounter()?.capture('landing_view', TREE_TAGS);
  }, []);

  return (
    <LandingContext.Provider value={{ ...config, showcase }}>
      <LazyMotion features={domAnimation}>
        <div className="bg-slate-50 text-slate-900 font-medium">
          <LandingHeader
            unrated="Google reviews"
            links={[
              { href: '#before', label: 'Before we cut' },
              { href: '#services', label: 'Tree work' },
              { href: '#areas', label: 'Areas' },
              { href: '#faq', label: 'Questions' },
            ]}
          />
          <div className="relative bg-slate-900">
            <div className="absolute inset-0 z-0">
              <img src={heroImage} alt="" className="w-full h-full object-cover object-top" />
              <div className="absolute inset-0 bg-slate-900/80 backdrop-grayscale-[30%]" />
              <div className="absolute inset-0 bg-gradient-to-b from-transparent via-slate-900/60 to-slate-900" />
            </div>
            <div className="relative z-10">
              <ReviewsBanner />
              <TreeHero />
              <TreePhoneForm />
            </div>
          </div>
          <TreeBefore />
          <TreeSteps />
          <TreeWork />
          <TreeAreas />
          <TreeQuestions />
          <TreeClosing />
          <TreeStickyBar />
        </div>
      </LazyMotion>
    </LandingContext.Provider>
  );
}
