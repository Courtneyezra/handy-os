/** The whole website as files: each page, the sitemap, robots, llms files and the routing list. */
import { useVisitsScript } from './analytics';
import { buildVisitsAsset } from './visits-asset';
import { site } from './config';
import { BRAND_FACTS, whatsappUrl } from './facts';
import { RECRUITING_PAGES } from './content/recruiting';
import { VIDEO_PAGES } from './content/video';
import { cancellationPolicy } from './content/cancellation-policy';
import { businesses } from './content/businesses';
import { cleaning } from './content/cleaning';
import { landlordOffer } from './content/property-managers';
import { seasonalGuide } from './content/seasonal-guide';
import { renderCityLandings } from './pages/city-landing';
import { renderHome } from './pages/home';
import { renderLanding } from './pages/landing';
import { renderLandlordOffer } from './pages/landlord-offer';
import { renderNotFound } from './pages/not-found';
import { renderPrivacy } from './pages/privacy';
import { renderTreeSurgeon } from './pages/tree-surgeon';
import { TREE_PATH } from './content/tree-work';
import { NO_OFFER_FOLDER, siteRoutes, VARIANTS_FOLDER } from './routes';
import { offerAtBuild } from './content/offer-at-build';
import type { WebsitePageTest } from '@handy-os/contracts';
import { content } from './seo/content';
import { renderLlmsFullTxt, renderLlmsTxt } from './seo/llms';
import { renderJobSuburb, renderServiceCity, renderSitemapXml } from './seo/render';
import { PUBLISHED_TRADES, ROLLOUT, isTradePublished } from './seo/rollout';

const LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#F5A623"/><path d="M10 8h3.6v6.2h4.8V8H22v16h-3.6v-6.6h-4.8V24H10z" fill="#1B2A4A"/></svg>';

/** Every file of the website, by its path under the web root. */
export async function buildSite(): Promise<Map<string, string | Uint8Array>> {
  const files = new Map<string, string | Uint8Array>();
  // Before any page is drawn: each page's head names the counting script by this address.
  const visits = await buildVisitsAsset();
  useVisitsScript(visits.path);
  files.set(visits.path.slice(1), visits.contents);
  const page = (path: string, html: string): void => {
    files.set(path === '' ? 'index.html' : `${path}/index.html`, html);
  };

  // A tested page is built twice. The standard page is the page at its address; the price-first page is
  // a file under `_v/`, which the web service sends in its place to a visitor it placed in a running test.
  const tested: Record<string, WebsitePageTest> = {};
  const variant = (test: WebsitePageTest, path: string, html: string): void => {
    tested[`/${path}`] = test;
    files.set(`${VARIANTS_FOLDER}/price-first/${path === '' ? 'index.html' : `${path}/index.html`}`, html);
  };

  // A page built while an offer is live is also written with no offer, which the web service sends once
  // the offer's advertised close has passed, so a page built during an offer never shows it after.
  const builtOffer = offerAtBuild();
  const noOfferPages: string[] = [];
  const noOffer = (version: 'standard' | 'price-first', path: string, html: string): void => {
    if (version === 'standard') noOfferPages.push(`/${path}`);
    files.set(
      `${VARIANTS_FOLDER}/${NO_OFFER_FOLDER}/${version}/${path === '' ? 'index.html' : `${path}/index.html`}`,
      html,
    );
  };

  page('', await renderHome(undefined, builtOffer));
  variant('home', '', await renderHome('price-first', builtOffer));
  if (builtOffer) {
    noOffer('standard', '', await renderHome(undefined, null));
    noOffer('price-first', '', await renderHome('price-first', null));
  }
  page('privacy', renderPrivacy());
  for (const landing of [businesses, cleaning, seasonalGuide]) page(landing.path, renderLanding(landing));
  page(landlordOffer.path, await renderLandlordOffer());
  const cancelText = 'Hi, I need to move or cancel my booking';
  page(
    cancellationPolicy.path,
    renderLanding(cancellationPolicy, {
      cancellationTerms: true,
      cta: { href: whatsappUrl(cancelText), label: 'Message us on WhatsApp' },
      whatsappText: cancelText,
      headerCta: '/#quote',
    }),
  );

  for (const recruiting of RECRUITING_PAGES)
    page(
      recruiting.path,
      renderLanding(recruiting, {
        cta: { href: `tel:${BRAND_FACTS.phoneE164}`, label: `Call ${BRAND_FACTS.phoneDisplay}` },
        whatsappText: 'Hi, I would like to know about working with you',
        headerCta: '/#quote',
        signIn: true,
      }),
    );
  for (const video of VIDEO_PAGES)
    page(
      video.path,
      renderLanding(video, {
        cta: { href: whatsappUrl(`Hi, here is my video: ${video.h1}`), label: 'Send it on WhatsApp' },
        whatsappText: `Hi, here is my video: ${video.h1}`,
      }),
    );

  // Written whether or not the tree pages are published: the switch in rollout.ts decides whether they are indexable and listed.
  const tree = await renderTreeSurgeon();
  page(TREE_PATH, tree.landing);
  for (const [slug, html] of tree.towns) page(`${TREE_PATH}/${slug}`, html);

  const landings = await renderCityLandings(builtOffer);
  for (const { path, html, priceFirst, noOffer: noOffer_ } of landings.pages) {
    page(path, html);
    variant('city', path, priceFirst);
    if (noOffer_) {
      noOffer('standard', path, noOffer_.html);
      noOffer('price-first', path, noOffer_.priceFirst);
    }
  }
  for (const [path, body] of landings.files) files.set(path, body);

  for (const city of content.listCities()) {
    if (!PUBLISHED_TRADES.has(city.slug)) continue;
    for (const service of content.listServices()) {
      const indexable = isTradePublished(city.slug, service.slug);
      page(`${city.slug}/${service.slug}`, renderServiceCity(city.slug, service.slug, { indexable }).html);
      variant(
        'service',
        `${city.slug}/${service.slug}`,
        renderServiceCity(city.slug, service.slug, { indexable, version: 'price-first' }).html,
      );
      for (const suburb of content.getSuburbs(city.slug))
        page(
          `${city.slug}/${service.slug}/${suburb.slug}`,
          renderJobSuburb(city.slug, service.slug, suburb.slug, { indexable: ROLLOUT.T3_INDEXABLE }).html,
        );
    }
  }

  files.set('sitemap.xml', renderSitemapXml(PUBLISHED_TRADES, { includeSuburbs: ROLLOUT.T3_INDEXABLE }));
  files.set(
    'robots.txt',
    `User-agent: *\n${site().indexable ? `Allow: /\nDisallow: /${VARIANTS_FOLDER}/` : 'Disallow: /'}\n\nSitemap: ${site().origin}/sitemap.xml\n`,
  );
  files.set('llms.txt', renderLlmsTxt(PUBLISHED_TRADES));
  files.set('llms-full.txt', renderLlmsFullTxt(PUBLISHED_TRADES));
  files.set('logo.svg', LOGO_SVG);
  files.set('404.html', renderNotFound());
  files.set(
    '_routes.json',
    JSON.stringify(
      siteRoutes(
        tested,
        builtOffer ? { endsAt: builtOffer.endsAt, folder: NO_OFFER_FOLDER, pages: noOfferPages } : undefined,
      ),
      null,
      2,
    ),
  );
  return files;
}
