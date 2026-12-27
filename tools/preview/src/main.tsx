import '../../../apps/web/node_modules/@fontsource/poppins/latin-400.css';
import '../../../apps/web/node_modules/@fontsource/poppins/latin-500.css';
import '../../../apps/web/node_modules/@fontsource/poppins/latin-600.css';
import '../../../apps/web/node_modules/@fontsource/poppins/latin-700.css';
import '../../../apps/web/node_modules/@fontsource/poppins/latin-800.css';
import '../../../packages/ui/src/tokens.css';
import '../../../packages/ui/src/components.css';
import '../../../packages/ui/src/band.css';
import './host.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Host } from './Host';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Host />
  </StrictMode>,
);
