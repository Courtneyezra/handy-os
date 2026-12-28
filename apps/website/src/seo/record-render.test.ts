/**
 * Intent: HAO-1300's page-records part. A page record is drawn in the layout of a code page with one
 * canonical address and no unfilled token; a trade in a suburb is indexable while a founder's preview is
 * not; a page too thin to rank, or in a city the website does not list, is not drawn; and the crawler
 * files list a record once.
 */
import { PAGE_CITY_SLUGS, pageRecordPath, SEO_THIN_CONTENT, type PageDraftFields } from '@handy-os/contracts';
import { longPageDraft } from '@handy-os/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useSiteConfig } from '../config';
import { SEO_CITIES } from './contract';
import {
  configureSite,
  indexablePaths,
  llmsWithRecords,
  readRecordsView,
  renderPageRecord,
  sitemapWithRecords,
} from './record-render';

const ENV = {
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_INDEXABLE: 'true',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
};

const fields = (suburb: string | null, patch: Record<string, unknown> = {}): PageDraftFields => {
  const draft = longPageDraft(suburb, patch);
  if (draft.kind !== 'page') throw new Error('a page draft');
  return draft.fields;
};

beforeAll(() => configureSite(ENV));
afterAll(() => useSiteConfig(null));

describe('a drawn record', () => {
  it('has one canonical address, the facts filled in and a quote link for its page', () => {
    const page = renderPageRecord(fields('Beeston'))!;
    expect(page.path).toBe('/nottingham/plumbing/beeston');
    expect(page.html.match(/<link rel="canonical"/g)).toHaveLength(1);
    expect(page.html).toContain(
      '<link rel="canonical" href="https://site.example.invalid/nottingham/plumbing/beeston">',
    );
    expect(page.html).toContain('utm_campaign=plumbing-nottingham');
    expect(page.html).not.toMatch(/\{(insuredAmount|guarantee|service|place|city|brand)\}/);
    expect(page.html).toContain('<h1>Plumbing repairs in Beeston</h1>');
  });

  it('is indexable as a suburb page, and never as a founder’s preview', () => {
    expect(renderPageRecord(fields('Beeston'))!.indexable).toBe(true);
    const preview = renderPageRecord(fields('Beeston'), { preview: true })!;
    expect(preview.indexable).toBe(false);
    expect(preview.html).toContain('<meta name="robots" content="noindex,follow">');
  });

  it('opens a trade in a city with the fixed price only in version B, and tags it', () => {
    const standard = renderPageRecord(fields(null))!;
    expect(standard.html).toContain('<h1>Plumbing repairs in Nottingham</h1>');
    const b = renderPageRecord(fields(null), { version: 'price-first' })!;
    expect(b.html).toContain('a fixed price before you book');
    expect(b.html).toContain('content="service-price-first"');
    const own = renderPageRecord(fields(null, { title: 'Plumbers in {city}' }), {
      version: 'price-first',
      ownOpening: true,
    })!;
    expect(own.html).toContain('<h1>Plumbers in Nottingham</h1>');
    // A suburb has no page test, so a version never applies to it.
    expect(renderPageRecord(fields('Beeston'), { version: 'price-first' })!.html).not.toContain(
      'service-price-first',
    );
  });
});

describe('a founder’s preview', () => {
  it('counts no visit and carries no attribution script, where the live page counts and carries both', () => {
    const live = renderPageRecord(fields('Beeston'))!.html;
    expect(live).toContain('posthog.init("phc_invented"');
    const preview = renderPageRecord(fields('Beeston'), { preview: true })!.html;
    expect(preview).not.toContain('posthog');
    expect(preview).not.toContain('hs-touch');
  });
});

describe('the links on a record', () => {
  it.each([
    ['a trade in a city', null],
    ['a trade in a suburb', 'Beeston'],
  ])(
    'lead to at least as many different pages as the thin-content guard asks for, for %s',
    (_kind, suburb) => {
      const page = renderPageRecord(fields(suburb))!;
      const own = pageRecordPath(fields(suburb));
      const links = new Set(
        [...page.html.matchAll(/href="(\/[^"#?]*)"/g)]
          .map((m) => m[1]!)
          .filter((href) => href !== '/' && href !== own),
      );
      expect(links.size).toBeGreaterThanOrEqual(SEO_THIN_CONTENT.minInternalLinks);
    },
  );
});

describe('the records the service accepts from the API', () => {
  const id = '00000000-0000-4000-8000-0000000000b1';
  const record = (suburb: string | null, patch: Record<string, unknown> = {}) => ({
    id,
    path: pageRecordPath(fields(suburb, patch)),
    fields: fields(suburb, patch),
  });
  const view = (published: unknown[]) => ({ published, revisions: [], serviceTestStartedAt: null });

  it('takes a list whose every path is the one its fields make, once each', () => {
    expect(readRecordsView(view([record(null), record('Beeston')]))).not.toBeNull();
  });

  it('refuses a list with two records at one path, or one at a path its fields do not make', () => {
    expect(readRecordsView(view([record(null), record(null)]))).toBeNull();
    expect(readRecordsView(view([{ ...record(null), path: '/nottingham/handyman' }]))).toBeNull();
  });
});

describe('a record that cannot be drawn', () => {
  it('lists the cities the contract lists, so approval and the renderer agree on where a page can go', () => {
    expect([...PAGE_CITY_SLUGS].sort()).toEqual(SEO_CITIES.map((c) => c.slug).sort());
  });

  it('is not drawn when only punctuation or one repeated word fills it, or its address cannot be written', () => {
    // Everything the page says is one word, so its count is high and its depth nil.
    const base = fields('Beeston');
    const padded = (body: string) =>
      fields('Beeston', {
        intro: 'tap',
        benefits: base.benefits.map(() => 'tap'),
        faq: base.faq.map(() => ({ q: 'tap', a: 'tap' })),
        sections: [{ heading: 'tap', body }],
      });
    expect(renderPageRecord(padded('tap '.repeat(600)))).toBeNull();
    // Punctuation on its own is not a word, so it adds nothing to a page that is short without it.
    expect(
      renderPageRecord(fields('Beeston', { sections: [{ heading: 'Short', body: '- '.repeat(600) }] })),
    ).toBeNull();
    expect(renderPageRecord(fields('Beeston', { trade: '***' }))).toBeNull();
  });

  it('follows the deployment’s noindex setting, which a suburb record does not override', () => {
    configureSite({ ...ENV, WEBSITE_INDEXABLE: 'false' });
    try {
      expect(renderPageRecord(fields('Beeston'))!.indexable).toBe(false);
      expect(indexablePaths([{ fields: fields('Beeston') }])).toEqual([]);
    } finally {
      configureSite(ENV);
    }
  });

  it('counts no visit on staging, where PostHog is never loaded whatever key it was given', () => {
    configureSite({ ...ENV, WEBSITE_INDEXABLE: 'false' });
    try {
      expect(renderPageRecord(fields('Beeston'))!.html).not.toContain('posthog');
    } finally {
      configureSite(ENV);
    }
    expect(renderPageRecord(fields('Beeston'))!.html).toContain('posthog.init("phc_invented"');
  });

  it('is not drawn when its own words are thin, or its city is not one the website lists', () => {
    expect(
      renderPageRecord(fields('Beeston', { sections: [{ heading: 'Short', body: 'Brief.' }] })),
    ).toBeNull();
    expect(renderPageRecord(fields('Beeston', { faq: fields('Beeston').faq.slice(0, 2) }))).toBeNull();
    expect(renderPageRecord(fields('Beeston', { city: 'Atlantis' }))).toBeNull();
  });
});

describe('the crawler files', () => {
  const records = [{ fields: fields('Beeston') }, { fields: fields('Beeston', { title: 'Second take' }) }];
  const xml = '<urlset>\n    <url><loc>https://site.example.invalid/</loc></url>\n</urlset>';

  it('list a record once in the sitemap, and not again when the built one has it', () => {
    const merged = sitemapWithRecords(xml, records);
    expect(merged.match(/plumbing\/beeston/g)).toHaveLength(1);
    expect(sitemapWithRecords(merged, records)).toBe(merged);
  });

  it('add a record to llms.txt before its Optional section, and to the full file after its text', () => {
    const text = '# Handy\n\n## Services\n\n- one\n\n## Optional\n\n- extra\n';
    const short = llmsWithRecords(text, records, false);
    expect(short.indexOf('## More pages')).toBeGreaterThan(short.indexOf('## Services'));
    expect(short.indexOf('## More pages')).toBeLessThan(short.indexOf('## Optional'));
    expect(short.match(/nottingham\/plumbing\/beeston/g)).toHaveLength(1);
    const full = llmsWithRecords(text, records, true);
    expect(full.indexOf('## More pages')).toBeGreaterThan(full.indexOf('## Optional'));
    expect(full).toContain('URL: https://site.example.invalid/nottingham/plumbing/beeston');
  });

  it('replace the built entry of the same address, in both files, rather than list a second', () => {
    const url = 'https://site.example.invalid/nottingham/plumbing/beeston';
    const short = `# Handy\n\n## Services\n\n- [Old plumbing title](${url}): Old summary words.\n- [Other](https://site.example.invalid/x): kept.\n\n## Optional\n\n- extra\n`;
    const out = llmsWithRecords(short, records, false);
    expect(out).not.toContain('Old summary words');
    expect(out).toContain('kept.');
    expect(out.split(`(${url})`)).toHaveLength(2);
    const longText = `# Handy\n\n### Old plumbing title\n\nURL: ${url}\n\nOld full words.\n\n### Other\n\nURL: https://site.example.invalid/x\n\nKept words.\n`;
    const fullOut = llmsWithRecords(longText, records, true);
    expect(fullOut).not.toContain('Old full words');
    expect(fullOut).toContain('Kept words.');
    expect(fullOut.split(`URL: ${url}`)).toHaveLength(2);
  });
});
