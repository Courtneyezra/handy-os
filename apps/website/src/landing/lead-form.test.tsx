// @vitest-environment jsdom
/** The captain's words for these pages: their forms reach Handy OS (HAO-280). */
import { FormEnquiryRequest, formEnquiryPath } from '@handy-os/contracts';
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

async function sendForm(
  place: string,
  tickReminders = false,
): Promise<{ path: string; enquiry: FormEnquiryRequest }> {
  const sent: { path: string; body: string }[] = [];
  vi.stubGlobal('fetch', (path: string, init: { body: string }) => {
    sent.push({ path, body: init.body });
    return Promise.resolve(new Response('{"ok":true}', { status: 202 }));
  });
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
  const person = userEvent.setup();
  await person.type(screen.getByLabelText('What needs doing?'), 'The kitchen tap drips');
  await person.type(screen.getByLabelText('Postcode or address'), place);
  await person.type(screen.getByLabelText('Phone number'), '07700 900456');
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
