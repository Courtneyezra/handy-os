// @vitest-environment jsdom
/** The captain's words for these pages: their forms reach Handy OS (HAO-280). */
import { FormEnquiryRequest, REMINDER_USE_NOTE, formEnquiryPath } from '@handy-os/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { LandingContext } from './context';
import { LeadForm } from './lead-form';

const BUSINESS = '00000000-0000-4000-8000-0000000000aa';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderForm() {
  render(
    <LandingContext.Provider
      value={{
        city: 'derby',
        cityName: 'Derby',
        brandName: 'Invented Handy Co',
        phoneE164: '+447700900123',
        phoneDisplay: '07700 900123',
        whatsappDigits: '447700900123',
        enquiryPath: formEnquiryPath(BUSINESS),
        showcasePath: '/',
        offerPath: '/offer',
        services: [],
        year: 2026,
        showcase: {},
      }}
    >
      <LeadForm />
    </LandingContext.Provider>,
  );
}

async function fillIn(person: ReturnType<typeof userEvent.setup>) {
  await person.type(screen.getByLabelText('What needs doing?'), 'The kitchen tap drips');
  await person.type(screen.getByLabelText('Postcode or address'), 'DE1 1AA');
  await person.type(screen.getByLabelText('Phone number'), '07700 900456');
}

async function sendForm(
  place: string,
  tickReminders = false,
): Promise<{ path: string; enquiry: FormEnquiryRequest }> {
  const sent: { path: string; body: string }[] = [];
  vi.stubGlobal('fetch', (path: string, init: { body: string }) => {
    sent.push({ path, body: init.body });
    return Promise.resolve(new Response('{"ok":true}', { status: 202 }));
  });
  renderForm();
  const person = userEvent.setup();
  await person.type(screen.getByLabelText('What needs doing?'), 'The kitchen tap drips');
  await person.type(screen.getByLabelText('Postcode or address'), place);
  await person.type(screen.getByLabelText('Phone number'), '07700 900456');
  expect(screen.getByRole('heading', { name: 'Request a call back' })).toBeTruthy();
  for (const field of ['What needs doing?', 'Postcode or address', 'Phone number']) {
    expect(screen.getByText(field).closest('label')?.control).toBe(screen.getByLabelText(field));
  }
  const box = screen.getByRole('checkbox', { name: "Don't send me reminders about my quote" });
  expect((box as HTMLInputElement).checked).toBe(false);
  if (tickReminders) await person.click(box);
  await person.click(screen.getByRole('button', { name: 'Request Call Back' }));
  await screen.findByRole('heading', { name: 'Request Received!' });
  expect(sent).toHaveLength(1);
  return { path: sent[0]!.path, enquiry: FormEnquiryRequest.parse(JSON.parse(sent[0]!.body)) };
}

it('sends the job, the postcode and the phone number as an enquiry the form route takes', async () => {
  const { path, enquiry } = await sendForm('DE1 1AA');
  expect(path).toBe(`/v1/forms/${BUSINESS}/enquiry`);
  expect(enquiry).toMatchObject({
    message: 'The kitchen tap drips',
    postcode: 'DE1 1AA',
    phone: '07700 900456',
  });
});

it('sends an address, which is too long for the postcode field, with the job', async () => {
  const { enquiry } = await sendForm('1 Invented Street, Derby');
  expect(enquiry.message).toBe('The kitchen tap drips\nAddress: 1 Invented Street, Derby');
  expect(enquiry.postcode).toBeUndefined();
});

// HAO-1956: the refusal of reminders is offered where the number is taken.
it.each([false, true])(
  'sends the unticked or ticked reminder box as the enquiry says (ticked: %s)',
  async (ticked) => {
    const { enquiry } = await sendForm('DE1 1AA', ticked);
    expect(enquiry.noReminders).toBe(ticked);
  },
);

// HAO-1956 review: a route deployed before the box refuses its field with a 422. An unticked box asked
// for nothing, so the request still arrives without it; a ticked one is never dropped to get it through.
it('sends the enquiry again without the box left unticked when a route deployed earlier refuses the field', async () => {
  const sent: { body: string }[] = [];
  vi.stubGlobal('fetch', (_path: string, init: { body: string }) => {
    sent.push({ body: init.body });
    return Promise.resolve(
      sent.length === 1
        ? Response.json({ error: 'invalid_form' }, { status: 422 })
        : new Response('{"ok":true}', { status: 202 }),
    );
  });
  renderForm();
  const person = userEvent.setup();
  await fillIn(person);
  await person.click(screen.getByRole('button', { name: 'Request Call Back' }));
  await screen.findByRole('heading', { name: 'Request Received!' });
  expect(sent).toHaveLength(2);
  expect(JSON.parse(sent[0]!.body).noReminders).toBe(false);
  expect(JSON.parse(sent[1]!.body)).not.toHaveProperty('noReminders');
  expect(JSON.parse(sent[1]!.body).submissionId).toBe(JSON.parse(sent[0]!.body).submissionId);
});

it('does not send a ticked box’s enquiry without the box when a route deployed earlier refuses the field', async () => {
  const sent: { body: string }[] = [];
  vi.stubGlobal('fetch', (_path: string, init: { body: string }) => {
    sent.push({ body: init.body });
    return Promise.resolve(Response.json({ error: 'invalid_form' }, { status: 422 }));
  });
  renderForm();
  const person = userEvent.setup();
  await fillIn(person);
  await person.click(screen.getByRole('checkbox', { name: "Don't send me reminders about my quote" }));
  await person.click(screen.getByRole('button', { name: 'Request Call Back' }));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent).toHaveLength(1);
  expect(screen.queryByRole('heading', { name: 'Request Received!' })).toBeNull();
});

it('starts another request with the box unticked, never carrying the last choice over', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"ok":true}', { status: 202 })));
  renderForm();
  const person = userEvent.setup();
  await fillIn(person);
  await person.click(screen.getByRole('checkbox', { name: "Don't send me reminders about my quote" }));
  await person.click(screen.getByRole('button', { name: 'Request Call Back' }));
  await screen.findByRole('heading', { name: 'Request Received!' });
  await person.click(screen.getByRole('button', { name: /Send another request/ }));
  const box = screen.getByRole('checkbox', { name: "Don't send me reminders about my quote" });
  expect((box as HTMLInputElement).checked).toBe(false);
});

it('says by the Send button that the details are also used for the reminder', () => {
  renderForm();
  const note = screen.getByText(REMINDER_USE_NOTE);
  const send = screen.getByRole('button', { name: 'Request Call Back' });
  expect(note.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
});
