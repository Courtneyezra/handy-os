// @vitest-environment jsdom
/**
 * The web form: what she typed stays when it cannot be sent, and the reply does not read her
 * number back. The client is the form route's contract, or a refusal as the API would send one.
 */
import '@testing-library/jest-dom/vitest';
import { PRIVACY_NOTICE_PATH, type FormEnquiryRequest } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { EnquiryFailure, type EnquiryClient } from './api';
import { EnquireApp, enquiryBusinessIdOf } from './EnquireApp';
import { EnquiryPage } from './EnquirePage';

const BUSINESS = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const PHONE = '07700 900123';

function Holder({ children }: { children: ReactNode }) {
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
  );
  return <QueryClientProvider client={queries}>{children}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
});

describe('the address', () => {
  it('is the enquiry form only for a business id', () => {
    expect(enquiryBusinessIdOf(`/enquire/${BUSINESS}`)).toBe(BUSINESS);
    expect(enquiryBusinessIdOf(`/enquire/${BUSINESS}/`)).toBe(BUSINESS);
    expect(enquiryBusinessIdOf('/enquire/not-a-business')).toBeNull();
    expect(enquiryBusinessIdOf('/enquire/')).toBeNull();
    expect(enquiryBusinessIdOf('/quote/abc')).toBeNull();
  });
});

describe('Book again without WhatsApp', () => {
  it('starts the description with the completed job, and ignores anything that is not a job id', () => {
    const job = '0b6f8f3e-2c1d-4e5f-9a0b-1c2d3e4f5a6b';
    const { unmount } = render(<EnquireApp businessId={BUSINESS} search={`?again=${job}`} />);
    expect(screen.getByLabelText('What needs doing')).toHaveValue(
      `Book again with the same handyman (job ${job}) - what I need doing: `,
    );
    unmount();
    render(<EnquireApp businessId={BUSINESS} search="?again=not-a-job" />);
    expect(screen.getByLabelText('What needs doing')).toHaveValue('');
  });
});

describe('the web form', () => {
  it('asks for the postcode and the work in plain words, and keeps what was typed', async () => {
    const user = userEvent.setup();
    const sent: FormEnquiryRequest[] = [];
    const client: EnquiryClient = {
      submit: async (request) => {
        sent.push(request);
        return { ok: true };
      },
    };
    render(
      <Holder>
        <EnquiryPage client={client} />
      </Holder>,
    );
    expect(screen.getByRole('form', { name: 'Tell us about the job' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    // The privacy notice can be read before anything is sent: beside Send, and at the foot.
    const form = screen.getByRole('form', { name: 'Tell us about the job' });
    expect(within(form).getByRole('link', { name: 'Privacy notice' })).toHaveAttribute(
      'href',
      PRIVACY_NOTICE_PATH,
    );
    expect(within(screen.getByRole('contentinfo')).getByRole('link')).toHaveAttribute(
      'href',
      PRIVACY_NOTICE_PATH,
    );

    await user.click(screen.getByRole('button', { name: 'Send' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Add the postcode, so we know where the job is.');
    expect(alert).toHaveTextContent('Tell us what the work is.');
    expect(alert).toHaveTextContent('Add a phone number or an email address, so we can reply.');
    expect(sent).toEqual([]);

    await user.type(screen.getByLabelText('Your name'), 'Pat Example');
    await user.type(screen.getByLabelText('What needs doing'), 'Box in the pipes');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Add the postcode');
    expect(screen.getByLabelText('What needs doing')).toHaveValue('Box in the pipes');
    expect(screen.getByLabelText('Your name')).toHaveValue('Pat Example');
    expect(sent).toEqual([]);
  });

  it('sends once, keeps the same submission when a number needs another look, and does not read it back', async () => {
    const user = userEvent.setup();
    const sent: FormEnquiryRequest[] = [];
    const client: EnquiryClient = {
      submit: async (request) => {
        sent.push(request);
        if (sent.length === 1) throw new EnquiryFailure(422, 'unparseable_phone', ['phone']);
        return { ok: true };
      },
    };
    render(
      <Holder>
        <EnquiryPage client={client} />
      </Holder>,
    );
    await user.type(screen.getByLabelText('Your name'), 'Pat Example');
    await user.type(screen.getByLabelText('Phone'), PHONE);
    await user.type(screen.getByLabelText('Postcode'), 'NG11 8DR');
    await user.type(screen.getByLabelText('What needs doing'), 'Box in the pipes');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Check the phone number and try again.');
    expect(alert).not.toHaveTextContent(PHONE);
    expect(screen.getByLabelText('Phone')).toHaveValue(PHONE);
    expect(screen.getByLabelText('What needs doing')).toHaveValue('Box in the pipes');
    expect(screen.getByLabelText('Postcode')).toHaveValue('NG11 8DR');

    await user.clear(screen.getByLabelText('Phone'));
    await user.type(screen.getByLabelText('Email'), 'pat@example.invalid');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    const reply = await screen.findByRole('status');
    expect(reply).toHaveTextContent("We'll reply by email.");
    expect(reply).not.toHaveTextContent(/WhatsApp|text/);
    expect(document.body.textContent).not.toContain(PHONE);
    expect(document.body.textContent).not.toContain('pat@example.invalid');
    expect(sent).toHaveLength(2);
    expect(sent[0]?.submissionId).toBe(sent[1]?.submissionId);
    expect(sent[1]).toMatchObject({
      name: 'Pat Example',
      email: 'pat@example.invalid',
      postcode: 'NG11 8DR',
      message: 'Box in the pipes',
    });
    expect(sent[1]).not.toHaveProperty('phone');
  });

  // HAO-1956: the refusal of reminders is offered where the number is taken.
  it.each([
    ['left unticked', false],
    ['ticked', true],
  ])('shows the reminder box unticked under the phone number and sends it %s as %s', async (_, ticked) => {
    const user = userEvent.setup();
    const sent: FormEnquiryRequest[] = [];
    const client: EnquiryClient = {
      submit: async (request) => {
        sent.push(request);
        return { ok: true };
      },
    };
    render(
      <Holder>
        <EnquiryPage client={client} />
      </Holder>,
    );
    const box = screen.getByRole('checkbox', { name: "Don't send me reminders about my quote" });
    expect(box).not.toBeChecked();
    const phone = screen.getByLabelText('Phone');
    expect(phone.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      box.compareDocumentPosition(screen.getByLabelText('Email')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText(/remind you about your quote, unless you tick the box/)).toBeInTheDocument();

    await user.type(phone, PHONE);
    await user.type(screen.getByLabelText('Postcode'), 'NG11 8DR');
    await user.type(screen.getByLabelText('What needs doing'), 'Box in the pipes');
    if (ticked) await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('status');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.noReminders).toBe(ticked);
  });
});
