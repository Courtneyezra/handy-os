/**
 * The tree surgeon landing page, /tree-surgeon, and a page for each town under it. The landing page is
 * drawn from the same components and build as /landlords, with its own sections
 * (`../landing/tree-sections.tsx`) and words (`../content/tree-work.ts`); the town pages are drawn by the
 * SEO renderer (`../seo/tree-town.ts`) from the same stylesheet. Both are written either way and are
 * noindex,follow until `ROLLOUT.TREE_PUBLISHED` is on.
 */
import { analyticsFooter } from '../analytics';
import { site } from '../config';
import {
  commonQuestions,
  TREE_DESCRIPTION,
  TREE_PATH,
  TREE_TITLE,
  TREE_TOWNS,
  treeWork,
} from '../content/tree-work';
import { escapeHtml, jsonLd } from '../html';
import type { LandingConfig } from '../landing/config';
import { renderHead } from '../seo/layout';
import { serviceLd } from '../seo/render';
import { ROLLOUT } from '../seo/rollout';
import { absUrl } from '../seo/site-pages';
import { renderTreeTown } from '../seo/tree-town';
import { landingBundle, sharedConfig } from './city-landing';

export async function renderTreeSurgeon(): Promise<{ landing: string; towns: Map<string, string> }> {
  const { css, scriptPaths, renderTree } = await landingBundle();
  const { appOrigin } = site();
  const config: LandingConfig = {
    ...sharedConfig(),
    city: 'nottingham',
    cityName: 'Nottingham',
    services: [],
    tree: treeWork,
  };
  const canonical = absUrl(TREE_PATH);
  const faqs = commonQuestions('Nottingham', config.brandName);
  const landing = `<!doctype html>
<html lang="en-GB">
${renderHead({
  title: TREE_TITLE,
  metaDescription: TREE_DESCRIPTION,
  canonicalUrl: canonical,
  noindex: !ROLLOUT.TREE_PUBLISHED,
  jsonLdBlocks: [
    serviceLd('Tree surgeon', 'Nottingham', TREE_DESCRIPTION),
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqs.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    },
  ],
  style: css,
})}
<body>
    <div id="landing">${renderTree(config)}</div>
    <footer class="bg-slate-800 text-white/40 text-sm text-center px-4 py-10 pb-40 lg:pb-10 [&_a]:underline [&_button]:underline">
            <p class="mb-2">&copy; ${config.year} ${escapeHtml(config.brandName)}. All rights reserved.</p>
            <p><a href="/cancellation-policy">Cancellation &amp; Deposit Policy</a> &middot; <a href="/privacy">Privacy</a> &middot; <a href="${escapeHtml(appOrigin)}">Sign in</a></p>
${analyticsFooter()}
    </footer>
    <script type="application/json" id="landing-config">${jsonLd(config)}</script>
    <script src="${scriptPaths.tree}" defer></script>
</body>
</html>`;
  const towns = new Map(TREE_TOWNS.map((t) => [t.slug, renderTreeTown(t.slug, css).html]));
  return { landing, towns };
}
