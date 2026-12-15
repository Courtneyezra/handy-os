// @vitest-environment jsdom
/**
 * The landlord page's form as it runs in a browser. The intent is piece 3 of the approved landlord
 * plan (HAO-895): "The landlord page reads a from tag in its address ... and the form sends it", and
 * "The website's visit counting, on the live site only, counts landlord page views and form sends by
 * tag". PostHog is stood in for: the live site is the only one given a key to load it.
 */
import { LandlordOfferRequest } from '@handy-os/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { landlordOfferForm } from './pages/landlord-offer';

// The page's other half builds a bundle with esbuild, which cannot load under jsdom.
vi.mock('./pages/city-landing', () => ({}));

beforeEach(() => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', '00000000-0000-4000-8000-0000000000aa');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Open the page at this address, fill the form in and send it. */
async function sendFrom(address: string) {
  window.history.replaceState(null, '', address);
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', (_path: string, init: { method?: string; body?: string }) => {
    if (init.method === 'POST') sent.push(JSON.parse(init.body!));
    return Promise.resolve(Response.json(init.method === 'POST' ? { ok: true, callFirst: false } : null));
  });
  const counted: unknown[] = [];
  vi.stubGlobal('posthog', { capture: (name: string, tags: unknown) => counted.push([name, tags]) });

  const [markup, script] = landlordOfferForm().split('<script>');
  document.body.innerHTML = markup!;
  new Function(script!.replace('</script>', ''))();
  const form = document.querySelector('form')!;
  form.querySelector<HTMLInputElement>('[name=name]')!.value = 'Jo Example';
  form.querySelector<HTMLInputElement>('[name=phone]')!.value = '07700 900871';
  form.requestSubmit();
  await vi.waitFor(() => expect(form.dataset.sent).toBe('1'));
  return { body: LandlordOfferRequest.parse(sent[0]), counted };
}

it('sends the address’s from tag and counts the view and the send under it', async () => {
  const { body, counted } = await sendFrom('/landlords?from=Empo');

  expect(body.from).toBe('empo');
  expect(counted).toEqual([
    ['landlord_page_view', { variant: 'landlords', from: 'empo' }],
    ['landlord_form_sent', { variant: 'landlords', from: 'empo' }],
  ]);
});

it('leaves out a from that is no tag, such as a phone number, and counts it as none', async () => {
  const { body, counted } = await sendFrom('/landlords?from=07700900999');

  expect(body).not.toHaveProperty('from');
  expect(counted).toEqual([
    ['landlord_page_view', { variant: 'landlords', from: 'none' }],
    ['landlord_form_sent', { variant: 'landlords', from: 'none' }],
  ]);
});
