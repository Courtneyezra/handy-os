/**
 * The static quote form's refusal of reminders (HAO-1956, the captain's route "offer the opt-out when
 * we take the number"): an unticked box under the phone number, sent as `noReminders` ticked or not,
 * and a note that says the details are also used for reminders. The form's real markup and script,
 * with a stand-in for the API; everyone here is invented, on Ofcom's drama numbers.
 */
import { FormEnquiryRequest } from '@handy-os/contracts';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const BUSINESS = '00000000-0000-4000-8000-0000000000aa';

let markup: string;
let script: string;
let window: JSDOM['window'];
let posted: unknown[];

beforeAll(async () => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', BUSINESS);
  const { enquiryForm } = await import('./pages/forms');
  const { formsScript } = await import('./forms');
  markup = enquiryForm();
  script = /<script>([\s\S]*)<\/script>/.exec(formsScript())![1]!;
});
afterAll(() => vi.unstubAllEnvs());

beforeEach(() => {
  posted = [];
  window = new JSDOM(markup, { url: 'https://handy.example.invalid/', runScripts: 'outside-only' }).window;
  Object.assign(window, {
    fetch: (_url: string, init: { body: string }) => {
      posted.push(JSON.parse(init.body));
      return Promise.resolve(Response.json({ ok: true }, { status: 201 }));
    },
  });
  window.eval(script);
});
afterEach(() => window.close());

const find = (selector: string) => window.document.querySelector<HTMLInputElement>(selector)!;

async function submit(tick: boolean) {
  find('textarea[name=message]').value = 'The kitchen tap drips';
  find('input[name=phone]').value = '07700 900456';
  find('input[name=noReminders]').checked = tick;
  window.document.querySelector('form')!.requestSubmit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return FormEnquiryRequest.parse(posted[0]);
}

it('shows the box unticked, after the phone number and before the email', () => {
  const box = find('input[name=noReminders]');
  expect(box.checked).toBe(false);
  expect(box.closest('label')!.textContent!.trim()).toBe("Don't send me reminders about my quote");
  const phone = find('input[name=phone]');
  const email = find('input[name=email]');
  expect(phone.compareDocumentPosition(box) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(box.compareDocumentPosition(email) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('says the details are also used for reminders', () => {
  expect(window.document.querySelector('.form-note')!.textContent).toBe(
    'We use what you send to reply, do the job and remind you about your quote. Privacy',
  );
});

it.each([true, false])('sends the box as it was left (ticked: %s)', async (tick) => {
  expect((await submit(tick)).noReminders).toBe(tick);
});
