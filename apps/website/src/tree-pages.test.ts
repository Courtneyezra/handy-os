/**
 * The tree surgeon pages (HAO-1716, part tree-pages): written at build time and hidden until the one switch in
 * seo/rollout.ts is on; they state no price, rate or AI, and none of the claims the business cannot yet back.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { site, useSiteConfig } from './config';
import { TREE_CLAIMS, TREE_PATH, TREE_TOWNS, townRecordsLine } from './content/tree-work';
import { ROLLOUT } from './seo/rollout';
import { audiencePages, sitePagePaths } from './seo/site-pages';

beforeEach(() => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', '00000000-0000-4000-8000-0000000000aa');
});
afterEach(() => vi.unstubAllEnvs());

const built = async () => {
  const { buildSite } = await import('./site');
  return buildSite();
};
const treePages = (files: Map<string, string | Uint8Array>): [string, string][] =>
  [...files].filter(([path]) => path.startsWith(`${TREE_PATH}/`)).map(([path, body]) => [path, String(body)]);
/** What a visitor reads: the page without its scripts and styles. */
const visibleText = (html: string): string =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/\s+/g, ' ');

it('writes the landing page and a page for each of the 16 towns, all noindex,follow while the switch is off', async () => {
  const files = await built();
  const pages = treePages(files);

  expect(TREE_TOWNS).toHaveLength(16);
  expect(pages.map(([path]) => path).sort()).toEqual(
    [`${TREE_PATH}/index.html`, ...TREE_TOWNS.map((t) => `${TREE_PATH}/${t.slug}/index.html`)].sort(),
  );
  for (const [path, html] of pages)
    expect(html, path).toContain('<meta name="robots" content="noindex,follow">');
  expect(String(files.get(`${TREE_PATH}/index.html`))).toContain(
    '<title>Tree Surgeon and Tree Removal in Nottingham</title>',
  );
});

it('keeps the hidden pages out of the sitemap, llms.txt, llms-full.txt and the home page', async () => {
  const files = await built();
  for (const name of ['sitemap.xml', 'llms.txt', 'llms-full.txt', 'index.html'])
    expect(String(files.get(name)), name).not.toContain(TREE_PATH);
});

it('lists the pages once the switch is on, and lets a town page that clears the guard be indexed', async () => {
  const rollout = ROLLOUT as { TREE_PUBLISHED: boolean };
  rollout.TREE_PUBLISHED = true;
  useSiteConfig({ ...site(), indexable: true });
  try {
    const files = await built();
    const sitemap = String(files.get('sitemap.xml'));
    expect(sitemap).toContain('https://handy.example.invalid/tree-surgeon</loc>');
    for (const town of TREE_TOWNS)
      expect(sitemap).toContain(`https://handy.example.invalid/tree-surgeon/${town.slug}</loc>`);
    expect(String(files.get('llms.txt'))).toContain('/tree-surgeon');
    expect(String(files.get('index.html'))).toContain('href="/tree-surgeon"');
    for (const [path, html] of treePages(files))
      expect(html, path).toContain('<meta name="robots" content="index,follow">');
    expect(sitePagePaths()).toContain(`${TREE_PATH}/west-bridgford`);
    expect(audiencePages().map((p) => p.path)).toContain(TREE_PATH);
  } finally {
    rollout.TREE_PUBLISHED = false;
    useSiteConfig(null);
  }
});

it('states no pound figure, rate, AI, or claim the business cannot back yet, on any tree page', async () => {
  const pages = treePages(await built());
  expect(pages.length).toBe(17);
  for (const [path, html] of pages) {
    const text = visibleText(html);
    expect(text, path).not.toMatch(/£|\bhourly\b|\bper hour\b|\bday rate\b|\bfrom \d/i);
    expect(text, path).not.toMatch(/\bAI\b|\bartificial intelligence\b/);
    expect(text, path).not.toMatch(/\bguarantee|\bstorm\b|arb approved|2M insured/i);
  }
});

it('leaves the team and insurance claims off every page while their tokens are empty', async () => {
  expect(TREE_CLAIMS).toEqual({ team: '', insurance: '' });
  for (const [path, html] of treePages(await built()))
    expect(visibleText(html), path).not.toMatch(/qualified|accredited|insured|certificate/i);
});

it('gives each town page its council, how its records are checked, and enough content to clear the guard', async () => {
  const { landingBundle } = await import('./pages/city-landing');
  const { renderTreeTown } = await import('./seo/tree-town');
  const { SEO_THIN_CONTENT } = await import('./seo/contract');
  const { css } = await landingBundle();
  for (const town of TREE_TOWNS) {
    const page = renderTreeTown(town.slug, css);
    expect(page.guard.thin, town.slug).toBe(false);
    expect(page.guard.words, town.slug).toBeGreaterThanOrEqual(SEO_THIN_CONTENT.minVisibleWords);
    expect(page.guard.faqs, town.slug).toBeGreaterThanOrEqual(SEO_THIN_CONTENT.minFaqItems);
    expect(page.guard.links, town.slug).toBeGreaterThanOrEqual(SEO_THIN_CONTENT.minInternalLinks);
    const text = visibleText(page.html);
    expect(text, town.slug).toContain(town.council);
    expect(text, town.slug).toContain(townRecordsLine(town).replace(/’/g, '’'));
  }
});

it('marks the councils with an online map and the councils that answer on request, as the plan found them', () => {
  const records = (slug: string) => TREE_TOWNS.find((t) => t.slug === slug)?.records;
  for (const slug of ['arnold', 'carlton', 'mapperley', 'hucknall', 'wollaton', 'clifton', 'mansfield'])
    expect(records(slug), slug).toBe('map');
  for (const slug of [
    'west-bridgford',
    'bingham',
    'radcliffe-on-trent',
    'ruddington',
    'beeston',
    'stapleford',
    'derby',
  ])
    expect(records(slug), slug).toBe('request');
});

it('draws the landing page from the landing parts, with the form asking for the tree and marking it as tree work', async () => {
  const html = String((await built()).get(`${TREE_PATH}/index.html`));
  expect(html).toContain('Tree Surgeons');
  expect(html).toContain('Before anyone cuts');
  expect(html).toContain('Three steps to a cleared garden');
  expect(html).toContain('What needs doing? (e.g. take down a conifer by the fence, grind a stump)');
  expect(html).toContain('Tree%20work%3A%20here%20is%20a%20photo%20of%20the%20tree');
  expect(html).not.toMatch(/Meet your handymen|data-reel|Get a Fixed Price Quote/);
});
