/**
 * The landlord page's form as it runs in a browser. The intent is piece 3 of the approved landlord
 * plan (HAO-895): "The landlord page reads a from tag in its address ... and the form sends it", and
 * "The website's visit counting, on the live site only, counts landlord page views and form sends by
 * tag". PostHog is stood in for: the live site is the only one given a key to load it.
 */
import { LandlordOfferRequest } from '@handy-os/contracts';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const BUSINESS = '00000000-0000-4000-8000-0000000000aa';

let markup: string;
let script: string;

beforeAll(async () => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', BUSINESS);
  const { landlordOfferForm } = await import('./pages/landlord-offer');
  const html = landlordOfferForm();
  markup = html.replace(/<script>[\s\S]*<\/script>/, '');
  script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
});
afterAll(() => vi.unstubAllEnvs());

/** Open the page at this address, fill the form in and send it. */
async function sendFrom(address: string, ticked = false) {
  const sent: unknown[] = [];
  const counted: unknown[] = [];
  const window = new JSDOM(markup, {
    url: `https://handy.example.invalid${address}`,
    runScripts: 'outside-only',
  }).window;
  Object.assign(window, {
    posthog: { capture: (name: string, tags: unknown) => counted.push([name, tags]) },
    fetch: (_url: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== 'POST')
        return Promise.resolve(Response.json({ foundingLeft: 50, foundingTotal: 50 }));
      sent.push(JSON.parse(init.body!));
      return Promise.resolve(Response.json({ ok: true, callFirst: true }));
    },
  });
  window.eval(script);
  const find = (selector: string) => window.document.querySelector(selector)!;
  find('input[name=name]').setAttribute('value', 'Jo Example');
  find('input[name=phone]').setAttribute('value', '07700 900871');
  find('input[name=callFirst]').checked = true;
  // The box asking for offers starts unticked.
  if (ticked) find('input[name=marketingConsent]').checked = true;
  find('form').requestSubmit();
  await vi.waitFor(() => expect(counted).toHaveLength(2));
  window.close();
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

it('asks for marketing consent with an unticked box, and sends it only when ticked', async () => {
  const page = new JSDOM(markup, {
    url: 'https://handy.example.invalid/landlords',
    runScripts: 'outside-only',
  }).window.document;
  const box = page.querySelector('input[name=marketingConsent]')!;
  expect(box.getAttribute('type')).toBe('checkbox');
  expect(box.checked).toBe(false);
  expect(box.closest('label')!.textContent).toBe(
    'Send me offers and news from Handy Services. You can stop any time by replying STOP.',
  );
  expect(page.querySelector('body')!.textContent.toLowerCase()).not.toMatch(/\bai\b/);

  expect((await sendFrom('/landlords')).body).not.toHaveProperty('marketingConsent');
  expect((await sendFrom('/landlords', true)).body.marketingConsent).toBe(true);
});
