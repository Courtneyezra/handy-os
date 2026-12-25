import { renderToString } from 'react-dom/server';
import type { LandingConfig, OfferConfig } from './config';
import { LandingPage } from './landing-page';
import { LandlordOfferPage } from './offer-page';
import { TreeSurgeonPage } from './tree-page';

export const renderLanding = (config: LandingConfig): string =>
  renderToString(<LandingPage config={config} />);

export const renderOffer = (config: OfferConfig): string =>
  renderToString(<LandlordOfferPage config={config} />);

export const renderTree = (config: LandingConfig): string =>
  renderToString(<TreeSurgeonPage config={config} />);
