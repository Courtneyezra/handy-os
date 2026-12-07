/**
 * A landing page as data, and the one function that draws it. The words are in `content/`; a page
 * names the number and the brand with `{phone}`, `{whatsapp}` and `{brand}` tokens, which are
 * filled from the deployment's configuration when the page is written.
 */
import { site } from '../config';
import { BRAND_FACTS, whatsappUrl } from '../facts';
import { escapeHtml } from '../html';
import { cancellationTermsSlot, showcaseSlot } from './showcase';
import { renderLayout } from '../seo/layout';

export interface LandingSection {
  heading: string;
  lead?: string;
  paragraphs?: string[];
  /** Cards, each a short title and optionally a sentence. */
  items?: { title: string; text?: string }[];
  /** Numbered steps, each a short title and a sentence. */
  steps?: { title: string; text: string }[];
  /** Two columns side by side, as the old careers page set self-employment against the job. */
  compare?: { left: { title: string; points: string[] }; right: { title: string; points: string[] } };
  /** The band's colour, as on the old pages; alternating light and soft when left out. */
  tone?: 'light' | 'soft' | 'dark' | 'amber';
}

export interface LandingPage {
  /** The path without the leading slash, e.g. `landlords`. */
  path: string;
  title: string;
  description: string;
  eyebrow: string;
  h1: string;
  lede: string;
  sections: LandingSection[];
  faq?: { q: string; a: string }[];
  cta: { headline: string; sub: string };
}

/** Fill `{phone}`, `{whatsapp}` and `{brand}` from the deployment's configuration. */
export function fillTokens(text: string): string {
  return text
    .replace(/\{phone\}/g, BRAND_FACTS.phoneDisplay)
    .replace(/\{whatsapp\}/g, whatsappUrl())
    .replace(/\{brand\}/g, BRAND_FACTS.name);
}

const e = (text: string): string => escapeHtml(fillTokens(text));

function section(s: LandingSection, index: number): string {
  const tone = s.tone
    ? s.tone === 'light'
      ? ''
      : ` ${s.tone === 'soft' ? 'soft' : s.tone === 'dark' ? 'navy' : 'amberband'}`
    : index % 2 === 1
      ? ' soft'
      : '';
  const parts = [
    `<h2>${e(s.heading)}</h2>`,
    s.lead ? `<p class="section-lead">${e(s.lead)}</p>` : '',
    s.paragraphs?.length
      ? `<div class="prose">${s.paragraphs.map((p) => `<p>${e(p)}</p>`).join('')}</div>`
      : '',
    s.items?.length
      ? `<ul class="cards">${s.items
          .map(
            (i) =>
              `<li><span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg></span><span class="txt">${e(i.title)}${i.text ? `<span class="sub">${e(i.text)}</span>` : ''}</span></li>`,
          )
          .join('')}</ul>`
      : '',
    s.compare
      ? `<div class="compare">${(['left', 'right'] as const)
          .map(
            (side) =>
              `<div class="col ${side}"><h3>${e(s.compare![side].title)}</h3><ul>${s.compare![side].points.map((x) => `<li>${e(x)}</li>`).join('')}</ul></div>`,
          )
          .join('')}</div>`
      : '',
    s.steps?.length
      ? `<ol class="steps">${s.steps.map((st, n) => `<li><span class="n">${n + 1}</span><h3>${e(st.title)}</h3><p>${e(st.text)}</p></li>`).join('')}</ol>`
      : '',
  ];
  return `<section class="block${tone}"><div class="container">${parts.join('')}</div></section>`;
}

export interface LandingOptions {
  /** The main call to action; the quote form on the home page unless given. */
  cta?: { href: string; label: string };
  /** Adds a Sign in button to the hero, to the app's address. */
  signIn?: boolean;
  /** The WhatsApp message the hero and the floating button start. */
  whatsappText?: string;
  /** Where the header, footer and sticky quote buttons go, when not the page's call to action. */
  headerCta?: string;
  /** Puts the business's cancellation terms, read from the public showcase, under the hero. */
  cancellationTerms?: boolean;
  /** Markup placed straight after the hero, such as a join form with its script. */
  afterHero?: string;
  /** Puts the Google rating, reviews and the team's names and photos, read from the public showcase, before the closing call to action. */
  showcase?: boolean;
  /** Leaves out the hero's WhatsApp button, where a message to the desk is not what the page asks for. */
  noWhatsApp?: boolean;
}

export function renderLanding(page: LandingPage, opts: LandingOptions = {}): string {
  const cta0 = opts.cta ?? { href: '/#quote', label: 'Get a free quote' };
  const wa = whatsappUrl(opts.whatsappText ?? `Hi, I'd like a free quote: ${fillTokens(page.eyebrow)}`);
  // A page whose own call to action is a WhatsApp link or the phone number does not repeat it beside it.
  const ownCall = cta0.href.startsWith('tel:');
  const ownWhatsApp = cta0.href.startsWith('https://wa.me/');
  const hero = `<section class="hero"><div class="container hero-inner" style="padding:56px 20px 64px"><p class="eyebrow">${e(page.eyebrow)}</p><h1>${e(page.h1)}</h1><p class="lede">${e(page.lede)}</p><div class="hero-cta"><a class="btn btn-amber btn-arrow" href="${escapeHtml(cta0.href)}">${escapeHtml(cta0.label)}</a>${ownWhatsApp || ownCall || opts.noWhatsApp ? '' : `<a class="btn btn-wa" href="${escapeHtml(wa)}" target="_blank" rel="noopener">WhatsApp us</a>`}${ownCall ? '' : `<a class="btn" style="color:#fff;border:2px solid rgba(255,255,255,.4)" href="tel:${escapeHtml(BRAND_FACTS.phoneE164)}">Call ${escapeHtml(BRAND_FACTS.phoneDisplay)}</a>`}${opts.signIn ? `<a class="btn" style="color:#fff;border:2px solid rgba(255,255,255,.4)" href="${escapeHtml(site().appOrigin)}">Sign in to the app</a>` : ''}</div></div></section>`;
  const faq = page.faq?.length
    ? `<section class="block navy faqband"><div class="container"><h2>Questions</h2><div class="faq">${page.faq.map((f) => `<details class="qa"><summary>${e(f.q)}</summary><p>${e(f.a)}</p></details>`).join('')}</div></div></section>`
    : '';
  const cta = `<section class="block"><div class="container"><div class="cta"><div class="in"><h2>${e(page.cta.headline)}</h2><p>${e(page.cta.sub)}</p><a class="btn btn-amber btn-arrow" href="${escapeHtml(cta0.href)}">${escapeHtml(cta0.label)}</a></div></div></div></section>`;
  const origin = site().origin;
  const canonical = `${origin}/${page.path}`;
  const blocks: unknown[] = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: fillTokens(page.title),
      description: fillTokens(page.description),
      url: canonical,
      isPartOf: { '@type': 'WebSite', name: BRAND_FACTS.name, url: origin },
    },
  ];
  if (page.faq?.length) {
    blocks.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: page.faq.map((f) => ({
        '@type': 'Question',
        name: fillTokens(f.q),
        acceptedAnswer: { '@type': 'Answer', text: fillTokens(f.a) },
      })),
    });
  }
  return renderLayout({
    title: fillTokens(page.title),
    metaDescription: fillTokens(page.description),
    canonicalUrl: canonical,
    jsonLdBlocks: blocks,
    bodyHtml: [
      hero,
      opts.cancellationTerms ? cancellationTermsSlot() : '',
      opts.afterHero ?? '',
      ...page.sections.map(section),
      opts.showcase ? showcaseSlot() : '',
      faq,
      cta,
    ].join('\n'),
    ctaHref: opts.headerCta ?? cta0.href,
    ...(opts.whatsappText ? { waHref: wa } : {}),
  });
}
