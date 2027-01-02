/**
 * Intent: HAO-2145's growth-posthog-read part keeps PostHog's counts by landing page, campaign and page-test
 * version with no visitor id and no personal value. The saved Endpoint's answer (columns and rows) parses
 * into the rows kept, and the rate of paid jobs per 100 visits is never divided by nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  paidPer100Visits,
  parsePostHogEndpoint,
  postHogCampaignKey,
  postHogCampaignTags,
  postHogPageKey,
  POSTHOG_MAX_ROWS,
  POSTHOG_MEDIUMS,
  POSTHOG_SOURCES,
} from './posthog';

const COLUMNS = [
  'page_path',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'page_test_version',
  'visitors',
  'visits',
];

describe('parsePostHogEndpoint', () => {
  it('reads by column name, so a reordered or extra column (a visitor id) changes nothing and is never kept', () => {
    const rows = parsePostHogEndpoint({
      columns: [...COLUMNS].reverse().concat('distinct_id'),
      results: [[30, 20, null, null, null, null, '/nottingham', 'ph-visitor-1']],
    });
    expect(rows).toEqual([
      {
        page: 'nottingham',
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 20,
        visits: 30,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain('ph-visitor');
  });

  it('strips a query string, keeps a page the website does not serve as visits with no page so the campaign totals stay whole, and nulls a version that is not a page test’s', () => {
    const rows = parsePostHogEndpoint({
      columns: COLUMNS,
      results: [
        [
          '/derby/painter-decorator?email=jo@example.invalid',
          'Google',
          'cpc',
          'painter-decorator-derby',
          'service-price-first',
          5,
          6,
        ],
        ['/some-other-page', null, null, null, null, 9, 9],
        ['/', null, null, null, 'made-up', 2, 1],
      ],
    });
    expect(rows).toEqual([
      {
        page: null,
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 9,
        visits: 9,
      },
      {
        page: 'derby/painter-decorator',
        source: 'google',
        medium: 'cpc',
        campaign: 'painter-decorator-derby',
        version: 'service-price-first',
        visitors: 5,
        visits: 6,
      },
      {
        page: 'home',
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 2,
        visits: 1,
      },
    ]);
  });

  it('keeps no value a visitor’s address could carry in a source, medium or campaign tag', () => {
    const rows = parsePostHogEndpoint({
      columns: COLUMNS,
      results: [
        ['/', 'jo-smith-07700900123', 'jo-at-example-invalid', 'call-me-on-01632960123', null, 3, 3],
        ['/', 'google', 'cpc', 'nottingham', null, 1, 1],
      ],
    });
    expect(rows.map((row) => [row.source, row.medium, row.campaign])).toEqual([
      [null, null, null],
      ['google', 'cpc', 'nottingham'],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/0770|example|01632/);
  });

  it('throws on an answer that is not the Endpoint’s shape or is missing any column, so nothing is kept', () => {
    expect(() => parsePostHogEndpoint({ detail: 'nope' })).toThrow();
    expect(() => parsePostHogEndpoint({ columns: ['visits'], results: [] })).toThrow(/page_path/);
    const without = COLUMNS.filter((name) => name !== 'visits');
    expect(() => parsePostHogEndpoint({ columns: without, results: [] })).toThrow(/visits/);
  });

  it('throws rather than keep figures it would have to skip or clip, since a rate over part of the visits is wrong', () => {
    expect(() =>
      parsePostHogEndpoint({ columns: COLUMNS, results: [['/', null, null, null, null, 'n/a', 1]] }),
    ).toThrow(/not a number/);
    const many = Array.from({ length: POSTHOG_MAX_ROWS + 1 }, (_, n) => [
      '/',
      null,
      null,
      null,
      null,
      n + 1,
      n + 1,
      0,
      0,
      0,
    ]);
    // A full answer (one more row than are kept) is the Endpoint's own LIMIT cutting rows off, so it fails
    // even when the rows would add up to one key; one row fewer is whole and is added together.
    expect(() => parsePostHogEndpoint({ columns: COLUMNS, results: many })).toThrow(/more rows/);
    expect(parsePostHogEndpoint({ columns: COLUMNS, results: many.slice(1) })).toHaveLength(1);
    // More keys than are kept: the read is refused whole, never clipped.
    const keys = ['/', '/nottingham', '/derby', '/derby/painter-decorator'].flatMap((path) =>
      POSTHOG_SOURCES.flatMap((source) =>
        POSTHOG_MEDIUMS.map((medium) => [path, source, medium, null, null, 1, 1]),
      ),
    );
    expect(keys.length).toBeGreaterThan(POSTHOG_MAX_ROWS);
    expect(() => parsePostHogEndpoint({ columns: COLUMNS, results: keys })).toThrow(/more rows/);
  });
});

describe('a visit whose landing page was untagged, then went on to a tagged page', () => {
  // Intent (HAO-2161): a session lands untagged, and its later tagged pageview is not its landing. The Endpoint
  // returns that visit as one untagged row, so the campaign's own row counts only visits that landed tagged.
  it('keeps the untagged landing and the tagged landing on one page as two rows, never one borrowing the other’s campaign', () => {
    const rows = parsePostHogEndpoint({
      columns: COLUMNS,
      results: [
        ['/nottingham/fencing', null, null, null, null, 3, 3],
        ['/nottingham/fencing', 'google', 'cpc', 'fencing-nottingham', null, 2, 2],
      ],
    });
    expect(rows).toEqual([
      expect.objectContaining({ page: 'nottingham/fencing', source: null, campaign: null, visits: 3 }),
      expect.objectContaining({
        page: 'nottingham/fencing',
        source: 'google',
        medium: 'cpc',
        campaign: 'fencing-nottingham',
        visits: 2,
      }),
    ]);
  });
});

describe('paid jobs per 100 visits', () => {
  it('is paid over visits times a hundred to one decimal, and null with no visits', () => {
    expect(paidPer100Visits(2, 400)).toBe(0.5);
    expect(paidPer100Visits(7, 300)).toBe(2.3);
    expect(paidPer100Visits(3, 0)).toBeNull();
  });

  it('names a campaign by source, medium and campaign, any missing part a dash', () => {
    expect(postHogCampaignKey({ source: 'google', medium: 'cpc', campaign: null })).toBe('google/cpc/-');
    expect(postHogCampaignKey({ source: null, medium: null, campaign: null })).toBeNull();
  });
});

describe('the keys a visit and a job meet on', () => {
  it('keys every page the website serves, a noindex one included: Derby has no launched tiler page but its visits keep the key', () => {
    expect(postHogPageKey('/nottingham/tiler')).toBe('nottingham/tiler');
    expect(postHogPageKey('/derby/tiler')).toBe('derby/tiler');
    expect(postHogPageKey('/derby/plasterer/mickleover')).toBe('derby/plasterer/mickleover');
    expect(postHogPageKey('/')).toBe('home');
    expect(postHogPageKey('/tree-surgeon/beeston')).toBe('tree-surgeon/beeston');
    expect(postHogPageKey('/made-up')).toBeNull();
  });

  it('keys a published page record by its path, and only while it is in the published set', () => {
    const published = new Set(['/nottingham/plumbing/beeston']);
    expect(postHogPageKey('/nottingham/plumbing/beeston', published)).toBe('nottingham/plumbing/beeston');
    expect(postHogPageKey('/nottingham/plumbing/beeston')).toBeNull();
    expect(postHogPageKey('/nottingham/plumbing/arnold', published)).toBeNull();
  });

  it('keeps the website’s own seo links and the paid Meta tags as sources and mediums', () => {
    expect(postHogCampaignTags({ source: 'seo', medium: 'organic', campaign: 'fencing-derby' })).toEqual({
      source: 'seo',
      medium: 'organic',
      campaign: 'fencing-derby',
    });
    expect(postHogCampaignTags({ source: 'meta', medium: 'paid', campaign: '07700900123' })).toEqual({
      source: 'meta',
      medium: 'paid',
      campaign: null,
    });
  });

  it('drops a source, medium or campaign the website’s links never carry, the same for a job as for a visit', () => {
    expect(
      postHogCampaignTags({
        source: 'jo-smith-07700900123',
        medium: 'cpc',
        campaign: 'call-me-on-01632960123',
      }),
    ).toEqual({ source: null, medium: 'cpc', campaign: null });
    expect(
      postHogCampaignTags({ source: ' Google ', medium: 'CPC', campaign: 'Painter-Decorator-Nottingham' }),
    ).toEqual({ source: 'google', medium: 'cpc', campaign: 'painter-decorator-nottingham' });
  });
});
