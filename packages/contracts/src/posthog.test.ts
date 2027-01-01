/**
 * Intent: HAO-2145's growth-posthog-read part keeps PostHog's counts by landing page, campaign and page-test
 * version with no visitor id and no personal value. The saved Endpoint's answer (columns and rows) parses
 * into the rows kept, and the rate of paid jobs per 100 visits is never divided by nothing.
 */
import { describe, expect, it } from 'vitest';
import { paidPer100Visits, parsePostHogEndpoint, postHogCampaignKey } from './posthog';

const COLUMNS = [
  'page_path',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'page_test_version',
  'visitors',
  'visits',
  'taps_whatsapp',
  'taps_call',
  'taps_form',
];

describe('parsePostHogEndpoint', () => {
  it('reads by column name, so a reordered or extra column (a visitor id) changes nothing and is never kept', () => {
    const rows = parsePostHogEndpoint({
      columns: ['distinct_id', 'visits', 'visitors', 'page_path'],
      results: [['ph-visitor-1', 30, 20, '/nottingham']],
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
        taps: { whatsapp: 0, call: 0, form: 0 },
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain('ph-visitor');
  });

  it('drops a page the website does not serve, strips a query string, and nulls a tag or version that is not the website’s', () => {
    const rows = parsePostHogEndpoint({
      columns: COLUMNS,
      results: [
        [
          '/derby/painter-decorator?email=jo@example.invalid',
          'Google',
          'cpc',
          'a b',
          'service-price-first',
          5,
          6,
          1,
          0,
          0,
        ],
        ['/some-other-page', null, null, null, null, 9, 9, 0, 0, 0],
        ['/', null, null, null, 'made-up', 'not a number', 1, 0, 0, 0],
      ],
    });
    expect(rows).toEqual([
      {
        page: 'derby/painter-decorator',
        source: 'google',
        medium: 'cpc',
        campaign: null,
        version: 'service-price-first',
        visitors: 5,
        visits: 6,
        taps: { whatsapp: 1, call: 0, form: 0 },
      },
    ]);
  });

  it('throws on an answer that is not the Endpoint’s shape, so a retry is tried', () => {
    expect(() => parsePostHogEndpoint({ detail: 'nope' })).toThrow();
    expect(() => parsePostHogEndpoint({ columns: ['visits'], results: [] })).toThrow(/page_path/);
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
