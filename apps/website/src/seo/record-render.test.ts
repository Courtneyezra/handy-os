/**
 * Intent: HAO-1300's page-records part. A page record is drawn in the layout of a code page with one
 * canonical address and no unfilled token; a trade in a suburb is indexable while a founder's preview is
 * not; a page too thin to rank, or in a city the website does not list, is not drawn; and the crawler
 * files list a record once.
 */
import {
  PAGE_CITY_SLUGS,
  PAGE_SERVICE_SLUGS,
  pageBodyLinks,
  pageRecordPath,
  SEO_THIN_CONTENT,
  type PageDraftFields,
} from '@handy-os/contracts';
import { longPageDraft } from '@handy-os/contracts/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useSiteConfig } from '../config';
import { SEO_CITIES } from './contract';
import { content } from './content';
import { isThinContent } from './render';
import { configureSite, crawlerFiles, readRecordsView, renderPageRecord } from './record-render';

const ENV = {
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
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
    expect(live).toContain('window.hsVisits={"key":"phc_invented"');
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

describe('the four-link guard on a page body', () => {
  const anchors = (hrefs: string[]) => hrefs.map((h) => `<a href="${h}">x</a>`).join(' ');
  const words = 'word '.repeat(400);

  it('counts different working destinations: a repeated or missing link leaves the body thin', () => {
    expect(isThinContent(`${words}${anchors(['/a', '/b', '/c', '/d'])}`, 3).thin).toBe(false);
    expect(isThinContent(`${words}${anchors(['/a', '/a', '/a', '/a', '/b'])}`, 3).thin).toBe(true);
    expect(isThinContent(`${words}${anchors(['/a', '/b', '/c'])}`, 3).thin).toBe(true);
  });

  it.each(PAGE_CITY_SLUGS.flatMap((city) => [[city, false] as const, [city, true] as const]))(
    'is met by every supported city: a record in %s (suburb page: %s) is drawn, not refused as thin',
    (city, inSuburb) => {
      const name = content.listCities().find((c) => c.slug === city)!.name;
      const suburb = content.getSuburbs(city)[0]!;
      const draft = fields(inSuburb ? suburb.name : null, { city: name });
      expect(renderPageRecord(draft)).not.toBeNull();
    },
  );
});

describe('the links the contracts promise a page body', () => {
  const cases = PAGE_CITY_SLUGS.flatMap((city) =>
    ['plumbing', 'handyman', 'painting'].flatMap((trade) => [
      [city, trade, false] as const,
      [city, trade, true] as const,
    ]),
  );
  const bodyHrefsOf = (html: string): string[] => {
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    return [...new Set(main.match(/href="\/[^"?#]*"/g) ?? [])].map((h) => h.slice(6, -1));
  };

  it('name the services the website has a page for, in the order it lists them', () => {
    expect(PAGE_SERVICE_SLUGS).toEqual(content.listServices().map((s) => s.slug));
  });

  it.each(cases)(
    'are among the links drawn in the body in %s for %s (suburb page: %s)',
    (city, trade, inSuburb) => {
      const name = content.listCities().find((c) => c.slug === city)!.name;
      const suburb = content.getSuburbs(city)[0]!;
      const draft = fields(inSuburb ? suburb.name : null, { city: name, trade });
      const drawn = bodyHrefsOf(renderPageRecord(draft)!.html);
      // A trade the code has a page for draws more links of its own; the contracts promise at least these.
      expect(drawn).toEqual(expect.arrayContaining(pageBodyLinks(draft)));
    },
  );

  describe('in the files the build writes', () => {
    let written: Set<string>;
    beforeAll(async () => {
      for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
      const { buildSite } = await import('../site');
      const files = await buildSite();
      vi.unstubAllEnvs();
      written = new Set(
        [...files.keys()]
          .filter((file) => file.endsWith('/index.html') && !file.startsWith('_'))
          .map((file) => `/${file.slice(0, -'/index.html'.length)}`),
      );
    }, 120_000);

    // Beeston is listed in the website's content; Newtonville is a covered suburb the content has no page for.
    it.each(PAGE_CITY_SLUGS.flatMap((city) => ['listed', 'unlisted'].map((kind) => [city, kind] as const)))(
      'every link of a suburb page in %s (%s suburb) leads to a page the build wrote, the same ones the page draws',
      (city, kind) => {
        const name = content.listCities().find((c) => c.slug === city)!.name;
        const listedName = content.getSuburbs(city)[0]!.name;
        const suburb = kind === 'listed' ? listedName : 'Newtonville';
        expect(content.getSuburbs(city).some((s) => s.name === suburb)).toBe(kind === 'listed');
        const draft = fields(suburb, { city: name, trade: 'handyman' });
        const links = pageBodyLinks(draft);
        for (const link of links) expect(written.has(link), link).toBe(true);
        expect(bodyHrefsOf(renderPageRecord(draft)!.html)).toEqual(expect.arrayContaining(links));
      },
    );

    it.each(cases.filter(([, , inSuburb]) => !inSuburb))(
      'every link of a city page in %s for %s (suburb page: %s) leads to a page the build wrote',
      (city, trade) => {
        const name = content.listCities().find((c) => c.slug === city)!.name;
        for (const link of pageBodyLinks(fields(null, { city: name, trade })))
          expect(written.has(link), link).toBe(true);
      },
    );
  });

  it('are too few for a page in a city the website has no pages for', () => {
    expect(pageBodyLinks(fields(null, { city: 'Atlantis' }))).toEqual([]);
  });
});

describe('the records the service accepts from the API', () => {
  const id = '00000000-0000-4000-8000-0000000000b1';
  const record = (suburb: string | null, patch: Record<string, unknown> = {}) => ({
    id,
    path: pageRecordPath(fields(suburb, patch)),
    fields: fields(suburb, patch),
  });
  const view = (published: unknown[]) => ({
    published,
    revisions: [],
    serviceTestStartedAt: null,
    serviceTest: null,
  });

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
      const staged = crawlerFiles([
        { fields: fields('Beeston') },
        { fields: fields(null, { trade: 'handyman' }) },
      ]);
      // All three files are the built ones: a page that is not indexed is listed in none of them.
      expect(staged).toEqual(crawlerFiles([]));
      expect(staged.sitemap).not.toContain('/nottingham/plumbing/beeston');
      expect(staged.llms).not.toContain('plumbing/beeston');
      expect(staged.llmsFull).not.toContain('plumbing/beeston');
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
    expect(renderPageRecord(fields('Beeston'))!.html).toContain('window.hsVisits={"key":"phc_invented"');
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
  const count = (text: string, part: string): number => text.split(part).length - 1;
  const base = 'https://site.example.invalid';
  const service = content.getService('handyman')!;
  const example = service.priceExamples![0]!;
  const takeover = { fields: fields(null, { trade: 'handyman', title: 'Handyman, the new way in {city}' }) };
  const suburb = { fields: fields('Beeston') };
  let built: ReturnType<typeof crawlerFiles>;
  beforeAll(() => {
    built = crawlerFiles([]);
  });

  it('list a record once in the sitemap and both AI files, a suburb record added and a code address taken over', () => {
    const files = crawlerFiles([suburb, { fields: fields('Beeston', { title: 'Second take' }) }, takeover]);
    for (const [name, text] of Object.entries(files)) {
      const at = name === 'sitemap' ? '/nottingham/plumbing/beeston</loc>' : '/nottingham/plumbing/beeston';
      expect(count(text, at), name).toBe(1);
    }
    expect(count(files.sitemap, '/nottingham/handyman</loc>')).toBe(1);
    expect(count(built.sitemap, '/nottingham/handyman</loc>')).toBe(1);
    expect(count(files.llms, `(${base}/nottingham/handyman)`)).toBe(1);
    expect(count(files.llmsFull, `URL: ${base}/nottingham/handyman\n`)).toBe(1);
    expect(count(files.llmsFull, `URL: ${base}/nottingham/plumbing/beeston\n`)).toBe(1);
  });

  it('put a record on a listed address in the place of the code entry, in both AI files', () => {
    const files = crawlerFiles([takeover]);
    expect(built.llms).toContain(`(${base}/nottingham/handyman)`);
    expect(files.llms).toContain('Handyman, the new way in Nottingham');
    expect(files.llms).not.toContain('## More pages');
    expect(files.llmsFull).toContain('### Handyman, the new way in Nottingham');
    const oldTitle = /\[([^\]]+)\]\(https:\/\/site\.example\.invalid\/nottingham\/handyman\)/.exec(
      built.llms,
    )![1]!;
    expect(files.llms).not.toContain(`[${oldTitle}]`);
    expect(files.llmsFull).not.toContain(`### ${oldTitle}`);
  });

  it('keep the code price examples and the universal questions of a taken-over service in the full file', () => {
    expect(built.llmsFull).toContain(example);
    const full = crawlerFiles([takeover]).llmsFull;
    const start = full.indexOf('### Handyman, the new way in Nottingham');
    expect(start).toBeGreaterThanOrEqual(0);
    // Only this page's own text: the next page's heading ends it.
    const page = full.slice(start, full.indexOf('\n### ', start + 5));
    expect(page).toContain(`Price: from ${service.priceFrom}`);
    expect(page).toContain(`Typical jobs: ${example}`);
    expect(page).toContain('Is the quote free, and is the price really fixed?');
    expect(page).toContain(takeover.fields.sections[0]!.heading);
  });

  it('are the built files exactly when no record is published', () => {
    expect(count(built.llms, '## More pages')).toBe(0);
    expect(built.sitemap).not.toContain('/nottingham/plumbing/beeston');
  });

  it('leave a record that cannot be drawn out of all three', () => {
    const thin = { fields: fields('Beeston', { sections: [], benefits: [] }) };
    const files = crawlerFiles([thin]);
    expect(files).toEqual(built);
  });
});
