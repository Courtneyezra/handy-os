// @vitest-environment jsdom
/**
 * The published privacy notice: read with nobody signed in, with the business's own facts from the
 * API and nothing made up when a fact is not set.
 */
import '@testing-library/jest-dom/vitest';
import { PRIVACY_NOTICE_PATH, PRIVACY_NOTICE_ROUTE, PrivacyNoticeView } from '@handy-os/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { PrivacyApp, isPrivacyPath } from './PrivacyApp';
import { PrivacyLink } from './PrivacyLink';
import { ICO_COMPLAINT_URL, periodWords, PRIVACY_NOTICE_SIGN_OFF } from './PrivacyPage';

// Everything here is invented: the numbers are in Ofcom's drama range and the mailbox is under `.invalid`.
const VIEW = PrivacyNoticeView.parse({
  business: { name: 'Handy Test Co', legalEntity: null },
  contact: null,
  desk: { whatsapp: '+447700900090', phone: '+447700900090' },
  retention: null,
  processors: [
    {
      name: 'Twilio',
      purpose: 'WhatsApp, SMS and voice',
      data: ['phone numbers', 'call audio'],
      location: 'United States; UK International Data Transfer Addendum',
    },
    { name: 'Stripe', purpose: 'Card payments in', data: ['name', 'amounts'], location: 'Ireland' },
  ],
});
type View = PrivacyNoticeView;

/** A fetch that answers the notice's route, and counts what was asked of it. */
function answering(view: View | number) {
  const asked: { url: string; headers: Headers }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    asked.push({ url: String(input), headers: new Headers(init?.headers) });
    return typeof view === 'number'
      ? new Response('{"error":"not_found"}', { status: view })
      : Response.json(view);
  };
  return { asked, fetcher };
}

function show(view: View | number) {
  const api = answering(view);
  render(<PrivacyApp api={{ fetch: api.fetcher }} />);
  return api;
}

afterEach(() => cleanup());

describe('the address', () => {
  it('is the privacy notice only at its own path', () => {
    expect(isPrivacyPath(PRIVACY_NOTICE_PATH)).toBe(true);
    expect(isPrivacyPath('/privacy/')).toBe(true);
    expect(isPrivacyPath('/privacy/more')).toBe(false);
    expect(isPrivacyPath('/quote/abc')).toBe(false);
    expect(isPrivacyPath('/')).toBe(false);
  });
});

describe('the privacy notice', () => {
  it('renders with nobody signed in: one read, carrying no session', async () => {
    const api = show(VIEW);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'How Handy Test Co uses your information' }),
    ).toBeInTheDocument();
    expect(api.asked).toHaveLength(1);
    expect(api.asked[0]!.url).toBe(PRIVACY_NOTICE_ROUTE);
    expect(api.asked[0]!.headers.has('authorization')).toBe(false);
    expect(screen.getByText(`Last updated ${PRIVACY_NOTICE_SIGN_OFF.date}`)).toBeInTheDocument();
    for (const name of [
      'Who we are',
      'What we hold',
      'How we use what you tell us',
      'How your price is worked out',
      'Why we are allowed to use it',
      'Who can see this information',
      'How long we keep it',
      'Your choices and rights',
    ])
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
  });

  // The captain's sign-off of the quote-reminder line (HAO-611 piece 11): reminders are written from
  // what the customer said and their page stage, and timed by urgency.
  it('says how quote reminders are written and timed, and that no reminder goes to one not ready', async () => {
    show(VIEW);
    const article = await screen.findByRole('article');
    expect(article).toHaveTextContent(
      'When we send you a reminder about a quote, we write it from what you have told us about the job and how far you got on your quote page, and we choose when to send it from how urgent the job seems. We send no reminder if you tell us you are not ready, and you can ask us to stop at any time.',
    );
  });

  // The captain approved this exact paragraph, under this heading, on review of the consent capture
  // (16 Dec 2026).
  it('says under why we may use it that offers and news need a yes, and how to withdraw it', async () => {
    show(VIEW);
    expect(await screen.findByRole('region', { name: 'Why we are allowed to use it' })).toHaveTextContent(
      'If you agree to receive offers and news from Handy Services, we keep a record of your choice and when you made it. We use your contact details to send you those messages with your consent. You can withdraw your consent at any time by replying STOP or by contacting us using the details in this notice. You do not have to opt in to get a quote, book a job or join the landlord plan.',
    );
  });

  // HAO-611 piece 5: the page picks a dearer way for an urgent customer, so the notice says so.
  it('says what chooses the booking option a quote opens on only while the page has three ways', async () => {
    show(VIEW);
    expect(await screen.findByRole('article')).not.toHaveTextContent(
      'the booking option your quote opens on',
    );
    cleanup();
    show({ ...VIEW, threeWays: true });
    expect(await screen.findByRole('article')).toHaveTextContent(
      'We also use what you tell us about a job to choose the booking option your quote opens on. If the job is urgent or needed within days, that can be the fastest option, which costs more; if you are comparing prices, it can be the cheaper one where we pick the day. You can choose another before you pay.',
    );
  });

  it('carries the signed presentation paragraph, and says nothing of pricing that is switched off', async () => {
    show(VIEW);
    const article = await screen.findByRole('article');
    expect(article).toHaveTextContent(
      'We use what you tell us about this job, including calls and messages, to keep its details accurate and make our replies and quotes clearer.',
    );
    expect(article).toHaveTextContent('These presentation preferences do not change your price.');
    expect(article).toHaveTextContent('Protected characteristics');
    // Commercial pricing is off: its conditional paragraph is not published.
    expect(article).not.toHaveTextContent('When approved pricing features are in use');
    expect(article).not.toHaveTextContent('account arrangement');
    // Nor a notice that does not exist, nor a placeholder.
    expect(article).not.toHaveTextContent('full privacy notice');
    expect(article).not.toHaveTextContent('[');
  });

  it('lists the processors the API gave, each with what it is for, what reaches it and where', async () => {
    show(VIEW);
    const list = await screen.findByRole('list', { name: 'Service providers' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Twilio');
    expect(items[0]).toHaveTextContent('WhatsApp, SMS and voice');
    expect(items[0]).toHaveTextContent('Receives: phone numbers; call audio');
    expect(items[0]).toHaveTextContent('Where: United States; UK International Data Transfer Addendum');
    expect(items[1]).toHaveTextContent('Stripe');
  });

  it('gives the contact from the setting: the email address and the postal address as set', async () => {
    show({
      ...VIEW,
      contact: {
        email: 'privacy@handy.example.invalid',
        postalAddress: '1 Invented Yard\nNottingham\nNG1 9ZZ',
      },
    });
    const contact = await screen.findByRole('group', { name: 'Privacy contact' });
    expect(within(contact).getByRole('link', { name: 'privacy@handy.example.invalid' })).toHaveAttribute(
      'href',
      'mailto:privacy@handy.example.invalid',
    );
    expect(contact).toHaveTextContent('Write to Handy Test Co');
    expect(contact).toHaveTextContent('1 Invented Yard');
    expect(contact).toHaveTextContent('NG1 9ZZ');
    expect(contact).toHaveTextContent('ask our desk');
    // The desk's numbers are the fallback, not shown beside a set contact.
    expect(within(contact).queryByRole('link', { name: 'message us on WhatsApp' })).toBeNull();
  });

  it('shows only the part of the contact that is set', async () => {
    show({ ...VIEW, contact: { email: 'privacy@handy.example.invalid', postalAddress: null } });
    const contact = await screen.findByRole('group', { name: 'Privacy contact' });
    expect(contact).not.toHaveTextContent('Write to');
  });

  it('falls back to the desk when no contact is set, and makes no address up', async () => {
    show(VIEW);
    const contact = await screen.findByRole('group', { name: 'Privacy contact' });
    expect(contact).toHaveTextContent('ask our desk and it will pass on your request');
    expect(within(contact).getByRole('link', { name: 'message us on WhatsApp' })).toHaveAttribute(
      'href',
      'https://wa.me/447700900090',
    );
    expect(within(contact).getByRole('link', { name: '+447700900090' })).toHaveAttribute(
      'href',
      'tel:+447700900090',
    );
    expect(contact).not.toHaveTextContent('@');
    expect(contact).not.toHaveTextContent('Write to');
  });

  it('still gives the desk as the route when the business has no number on record either', async () => {
    show({ ...VIEW, desk: { whatsapp: null, phone: null } });
    const contact = await screen.findByRole('group', { name: 'Privacy contact' });
    expect(contact).toHaveTextContent('Reply to any message from us.');
    expect(within(contact).queryAllByRole('link')).toHaveLength(0);
  });

  it('promises no retention period while the sweep is off, and the applied periods once it is on', async () => {
    show(VIEW);
    const off = await screen.findByRole('region', { name: 'How long we keep it' });
    expect(off).toHaveTextContent('We do not remove it automatically after a set period.');
    expect(off).not.toHaveTextContent(/\d+ days|years?/);
    cleanup();
    show({
      ...VIEW,
      retention: {
        callRecordingDays: 90,
        transcriptDays: 365,
        customerMediaDays: 730,
        conversationDays: 400,
      },
    });
    const on = await screen.findByRole('region', { name: 'How long we keep it' });
    expect(on).toHaveTextContent('a call recording after 90 days');
    expect(on).toHaveTextContent('a call transcript after one year');
    expect(on).toHaveTextContent('the photos and videos you send after 2 years');
    expect(on).toHaveTextContent('a closed conversation after 400 days');
    expect(on).not.toHaveTextContent('We do not remove it automatically');
    expect(periodWords(1)).toBe('one day');
  });

  it('describes prices that follow the customer only while they do', async () => {
    show(VIEW);
    const off = await screen.findByRole('region', { name: 'How your price is worked out' });
    expect(off).not.toHaveTextContent('Your price can also depend');
    expect(off).toHaveTextContent('what you might be willing to pay');
    cleanup();
    show({ ...VIEW, customerPrice: true });
    const on = await screen.findByRole('region', { name: 'How your price is worked out' });
    expect(on).toHaveTextContent('Your price can also depend');
    expect(on).toHaveTextContent('or at business premises');
    expect(on).toHaveTextContent('can add a travel charge');
    expect(on).not.toHaveTextContent('what you might be willing to pay');
  });

  it('keeps the complaint line to the ICO', async () => {
    show(VIEW);
    expect(await screen.findByRole('link', { name: "Information Commissioner's Office" })).toHaveAttribute(
      'href',
      ICO_COMPLAINT_URL,
    );
  });

  it('names the legal entity behind the trading name when the business record holds one', async () => {
    show({ ...VIEW, business: { name: 'Handy Test Co', legalEntity: 'Invented Trading Ltd' } });
    expect(await screen.findByRole('region', { name: 'Who we are' })).toHaveTextContent(
      'Handy Test Co is the trading name of Invented Trading Ltd.',
    );
  });

  it('says so and offers another try when the notice cannot be loaded', async () => {
    const user = userEvent.setup();
    const api = show(503);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load the privacy notice');
    expect(screen.queryByRole('article')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(api.asked.length).toBeGreaterThan(1);
  });
});

describe('the link to the notice', () => {
  it('goes to the notice and opens beside the page it is on', () => {
    render(<PrivacyLink />);
    const link = screen.getByRole('link', { name: 'Privacy notice' });
    expect(link).toHaveAttribute('href', PRIVACY_NOTICE_PATH);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener');
  });
});
