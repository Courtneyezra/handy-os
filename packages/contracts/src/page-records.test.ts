/**
 * Intent: HAO-1300's page-records part. A record is served at the address the code-built page of its
 * trade and place would have, so a record on a code page's path replaces it; the two kinds of page are
 * the only ones, and only a trade in a city can be a page test's service page.
 */
import { describe, expect, it } from 'vitest';
import { PageDraftFields, pageThinProblems, SEO_THIN_CONTENT } from './growth-drafts';
import { longPageDraft } from './testing';
import {
  pageBodyLinks,
  pageRecordPath,
  pageRecordTestable,
  pageTargetProblem,
  pageTradeSlug,
} from './page-path';
import { PublicPageRecord } from './page-records';

const fields = (patch: Record<string, unknown>) => ({ city: 'Nottingham', suburb: null, ...patch }) as never;

describe('where a page record is served', () => {
  it.each([
    ['a trade the code page names differently', { trade: 'guttering' }, '/nottingham/gutter-cleaning'],
    [
      'a trade in a suburb',
      { trade: 'painting', suburb: 'West Bridgford' },
      '/nottingham/painter-decorator/west-bridgford',
    ],
    ['a trade the code has no page for', { trade: 'lock_change' }, '/nottingham/lock-change'],
    [
      'a hyphenated suburb',
      { trade: 'plumbing', suburb: 'Radcliffe-on-Trent' },
      '/nottingham/plumbing/radcliffe-on-trent',
    ],
  ])('puts %s at its address', (_name, patch, path) => {
    const f = fields(patch);
    expect(pageRecordPath(f)).toBe(path);
    expect(PublicPageRecord.shape.path.safeParse(path).success).toBe(true);
  });

  it('knows the trades whose code page uses another word', () => {
    expect(pageTradeSlug('plastering')).toBe('plasterer');
    expect(pageTradeSlug('fencing')).toBe('fencing');
  });

  it('covers only a trade in a city with a page test', () => {
    expect(pageRecordTestable({ pageKind: 'trade_city' })).toBe(true);
    expect(pageRecordTestable({ pageKind: 'trade_suburb' })).toBe(false);
  });

  it.each([
    ['a city the website has no pages for', { city: 'Leicester', trade: 'plumbing' }, /Leicester/],
    ['a trade whose address cannot be written', { trade: '***' }, /address/],
    ['a suburb whose address cannot be written', { trade: 'plumbing', suburb: '!!!' }, /address/],
  ])(
    'refuses %s, so it is refused when saved, changed, approved and previewed alike',
    (_name, patch, words) => {
      expect(pageTargetProblem(fields(patch))).toMatch(words);
    },
  );

  it('accepts every city the website lists and a suburb with a hyphen', () => {
    expect(pageTargetProblem(fields({ trade: 'plumbing' }))).toBeNull();
    expect(pageTargetProblem(fields({ city: 'Derby', trade: 'tiling', suburb: 'Mickleover' }))).toBeNull();
    expect(pageTargetProblem(fields({ trade: 'plumbing', suburb: 'Radcliffe-on-Trent' }))).toBeNull();
  });

  it('allows no page kind but the two', () => {
    expect(PageDraftFields.shape.pageKind.safeParse('city_hub').success).toBe(false);
  });
});

describe('the working links a page body is promised', () => {
  const draft = (patch: Record<string, unknown> = {}) => {
    const made = longPageDraft(null, patch);
    if (made.kind !== 'page') throw new Error('a page draft');
    return made.fields;
  };

  it('are the city and the other services for a city page, and the same city-level pages for a suburb page, listed or not', () => {
    const city = pageBodyLinks(draft());
    expect(city[0]).toBe('/nottingham');
    expect(city).toContain('/nottingham/handyman');
    expect(city).not.toContain('/nottingham/plumbing');
    expect(new Set(city).size).toBe(city.length);
    const suburb = pageBodyLinks(draft({ pageKind: 'trade_suburb', suburb: 'Beeston' }));
    expect(suburb).toContain('/nottingham/handyman');
    expect(suburb).not.toContain('/nottingham/handyman/beeston');
    expect(suburb).toHaveLength(13);
  });

  it('are four or more for any page the website can draw, and none where it cannot, which is thin', () => {
    expect(new Set(pageBodyLinks(draft())).size).toBeGreaterThanOrEqual(SEO_THIN_CONTENT.minInternalLinks);
    expect(pageThinProblems(draft())).toEqual([]);
    const undrawable = draft({ city: 'Leicester' });
    expect(pageBodyLinks(undrawable)).toEqual([]);
    expect(pageThinProblems(undrawable).map((p) => p.message)).toContain(
      `the page links to 0 of the website's pages; it needs ${SEO_THIN_CONTENT.minInternalLinks}`,
    );
  });
});
