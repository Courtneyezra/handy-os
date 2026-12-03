import { hydrateRoot } from 'react-dom/client';
import type { LandingConfig } from './config';
import { LandingPage } from './landing-page';

const root = document.getElementById('landing');
const config = document.getElementById('landing-config');
if (root && config?.textContent)
  hydrateRoot(root, <LandingPage config={JSON.parse(config.textContent) as LandingConfig} />);
