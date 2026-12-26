/** The home page: the Nottingham and Derby handyman landing, with the enquiry form. */
import { websiteVersionToken, type WebsitePageVersion } from '@handy-os/contracts';
import { PRICE_FIRST } from '../content/page-tests';
import { site } from '../config';
import { BRAND_CITIES, BRAND_FACTS, brandSummary, whatsappUrl } from '../facts';
import { escapeHtml } from '../html';
import { content } from '../seo/content';
import { SEO_BRAND } from '../seo/contract';
import { renderLayout } from '../seo/layout';
import { localBusinessLd, serviceLd } from '../seo/render';
import { PUBLISHED_TRADES, ROLLOUT } from '../seo/rollout';
import { TREE_PATH } from '../content/tree-work';
import { audiencePages, cityPageTitle, launchedCityPages } from '../seo/site-pages';
import { formsScript } from '../forms';
import { type LiveOffer, offerPath } from '../landing/offer';
import { landingBundle } from './city-landing';
import { showcaseSlot } from './showcase';
import { enquiryForm } from './forms';

/**
 * The offer's one line under the headline, hidden unless an offer is live. The script keeps it true to
 * the public read; what the build wrote only stands until that answers.
 */
function offerStrip(built: LiveOffer | null): string {
  const data = built ? ` data-built="${escapeHtml(JSON.stringify(built))}"` : '';
  const text = built ? escapeHtml(built.strip) : '';
  return `<p class="offer-strip" id="offer-strip" data-path="${escapeHtml(offerPath(site().businessId))}"${data}${built ? '' : ' hidden'} style="margin:0 0 20px"><a href="#quote" style="display:inline-block;background:#f5a623;color:#1b2a4a;font-weight:700;border-radius:999px;padding:8px 16px;text-decoration:none">${text}</a></p>`;
}

/** `built` is the build's one offer snapshot: `null` writes the page with none, as the service sends it after the close. */
export async function renderHome(
  version: WebsitePageVersion | undefined,
  built: LiveOffer | null,
): Promise<string> {
  const { scriptPaths } = await landingBundle();
  const wa = whatsappUrl();
  const tel = `tel:${BRAND_FACTS.phoneE164}`;
  const priceFirst = version === 'price-first';
  const cities = BRAND_CITIES.map((c) => c.name).join(' and ');
  const li = (s: string): string => `<li>${escapeHtml(s)}</li>`;
  const hero = `<section class="hero"><div class="container hero-inner" style="padding:56px 20px 64px;position:relative;z-index:1"><p class="eyebrow">${escapeHtml(cities)}</p><h1>${escapeHtml(priceFirst ? PRICE_FIRST.home.h1(cities) : `Local handyman and trades in ${cities}`)}</h1>${offerStrip(built)}<p class="lede">${escapeHtml(priceFirst ? PRICE_FIRST.home.lede : brandSummary())}</p><div class="hero-cta"><a class="btn btn-amber btn-arrow" href="#quote">Get a free quote</a><a class="btn btn-wa" href="${escapeHtml(wa)}" target="_blank" rel="noopener">WhatsApp us</a><a class="btn" style="color:#fff;border:2px solid rgba(255,255,255,.4)" href="${escapeHtml(tel)}">Call ${escapeHtml(BRAND_FACTS.phoneDisplay)}</a></div><ul class="trust-hero">${[SEO_BRAND.insured, BRAND_FACTS.vetting, BRAND_FACTS.guaranteeShort, 'Fixed quotes, no call-out charge'].map(li).join('')}<li data-review-figures hidden>&#9733; <span data-review-rating></span> from <a data-review-link rel="noopener" target="_blank"><span data-review-count></span> Google reviews</a></li></ul></div></section>`;
  const how = `<section class="block"><div class="container"><h2>How to get a quote</h2><ol class="steps">${BRAND_FACTS.quoteSteps.map((s, n) => `<li><span class="n">${n + 1}</span><p>${escapeHtml(s)}</p></li>`).join('')}</ol></div></section>`;
  const form = `<section class="block soft"><div class="container">${enquiryForm()}</div></section>`;
  const services = launchedCityPages(PUBLISHED_TRADES)
    .map(
      (cp) =>
        `<h3>${escapeHtml(cp.city.name)}, ${escapeHtml(cp.city.county)}</h3><ul class="linkgrid"><li><a href="/${escapeHtml(cp.hubPath)}">${escapeHtml(cityPageTitle(cp.city))}</a></li>${cp.services.map((sp) => `<li><a href="/${escapeHtml(sp.path)}">${escapeHtml(sp.service.label)} in ${escapeHtml(cp.city.name)}</a></li>`).join('')}${cp.city.slug === 'nottingham' && ROLLOUT.TREE_PUBLISHED ? `<li><a href="/${TREE_PATH}">Tree surgeon in ${escapeHtml(cp.city.name)}</a></li>` : ''}</ul>`,
    )
    .join('');
  const servicesBlock = `<section class="block"><div class="container"><h2>Services</h2>${services}</div></section>`;
  const audience = `<section class="block soft"><div class="container"><h2>Also for</h2><ul class="linkgrid">${audiencePages()
    .map((p) => `<li><a href="/${escapeHtml(p.path)}">${escapeHtml(p.title)}</a></li>`)
    .join('')}</ul></div></section>`;
  const where = `<section class="block"><div class="container prose"><h2>Where we work</h2><p>${escapeHtml(BRAND_CITIES.map((c) => `${c.name} and surrounding ${c.county} (${c.postcodeArea} postcodes)`).join('; '))}.</p></div></section>`;
  const city = content.getCity('nottingham')!;
  const origin = site().origin;
  const title = `${BRAND_FACTS.name}: Local Handyman in ${cities}`;
  return renderLayout({
    title,
    metaDescription: brandSummary(),
    canonicalUrl: `${origin}/`,
    jsonLdBlocks: [
      { '@context': 'https://schema.org', '@type': 'WebSite', name: BRAND_FACTS.name, url: origin },
      localBusinessLd(city),
      serviceLd(
        'Handyman',
        city.name,
        `Local handyman services in ${city.name}, ${city.county}: repairs, odd jobs, painting, gutters and home improvements by vetted, insured tradespeople.`,
      ),
    ],
    bodyHtml: [
      hero,
      how,
      form,
      showcaseSlot(),
      servicesBlock,
      audience,
      where,
      formsScript(),
      `<script src="${scriptPaths.strip}" defer></script>`,
    ].join('\n'),
    ctaHref: '#quote',
    pageVersion: version ? websiteVersionToken('home', version) : '',
  });
}
