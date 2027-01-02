/** /privacy: what the website counts and how to stop it, and where the full privacy notice is. */
import { analyticsNote } from '../analytics';
import { site } from '../config';
import { BRAND_FACTS } from '../facts';
import { escapeHtml } from '../html';
import { renderLayout } from '../seo/layout';

export function renderPrivacy(): string {
  const { origin, appOrigin, posthogKey } = site();
  const counting = posthogKey
    ? `<h2 id="counting">Counting visits to this website</h2>
<p>${escapeHtml(BRAND_FACTS.name)} counts visits to this website with PostHog, a service that records which pages are opened and from which site a visitor arrived. We use it only to see which pages help people and which do not.</p>
<p>No cookie is used for counting. When a page is opened, PostHog receives your IP address and browser details from the connection and works out your approximate location from it; we send it the page's address, the site you came from and a random visit number that is kept only while your tab is open and renewed after 30 minutes of quiet or a day. Only this website is counted: our quote page and the other pages we send you links to count nothing. The counts are kept in PostHog's European cloud, in Frankfurt. It does not record your screen, and it is not used to show you advertising or to follow you to other sites.</p>
<p>You can stop it now: use the switch below, or turn on the Global Privacy Control or Do Not Track setting in your browser, and the website counts you no more. The switch sets a small cookie that remembers your choice.</p>
<div class="prose">${analyticsNote().replace('class="futil visit-note"', 'class="futil visit-note" style="opacity:1;font-size:16px"')}</div>`
    : '';
  const versions = `<h2>Comparing two versions of a page</h2>
<p>From time to time we show some visitors one wording of a page and the rest another, to learn which is clearer. While we do, a small cookie in your browser remembers which wording you were shown, so the page does not change between visits. It holds one word and nothing about you. If you send us a quote request, we note which wording the first page you saw had, so we can tell which one helped. Search engines, and browsers that send the Global Privacy Control or Do Not Track signal, are always shown the standard page and given no cookie.</p>`;
  const body = `<section class="block"><div class="container prose"><h1 style="color:var(--navy)">Privacy</h1>
<p>The full privacy notice, with who we are, what we keep about customers and how long, who we share it with and how to ask for your information to be corrected or removed, is at <a href="${escapeHtml(appOrigin)}/privacy">${escapeHtml(appOrigin.replace('https://', ''))}/privacy</a>.</p>
${counting}
${versions}
<h2>The form on this website</h2>
<p>What you type into the quote form goes to ${escapeHtml(BRAND_FACTS.name)}'s own system. We use it to reply to you, to do the work and to remind you about your quote, unless you tick the box on the form to say you do not want them.</p></div></section>`;
  return renderLayout({
    title: `Privacy | ${BRAND_FACTS.name}`,
    metaDescription: `How ${BRAND_FACTS.name}'s website counts visits, and where to read the full privacy notice.`,
    canonicalUrl: `${origin}/privacy`,
    bodyHtml: body,
  });
}
