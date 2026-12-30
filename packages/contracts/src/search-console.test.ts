/**
 * Intent: HAO-1300's growth-search-console part keeps Google's figures by page and query with no personal
 * data. A recorded `searchAnalytics.query` answer parses into the rows kept: only the website's own pages,
 * no query that could be a person's number, address or postcode, each page and query once.
 */
import { describe, expect, it } from 'vitest';
import { parseSearchAnalytics, queryIsPersonal } from './search-console';

const SITE = 'https://www.handy.example.invalid';
const answer = (...rows: [string, string, number, number, number][]) => ({
  rows: rows.map(([path, query, clicks, impressions, position]) => ({
    keys: [`${SITE}${path}`, query],
    clicks,
    impressions,
    ctr: clicks / Math.max(1, impressions),
    position,
  })),
});

describe('parseSearchAnalytics', () => {
  it('keeps clicks, impressions and position by website page and query, most impressions first', () => {
    expect(
      parseSearchAnalytics(
        answer(
          ['/nottingham/painter-decorator', 'painter decorator nottingham', 14, 420, 4.24],
          ['/', 'painting nottingham', 2, 380, 11.6],
        ),
      ),
    ).toEqual([
      {
        page: 'nottingham/painter-decorator',
        query: 'painter decorator nottingham',
        clicks: 14,
        impressions: 420,
        position: 4.2,
      },
      { page: 'home', query: 'painting nottingham', clicks: 2, impressions: 380, position: 11.6 },
    ]);
  });

  it('drops a page the website does not serve, keeps a page without its query string, and merges two addresses of one page', () => {
    const rows = parseSearchAnalytics(
      answer(
        ['/blog/damp-walls', 'damp walls', 5, 300, 5.5],
        ['/nottingham/fencing?utm_source=x', 'fence panels', 1, 60, 7],
        ['/nottingham', 'Painting   Nottingham', 1, 120, 14],
        ['/nottingham/', 'painting nottingham', 0, 80, 9],
      ),
    );
    expect(rows).toEqual([
      // 120 impressions at 14 and 80 at 9 average to 12; the trailing-slash address is the same page.
      { page: 'nottingham', query: 'painting nottingham', clicks: 1, impressions: 200, position: 12 },
      { page: 'nottingham/fencing', query: 'fence panels', clicks: 1, impressions: 60, position: 7 },
    ]);
  });

  it('drops a query that reads as a phone number, an email address or a postcode', () => {
    expect(
      parseSearchAnalytics(
        answer(
          ['/nottingham', 'handyman 07700 900123', 1, 3, 1],
          ['/nottingham', 'plumber ng1 5ab', 0, 4, 8],
          ['/nottingham', 'fixit@example.invalid', 0, 2, 3],
          ['/nottingham', 'handyman nottingham', 1, 50, 3],
        ),
      ).map((row) => row.query),
    ).toEqual(['handyman nottingham']);
    expect(queryIsPersonal('boiler repair')).toBe(false);
    expect(queryIsPersonal('flat 2 12 high road')).toBe(false);
  });

  it('keeps no more than 500 rows, the most impressions', () => {
    const many = answer(
      ...Array.from({ length: 600 }, (_, i): [string, string, number, number, number] => [
        '/nottingham',
        `query ${i}`,
        0,
        i + 1,
        5,
      ]),
    );
    const rows = parseSearchAnalytics(many);
    expect(rows).toHaveLength(500);
    expect(rows[0]!.impressions).toBe(600);
    expect(rows.at(-1)!.impressions).toBe(101);
  });

  it('refuses an answer that is not Search Console’s shape, and reads an empty one as no rows', () => {
    expect(() => parseSearchAnalytics('<html>')).toThrow();
    expect(parseSearchAnalytics({})).toEqual([]);
  });
});
