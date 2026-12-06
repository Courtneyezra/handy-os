/**
 * The captain chose that a landlord's request to join the plan goes straight to Ben: the page's join
 * button rings the office, and no WhatsApp link carries the request to the AI desk.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', '00000000-0000-4000-8000-0000000000aa');
});
afterEach(() => vi.unstubAllEnvs());

it('sends a landlord who asks to join to a call to the office, not to WhatsApp', async () => {
  const { buildSite } = await import('./site');
  const { propertyManagers } = await import('./content/property-managers');
  const html = String((await buildSite()).get(`${propertyManagers.path}/index.html`));

  expect(html).toContain(
    '<a class="btn btn-amber btn-arrow" href="tel:+447700900123">Call +44 7700 900123 to join the plan</a>',
  );
  expect(html).not.toMatch(/wa\.me\/[^"]*join/i);
});
