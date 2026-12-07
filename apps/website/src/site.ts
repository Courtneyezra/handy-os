/** The whole website as files: each page, the sitemap, robots, llms files and the routing list. */
import { site } from './config';
import { BRAND_FACTS, whatsappUrl } from './facts';
import { RECRUITING_PAGES } from './content/recruiting';
import { VIDEO_PAGES } from './content/video';
import { cancellationPolicy } from './content/cancellation-policy';
import { businesses } from './content/businesses';
import { cleaning } from './content/cleaning';
import { propertyManagers } from './content/property-managers';
import { seasonalGuide } from './content/seasonal-guide';
import { renderCityLandings } from './pages/city-landing';
import { renderHome } from './pages/home';
import { renderLanding, type LandingPage } from './pages/landing';
import { landlordOfferForm } from './pages/landlord-offer';
import { renderNotFound } from './pages/not-found';
import { renderPrivacy } from './pages/privacy';
import { siteRoutes } from './routes';
import { content } from './seo/content';
import { renderLlmsFullTxt, renderLlmsTxt } from './seo/llms';
import { renderJobSuburb, renderServiceCity, renderSitemapXml } from './seo/render';
import { PUBLISHED_TRADES, ROLLOUT, isTradePublished } from './seo/rollout';

const LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#F5A623"/><path d="M10 8h3.6v6.2h4.8V8H22v16h-3.6v-6.6h-4.8V24H10z" fill="#1B2A4A"/></svg>';

/** Every file of the website, by its path under the web root. */
export async function buildSite(): Promise<Map<string, string | Uint8Array>> {
  const files = new Map<string, string | Uint8Array>();
  const page = (path: string, html: string): void => {
    files.set(path === '' ? 'index.html' : `${path}/index.html`, html);
  };

  page('', renderHome());
  page('privacy', renderPrivacy());
  for (const landing of [businesses, cleaning, seasonalGuide]) page(landing.path, renderLanding(landing));
  // The offer's form makes the landlord and texts their link. It is at its own address for referrals,
  // and the old address serves the same page, which names the new one as its canonical.
  const offer = (page: LandingPage): string =>
    renderLanding(page, {
      cta: { href: '#join', label: 'Join the plan' },
      afterHero: landlordOfferForm(),
      showcase: true,
      // A message goes to the AI desk, which knows nothing of the plan: joining is the form or a call.
      noWhatsApp: true,
      headerCta: '/#quote',
      signIn: true,
    });
  page(propertyManagers.path, offer(propertyManagers));
  page('property-managers', offer(propertyManagers));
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

  const landings = await renderCityLandings();
  for (const { path, html } of landings.pages) page(path, html);
  for (const [path, body] of landings.files) files.set(path, body);

  for (const city of content.listCities()) {
    if (!PUBLISHED_TRADES.has(city.slug)) continue;
    for (const service of content.listServices()) {
      page(
        `${city.slug}/${service.slug}`,
        renderServiceCity(city.slug, service.slug, { indexable: isTradePublished(city.slug, service.slug) })
          .html,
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
    `User-agent: *\n${site().indexable ? 'Allow: /' : 'Disallow: /'}\n\nSitemap: ${site().origin}/sitemap.xml\n`,
  );
  files.set('llms.txt', renderLlmsTxt(PUBLISHED_TRADES));
  files.set('llms-full.txt', renderLlmsFullTxt(PUBLISHED_TRADES));
  files.set('logo.svg', LOGO_SVG);
  files.set('404.html', renderNotFound());
  files.set('_routes.json', JSON.stringify(siteRoutes(), null, 2));
  return files;
}
