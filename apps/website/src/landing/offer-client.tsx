import { QRCodeSVG } from 'qrcode.react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import type { OfferConfig } from './config';
import { LandlordOfferPage } from './offer-page';

const root = document.getElementById('landing');
const config = document.getElementById('landing-config');
if (root && config?.textContent)
  hydrateRoot(root, <LandlordOfferPage config={JSON.parse(config.textContent) as OfferConfig} />);

// The join form's own script draws no pictures: it asks here for the code to scan.
const codes = new WeakMap<Element, Root>();
document.addEventListener('handy:qr', (event) => {
  const { element, url } = (event as CustomEvent<{ element: Element; url: string }>).detail;
  const code = codes.get(element) ?? createRoot(element);
  codes.set(element, code);
  code.render(<QRCodeSVG value={url} size={176} title="Scan to open WhatsApp" />);
});
