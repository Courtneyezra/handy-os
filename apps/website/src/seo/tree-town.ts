/**
 * The tree surgeon town pages, /tree-surgeon/<town>: drawn here, with the SEO pages' guard and JSON-LD,
 * in the landing page's look (Poppins, a slate hero, amber). Each names the council that keeps the town's
 * protected-tree records and how they are checked.
 */
import { analyticsFooter } from '../analytics';
import {
  commonQuestions,
  TREE_CLAIMS,
  TREE_DESCRIPTION,
  TREE_PATH,
  townRecordsLine,
  treeTown,
  treeWhatsAppText,
  type TreeTown,
} from '../content/tree-work';
import { site } from '../config';
import { BRAND_FACTS, whatsappUrl } from '../facts';
import { escapeHtml } from '../html';
import { type RenderResult, SEO_BRAND } from './contract';
import { renderHead } from './layout';
import { isThinContent, serviceLd } from './render';
import { ROLLOUT } from './rollout';
import { absUrl } from './site-pages';

export interface TreeTownPage extends RenderResult {
  /** The guard's reading of the page, so a test and the build see what the guard saw. */
  guard: ReturnType<typeof isThinContent>;
}

const SERVICES: { title: string; text: (place: string) => string }[] = [
  {
    title: 'Tree removal',
    text: (place) =>
      `Garden trees in ${place} taken down whole or in sections, close to houses, fences and sheds.`,
  },
  {
    title: 'Stump grinding',
    text: () => 'Stumps ground below the surface, chippings cleared or left as mulch.',
  },
  {
    title: 'Waste taken away',
    text: () => 'Branches, logs and chippings cleared the same day. Logs left for you if you want them.',
  },
  {
    title: 'Pruning and crown reduction',
    text: () => 'Thinned or cut back to let light in, to good-practice standards.',
  },
  { title: 'Hedge cutting', text: () => 'Trimmed or reduced in height, waste cleared.' },
];

const link = (href: string, label: string): string =>
  `<li><a href="${escapeHtml(href)}" class="inline-flex items-center rounded-full border border-slate-300 bg-white px-5 py-2.5 font-semibold text-slate-800 hover:border-amber-400 hover:bg-amber-50 transition-colors">${escapeHtml(label)}</a></li>`;

function body(town: TreeTown): { html: string; faqs: { q: string; a: string }[] } {
  const faqs = [town.question, ...commonQuestions(town.name, SEO_BRAND.name)];
  const wa = escapeHtml(whatsappUrl(treeWhatsAppText(town.name)));
  const tel = `tel:${BRAND_FACTS.phoneE164}`;
  const nearby = town.nearby.flatMap((slug) => {
    const near = treeTown(slug);
    return near ? [near] : [];
  });
  const buttons = (extra: string) =>
    `<div class="flex flex-col sm:flex-row gap-4 ${extra}"><a class="inline-flex items-center justify-center h-14 px-8 rounded-full bg-green-500 hover:bg-green-600 text-white font-bold text-lg" href="${wa}" target="_blank" rel="noopener noreferrer">WhatsApp a photo</a><a class="inline-flex items-center justify-center h-14 px-8 rounded-full bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold text-lg" href="${escapeHtml(tel)}">Call ${escapeHtml(BRAND_FACTS.phoneDisplay)}</a></div>`;
  const trust = ['Protection orders checked', 'Waste taken away', 'Fixed price before work']
    .concat(TREE_CLAIMS.team ? [TREE_CLAIMS.team] : [], TREE_CLAIMS.insurance ? [TREE_CLAIMS.insurance] : [])
    .map(
      (t) =>
        `<li class="flex items-center gap-2"><span class="text-amber-400" aria-hidden="true">&#10003;</span>${escapeHtml(t)}</li>`,
    )
    .join('');

  const html = `<section class="relative bg-slate-900 px-4 lg:px-8 py-14 lg:py-24 text-white overflow-hidden">
<div class="absolute top-0 right-0 w-1/2 h-full bg-amber-500/10 blur-[120px] rounded-full pointer-events-none"></div>
<div class="relative max-w-6xl mx-auto">
<p class="text-amber-400 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-4">${escapeHtml(town.postcode)} &middot; ${escapeHtml(town.council)}</p>
<h1 class="font-bold leading-[1.02] text-4xl md:text-6xl lg:text-7xl mb-6"><span class="block">Tree Surgeons</span><span class="block text-amber-400">in ${escapeHtml(town.name)}</span></h1>
<p class="text-xl text-slate-200 mb-8 max-w-2xl">Tree removal, stump grinding and waste taken away in ${escapeHtml(town.name)}. Send a photo and get a fixed price, after we check the tree isn’t protected.</p>
${buttons('mb-8')}
<ul class="flex flex-wrap gap-x-6 gap-y-2 text-white/80">${trust}</ul>
</div></section>
<section class="bg-white px-4 lg:px-8 py-14 lg:py-20"><div class="max-w-6xl mx-auto">
<h2 class="text-3xl md:text-4xl font-bold text-slate-900 mb-4">Protected trees in ${escapeHtml(town.name)}</h2>
<p class="text-lg text-slate-600 mb-4 max-w-3xl">${escapeHtml(town.local)}</p>
<p class="text-lg text-slate-600 mb-4 max-w-3xl">${escapeHtml(townRecordsLine(town))}</p>
<p class="text-lg text-slate-600 max-w-3xl">If consent is needed, we tell you before any work is booked. Cutting a protected tree without it is a criminal offence, and in a conservation area most tree work needs six weeks’ notice to the council. Active birds’ nests are protected too, so in nesting season we check the tree first.</p>
</div></section>
<section class="bg-slate-50 px-4 lg:px-8 py-14 lg:py-20"><div class="max-w-6xl mx-auto">
<h2 class="text-3xl md:text-4xl font-bold text-slate-900 mb-8">Tree work in ${escapeHtml(town.name)}</h2>
<div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">${SERVICES.map((s) => `<div class="rounded-3xl bg-white border border-slate-200 p-6 shadow-sm"><h3 class="font-bold text-slate-900 text-xl mb-2">${escapeHtml(s.title)}</h3><p class="text-slate-600">${escapeHtml(s.text(town.name))}</p></div>`).join('')}</div>
<p class="text-lg text-slate-600 mt-8 max-w-3xl">Every price is fixed for your tree and worked out from your photos. Send the whole tree with something beside it for scale, and tell us how we would get to it.</p>
</div></section>
<section class="bg-white px-4 lg:px-8 py-14 lg:py-20"><div class="max-w-3xl mx-auto">
<h2 class="text-3xl md:text-4xl font-bold text-slate-900 mb-8">Tree work in ${escapeHtml(town.name)}: questions</h2>
<div class="space-y-3">${faqs.map((f) => `<details class="rounded-2xl border border-slate-200 bg-slate-50 px-5 py-4"><summary class="cursor-pointer font-bold text-slate-900 text-lg">${escapeHtml(f.q)}</summary><p class="text-slate-600 mt-3">${escapeHtml(f.a)}</p></details>`).join('')}</div>
</div></section>
<section class="bg-slate-50 px-4 lg:px-8 py-14 lg:py-20"><div class="max-w-6xl mx-auto">
<h2 class="text-3xl md:text-4xl font-bold text-slate-900 mb-6">Also near ${escapeHtml(town.name)}</h2>
<ul class="flex flex-wrap gap-3">${nearby.map((n) => link(`/${TREE_PATH}/${n.slug}`, `Tree surgeon in ${n.name}`)).join('')}${link(`/${TREE_PATH}`, 'All Nottingham tree work')}${link(`/${TREE_PATH}#areas`, 'Every town we cover')}</ul>
</div></section>
<section class="relative overflow-hidden bg-slate-900 px-4 lg:px-8 py-16 lg:py-24 text-center text-white"><div class="relative max-w-3xl mx-auto">
<h2 class="text-3xl md:text-4xl font-bold mb-4">A fixed price for your ${escapeHtml(town.name)} tree</h2>
<p class="text-white/70 text-lg mb-8">Send a photo of the whole tree on WhatsApp.</p>
${buttons('justify-center')}
</div></section>`;
  return { html, faqs };
}

/** One town's page. `css` is the landing pages' stylesheet; the page is noindex,follow while the publish switch is off or the thin-content guard fails; the layout also keeps the whole site noindex while the site is not indexable. */
export function renderTreeTown(slug: string, css: string): TreeTownPage {
  const town = treeTown(slug);
  if (!town) throw new Error(`no tree page for ${slug}`);
  const { html: bodyHtml, faqs } = body(town);
  const guard = isThinContent(bodyHtml, faqs.length);
  const canonical = absUrl(`${TREE_PATH}/${town.slug}`);
  const title = `Tree Surgeon and Tree Removal in ${town.name}`;
  const description = `Tree removal, stump grinding and waste taken away in ${town.name}. We check ${town.council}’s records for protected trees, then send one fixed price.`;
  const { appOrigin } = site();
  const brand = escapeHtml(SEO_BRAND.name);
  const head = renderHead({
    title,
    metaDescription: description,
    canonicalUrl: canonical,
    noindex: guard.thin || !ROLLOUT.TREE_PUBLISHED,
    jsonLdBlocks: [
      serviceLd(`Tree surgeon in ${town.name}`, `${town.name}, ${town.council}`, TREE_DESCRIPTION),
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { name: SEO_BRAND.name, url: SEO_BRAND.url },
          { name: 'Tree surgeon', url: absUrl(TREE_PATH) },
          { name: town.name, url: canonical },
        ].map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, item: t.url })),
      },
    ],
    style: css,
  });
  const html = `<!doctype html>
<html lang="en-GB">
${head}
<body class="bg-slate-50 text-slate-900 font-medium">
<header class="sticky top-0 z-50 bg-slate-800 px-4 lg:px-8 py-3"><div class="max-w-7xl mx-auto flex items-center justify-between"><a href="/" class="text-white font-bold text-lg md:text-xl">${brand}</a><nav class="flex items-center gap-6"><a href="/${TREE_PATH}" class="text-white/80 hover:text-white">Tree surgeon</a><a href="tel:${escapeHtml(BRAND_FACTS.phoneE164)}" class="text-white border border-white/30 rounded-full px-4 py-2 hover:bg-white/10">${escapeHtml(BRAND_FACTS.phoneDisplay)}</a></nav></div></header>
<main>
${bodyHtml}
</main>
<footer class="bg-slate-800 text-white/40 text-sm text-center px-4 py-10 [&_a]:underline">
<p class="mb-2">&copy; ${new Date().getFullYear()} ${brand}. All rights reserved.</p>
<p><a href="/cancellation-policy">Cancellation &amp; Deposit Policy</a> &middot; <a href="/privacy">Privacy</a> &middot; <a href="${escapeHtml(appOrigin)}">Sign in</a></p>
${analyticsFooter()}
</footer>
</body>
</html>`;
  return {
    html,
    guard,
    thin: guard.thin,
    indexable: !guard.thin && ROLLOUT.TREE_PUBLISHED && site().indexable,
  };
}
