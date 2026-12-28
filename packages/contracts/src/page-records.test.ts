/**
 * Intent: HAO-1300's page-records part. A record is served at the address the code-built page of its
 * trade and place would have, so a record on a code page's path replaces it; the two kinds of page are
 * the only ones, and only a trade in a city can be a page test's service page.
 */
import { describe, expect, it } from 'vitest';
import { PageDraftFields } from './growth-drafts';
import { pageRecordPath, pageRecordTestable, pageTradeSlug, PublicPageRecord } from './page-records';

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

  it('allows no page kind but the two', () => {
    expect(PageDraftFields.shape.pageKind.safeParse('city_hub').success).toBe(false);
  });
});
