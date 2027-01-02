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
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '1 Example Street, Exampleton, NG1 1AA');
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

const find = (selector: string) => window.document.querySelector(selector)!;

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
  expect(box.closest('label')!.textContent.trim()).toBe("Don't send me reminders about my quote");
  const order = ['name="phone"', 'name="noReminders"', 'name="email"'].map((field) => markup.indexOf(field));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order).not.toContain(-1);
});

// The two-column form grid would put a lone box in a column of its own, away from the number.
it('groups the box with the phone number in one grid cell', () => {
  const cell = find('input[name=noReminders]').closest('.form-grid > div')!;
  expect(cell.querySelector('input[name=phone]')).not.toBeNull();
  expect(cell.querySelector('input[name=email]')).toBeNull();
});

it('says the details are also used for reminders', () => {
  expect(window.document.querySelector('.form-note')!.textContent).toBe(
    'We use what you send to reply, do the job and remind you about your quote, unless you tick the box. Privacy',
  );
});

it.each([true, false])('sends the box as it was left (ticked: %s)', async (tick) => {
  expect((await submit(tick)).noReminders).toBe(tick);
});

// HAO-1956 review: a route deployed before the box refuses its field with a 422; an unticked box asked
// for nothing, so the request still arrives without it, and a ticked one is never dropped to get it through.
it('sends the enquiry again without the box left unticked when a route deployed earlier refuses the field', async () => {
  window.fetch = (_url: string, init: { body: string }) => {
    posted.push(JSON.parse(init.body));
    return Promise.resolve(
      Response.json(posted.length === 1 ? { error: 'invalid_form' } : { ok: true }, {
        status: posted.length === 1 ? 422 : 201,
      }),
    );
  };
  find('textarea[name=message]').value = 'The kitchen tap drips';
  find('input[name=phone]').value = '07700 900456';
  window.document.querySelector('form')!.requestSubmit();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(posted).toHaveLength(2);
  expect(posted[0]).toMatchObject({ noReminders: false });
  expect(posted[1]).not.toHaveProperty('noReminders');
  expect(find('form').getAttribute('data-sent')).toBe('1');
});

it('does not send a ticked box’s enquiry again without the box when a route deployed earlier refuses the field', async () => {
  window.fetch = (_url: string, init: { body: string }) => {
    posted.push(JSON.parse(init.body));
    return Promise.resolve(Response.json({ error: 'invalid_form' }, { status: 422 }));
  };
  find('textarea[name=message]').value = 'The kitchen tap drips';
  find('input[name=phone]').value = '07700 900456';
  find('input[name=noReminders]').checked = true;
  window.document.querySelector('form')!.requestSubmit();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(posted).toHaveLength(1);
  expect(find('form').getAttribute('data-sent')).not.toBe('1');
});
