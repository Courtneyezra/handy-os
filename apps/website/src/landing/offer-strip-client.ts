/**
 * The home page's offer: the strip under the headline, the form's offer key and the snow. The page is
 * written without a framework, so this script follows the public read the way the city pages do.
 */
import { type LiveOffer, isLive, readLiveOffer } from './offer';
import { startSnow } from './snow';

interface VisitCounter {
  capture(event: string, properties: Record<string, string>): void;
}

const counter = (): VisitCounter | undefined => (window as { posthog?: VisitCounter }).posthog;

const strip = document.getElementById('offer-strip');
const form = document.getElementById('quote');
const hero = document.querySelector<HTMLElement>('.hero');
let stopSnow: (() => void) | undefined;
let snowing: string | undefined;

function show(offer: LiveOffer | null): void {
  if (!strip) return;
  const link = strip.querySelector('a');
  const again = offer !== null && strip.dataset.offer === offer.key && !strip.hidden;
  strip.hidden = !offer;
  const wanted = offer?.snow ? offer.key : undefined;
  if (snowing !== wanted) {
    stopSnow?.();
    stopSnow = undefined;
    snowing = undefined;
  }
  if (!offer) {
    form?.removeAttribute('data-offer');
    delete strip.dataset.offer;
    return;
  }
  if (link) link.textContent = offer.strip;
  form?.setAttribute('data-offer', offer.key);
  strip.dataset.offer = offer.key;
  if (wanted && hero && snowing !== wanted) {
    snowing = wanted;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0';
    hero.prepend(canvas);
    const stop = startSnow(canvas);
    stopSnow = () => {
      stop();
      canvas.remove();
    };
  }
  if (!again) counter()?.capture('offer_view', { variant: 'home', offer: offer.key });
}

if (strip) {
  const built = strip.dataset.built ? (JSON.parse(strip.dataset.built) as LiveOffer) : null;
  show(built && isLive(built) ? built : null);
  strip.querySelector('a')?.addEventListener('click', () => {
    if (strip.dataset.offer)
      counter()?.capture('landing_cta_click', {
        variant: 'home',
        offer: strip.dataset.offer,
        source: 'offer_strip',
      });
  });
  fetch(strip.dataset.path ?? '', { headers: { accept: 'application/json' } })
    .then((reply) => (reply.ok ? (reply.json() as Promise<unknown>) : undefined))
    .then((answer) => {
      if (answer !== undefined) show(readLiveOffer(answer));
    })
    .catch(() => {
      // The page stands on the offer it was built with.
    });
}
