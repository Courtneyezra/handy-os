/**
 * Intent: HAO-1300's page-records part. A page record is drawn in the layout of a code page with one
 * canonical address and no unfilled token; a trade in a suburb is indexable while a founder's preview is
 * not; a page too thin to rank, or in a city the website does not list, is not drawn; and the crawler
 * files list a record once.
 */
import type { PageDraftFields } from '@handy-os/contracts';
import { longPageDraft } from '@handy-os/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useSiteConfig } from '../config';
import { configureSite, llmsWithRecords, renderPageRecord, sitemapWithRecords } from './record-render';

const ENV = {
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_INDEXABLE: 'true',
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

describe('a record that cannot be drawn', () => {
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
});
