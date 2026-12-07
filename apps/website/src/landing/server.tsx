import { renderToString } from 'react-dom/server';
import type { LandingConfig, OfferConfig } from './config';
import { LandingPage } from './landing-page';
import { LandlordOfferPage } from './offer-page';

export const renderLanding = (config: LandingConfig): string =>
  renderToString(<LandingPage config={config} />);

export const renderOffer = (config: OfferConfig): string =>
  renderToString(<LandlordOfferPage config={config} />);
