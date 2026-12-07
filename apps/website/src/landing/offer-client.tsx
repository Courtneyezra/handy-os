import { hydrateRoot } from 'react-dom/client';
import type { OfferConfig } from './config';
import { LandlordOfferPage } from './offer-page';

const root = document.getElementById('landing');
const config = document.getElementById('landing-config');
if (root && config?.textContent)
  hydrateRoot(root, <LandlordOfferPage config={JSON.parse(config.textContent) as OfferConfig} />);
