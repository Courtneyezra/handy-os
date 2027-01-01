/**
 * The join form's own script. The intent is piece 2 of the captain's approved plan for landlords
 * without a login: the browser opens WhatsApp with the message typed or shows a code to scan, carries
 * on once it is confirmed, keeps "Text me my link instead" and Call me first, offers Send again after
 * a code has run out, and tells a handyman's or staff member's number to call. The form's real markup
 * and script, with a stand-in for the API; everyone here is invented, on Ofcom's drama numbers.
 */
import { landlordOfferPath } from '@handy-os/contracts';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const BUSINESS = '00000000-0000-4000-8000-0000000000aa';
const TOKEN = 'a'.repeat(43);
const CONFIRM = {
  token: TOKEN,
  message: 'Join Handy 4821',
  url: 'https://wa.me/447700900123?text=Join%20Handy%204821',
};

let markup: string;
let script: string;
let posted: string[];
// A window of its own: the page's module bundles the landing scripts, which cannot run inside jsdom.
let window: JSDOM['window'];
let answers: { offer: [number, unknown]; state: string };

beforeAll(async () => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '1 Example Street, Exampleton, NG1 1AA');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', BUSINESS);
  const { landlordOfferForm } = await import('./pages/landlord-offer');
  const html = landlordOfferForm();
  markup = html.replace(/<script>[\s\S]*<\/script>/, '');
  script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
});
afterAll(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.useFakeTimers();
  posted = [];
  answers = { offer: [200, { ok: true, callFirst: false, confirm: CONFIRM }], state: 'waiting' };
  const path = landlordOfferPath(BUSINESS);
  window = new JSDOM(markup, { url: 'https://handy.example.invalid/landlords', runScripts: 'outside-only' })
    .window;
  Object.assign(window, {
    setTimeout,
    clearTimeout,
    fetch: (url: string, init?: { method?: string }) => {
      if (init?.method !== 'POST')
        return Promise.resolve(Response.json({ foundingLeft: 50, foundingTotal: 50 }));
      posted.push(url.slice(path.length));
      if (url === `${path}/confirmation`) return Promise.resolve(Response.json({ state: answers.state }));
      if (url === `${path}/text-link`) return Promise.resolve(Response.json({ ok: true }));
      return Promise.resolve(Response.json(answers.offer[1], { status: answers.offer[0] }));
    },
  });
  window.eval(script);
});
afterEach(() => {
  window.close();
  vi.useRealTimers();
});

const find = (selector: string) => window.document.querySelector(selector)!;
const shown = (selector: string) => !find(selector).closest('[hidden]');
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function submit(over: { callFirst?: boolean } = {}) {
  find('input[name=name]').setAttribute('value', 'Jo Example');
  find('input[name=phone]').setAttribute('value', '07700 900871');
  find('input[name=callFirst]').checked = over.callFirst ?? false;
  find('form').requestSubmit();
  await settle();
}

it('asks for the WhatsApp message and checks every few seconds', async () => {
  await submit();

  expect(shown('form')).toBe(false);
  expect(find('[data-open]').getAttribute('href')).toBe(CONFIRM.url);
  expect(find('[data-message]').textContent).toBe('Join Handy 4821');
  await settle(9000);
  expect(posted).toEqual(['', '/confirmation', '/confirmation', '/confirmation']);
});

it('says a code has run out and Send again asks for a new one', async () => {
  await submit();
  answers.state = 'expired';
  await settle(3000);

  expect(shown('[data-open]')).toBe(false);
  expect(find('[data-confirm-status]').textContent).toContain('That code has run out');
  answers.state = 'waiting';
  find('[data-again]').click();
  await settle();
  expect(posted).toEqual(['', '/confirmation', '']);
  expect(shown('[data-open]')).toBe(true);
});

it('texts the link instead, and stops waiting for WhatsApp', async () => {
  await submit();
  find('[data-text]').click();
  await settle(9000);

  expect(posted).toEqual(['', '/text-link']);
  expect(find('[data-heading]').textContent).toBe('Check your texts');
  expect(find('[data-confirm-status]').textContent).toContain('on its way by text');
});

it('keeps Call me first as it was', async () => {
  answers.offer = [200, { ok: true, callFirst: true }];
  await submit({ callFirst: true });

  expect(shown('form')).toBe(true);
  expect(find('[data-status]').textContent).toBe('Thank you. We will call you before we text anything.');
});

it('tells a number the team holds to call', async () => {
  answers.offer = [422, { error: 'held_by_team' }];
  await submit();

  expect(shown('form')).toBe(true);
  expect(find('[data-status]').textContent).toBe('We cannot sign this number up here. Please call us.');
});
