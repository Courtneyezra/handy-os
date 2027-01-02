import { site } from '../config';
import { BRAND_FACTS } from '../facts';
import { renderLayout } from '../seo/layout';

export function renderNotFound(): string {
  return renderLayout({
    title: `Page not found | ${BRAND_FACTS.name}`,
    metaDescription: 'This page does not exist.',
    canonicalUrl: `${site().origin}/404`,
    noindex: true,
    bodyHtml: `<section class="block"><div class="container prose"><h1 style="color:var(--navy)">We could not find that page</h1><p>Try <a href="/">the home page</a>, or message us on WhatsApp.</p></div></section>`,
  });
}
