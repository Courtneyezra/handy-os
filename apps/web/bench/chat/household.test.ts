/**
 * The household pane (HAO-1855, part playground-property-flow, acceptance 1, 3 and 4): what the pane
 * offers the open party, and what it says of a repair that stopped.
 */
import { expect, it } from 'vitest';
import { frameSrc, renderHousehold, renderLinks, renderSteps } from './household';

it('signs a landlord in on their own pages only, and opens a sent link as it was sent', () => {
  expect(frameSrc('/my-homes/visits', 'landlord-447700900701')).toBe(
    '/my-homes/visits?as=landlord-447700900701',
  );
  expect(frameSrc('/quote/abc', null)).toBe('/quote/abc');
  const html = renderLinks({
    links: [{ kind: 'price', label: 'Open price page', sent: 'http://x/q/abc', page: '/quote/abc' }],
    as: 'landlord-447700900701',
    pages: [{ label: 'Homes', page: '/my-homes/homes' }],
  });
  expect(html).toContain('data-open="/quote/abc"');
  expect(html).toContain('data-open="/my-homes/homes?as=landlord-447700900701"');
  expect(renderLinks({ links: [], as: null, pages: [] })).toContain('Nothing has been sent');
});

const PLAN = [
  ['report', 'The tenant reports the fault'],
  ['days', 'The tenant gives their days'],
  ['price_sent', 'The price link reaches the landlord'],
] as const;

it('shows each step passed, the one that failed with why, and the rest waiting', () => {
  const html = renderSteps(
    [
      { id: 'report', label: '', ok: true, detail: 'Handy replied' },
      { id: 'days', label: '', ok: false, detail: 'nothing more was sent' },
    ],
    PLAN,
  );
  expect(html).toMatch(/class="ok" data-step="report"/);
  expect(html).toMatch(/class="failed" data-step="days".*Failed: nothing more was sent/);
  expect(html).toMatch(/class="waiting" data-step="price_sent"/);
});

it("writes a party's words as text, never as markup", () => {
  const html = renderHousehold([
    { at: '2026-12-04T10:00:00.000Z', kind: 'message', who: 'tenant', text: '<img src=x onerror=alert(1)>' },
  ]);
  expect(html).not.toContain('<img');
  expect(html).toContain('&lt;img');
});
