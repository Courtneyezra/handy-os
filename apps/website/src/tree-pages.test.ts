/**
 * The tree surgeon pages (HAO-1716, parts tree-pages and publish-tree-pages): written at build time, listed and
 * indexable while the one switch in seo/rollout.ts is on; they state no price, rate or AI, and only claims that
 * hold a recorded value.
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
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '1 Example Street, Exampleton, NG1 1AA');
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

/** The hidden state the switch still gives when turned off. */
const withSwitch = async <T>(on: boolean, run: () => Promise<T>): Promise<T> => {
  const rollout = ROLLOUT as { TREE_PUBLISHED: boolean };
  const was = rollout.TREE_PUBLISHED;
  rollout.TREE_PUBLISHED = on;
  try {
    return await run();
  } finally {
    rollout.TREE_PUBLISHED = was;
  }
};

it('writes the landing page and a page for each of the 16 towns', async () => {
  const files = await built();
  const pages = treePages(files);

  expect(TREE_TOWNS).toHaveLength(16);
  expect(pages.map(([path]) => path).sort()).toEqual(
    [`${TREE_PATH}/index.html`, ...TREE_TOWNS.map((t) => `${TREE_PATH}/${t.slug}/index.html`)].sort(),
  );
  expect(String(files.get(`${TREE_PATH}/index.html`))).toContain(
    '<title>Tree Surgeon and Tree Removal in Nottingham</title>',
  );
});

it('publishes the pages: listed in the sitemap and llms.txt, and indexable once the site is', async () => {
  expect(ROLLOUT.TREE_PUBLISHED).toBe(true);
  useSiteConfig({ ...site(), indexable: true });
  try {
    const files = await built();
    const sitemap = String(files.get('sitemap.xml'));
    expect(sitemap).toContain('https://handy.example.invalid/tree-surgeon</loc>');
    for (const town of TREE_TOWNS)
      expect(sitemap).toContain(`https://handy.example.invalid/tree-surgeon/${town.slug}</loc>`);
    for (const name of ['llms.txt', 'llms-full.txt']) {
      const llms = String(files.get(name));
      expect(llms, name).toContain('https://handy.example.invalid/tree-surgeon');
    }
    for (const [path, html] of treePages(files))
      expect(html, path).toContain('<meta name="robots" content="index,follow">');
    expect(sitePagePaths()).toContain(`${TREE_PATH}/west-bridgford`);
    expect(audiencePages().map((p) => p.path)).toContain(TREE_PATH);
  } finally {
    useSiteConfig(null);
  }
});

const sectionAround = (html: string, marker: string): string => {
  const at = html.indexOf(marker);
  expect(at, `${marker} is on the page`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf('<section', at), html.indexOf('</section>', at));
};

it('links the tree page from the home page services block and the Nottingham landing page service list', async () => {
  const files = await built();
  const services = sectionAround(String(files.get('index.html')), '<h2>Services</h2>');
  expect(services).toContain('<a href="/tree-surgeon">Tree surgeon in Nottingham</a>');
  const list = sectionAround(String(files.get('nottingham/index.html')), 'trade services across');
  expect(list).toContain('href="/tree-surgeon"');
  expect(list.replace(/<!-- -->/g, '')).toContain('Tree surgeon in Nottingham');
  expect(String(files.get('derby/index.html'))).not.toContain('/tree-surgeon');
});

it('stays noindex and unlisted while the switch is off, even on an indexable site', async () => {
  useSiteConfig({ ...site(), indexable: true });
  try {
    await withSwitch(false, async () => {
      const files = await built();
      for (const [path, html] of treePages(files))
        expect(html, path).toContain('<meta name="robots" content="noindex,follow">');
      for (const name of ['sitemap.xml', 'llms.txt', 'llms-full.txt', 'index.html', 'nottingham/index.html'])
        expect(String(files.get(name)), name).not.toContain(TREE_PATH);
    });
  } finally {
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

it('makes no team, insurance or booking claim in any built tree output while the claims are empty', async () => {
  expect(TREE_CLAIMS).toEqual({ team: '', insurance: '' });
  const files = await built();
  const claim =
    /qualified|accredited|insured|certificate|taking bookings|who does the work|stand behind|vetted/i;
  // Raw HTML, so the FAQ structured data is read as well as the visible words.
  for (const [path, html] of treePages(files)) expect(html, path).not.toMatch(claim);
  const llmsFull = String(files.get('llms-full.txt'));
  const treeEntry = llmsFull.slice(
    llmsFull.indexOf('## Tree surgeon'),
    llmsFull.indexOf('\n## ', llmsFull.indexOf('## Tree surgeon') + 1),
  );
  expect(treeEntry).toContain('/tree-surgeon');
  expect(treeEntry).not.toMatch(claim);
  for (const name of ['llms.txt', 'llms-full.txt']) {
    const text = String(files.get(name));
    for (const label of ['Insurance', 'Guarantee', 'Team'])
      expect(text, name).toMatch(new RegExp(`- ${label}: .*handyman service information`));
  }
  const nottingham = sectionAround(String(files.get('nottingham/index.html')), 'trade services across');
  expect(nottingham).not.toContain('One trusted local team for the lot');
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
