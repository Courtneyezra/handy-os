import { renderToString } from 'react-dom/server';
import type { LandingConfig } from './config';
import { LandingPage } from './landing-page';

export const renderLanding = (config: LandingConfig): string =>
  renderToString(<LandingPage config={config} />);
