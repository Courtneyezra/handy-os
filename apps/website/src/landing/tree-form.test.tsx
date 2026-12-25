// @vitest-environment jsdom
/** The tree surgeon page's form marks the enquiry as tree work (HAO-1716, part tree-pages). */
import { FormEnquiryRequest, formEnquiryPath } from '@handy-os/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { treeWork } from '../content/tree-work';
import { LandingContext } from './context';
import { LeadForm } from './lead-form';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('sends the tree description, postcode and phone with the message marked as tree work', async () => {
  const sent: string[] = [];
  vi.stubGlobal('fetch', (_path: string, init: { body: string }) => {
    sent.push(init.body);
    return Promise.resolve(new Response('{"ok":true}', { status: 202 }));
  });
  render(
    <LandingContext.Provider
      value={{
        city: 'nottingham',
        cityName: 'Nottingham',
        brandName: 'Invented Handy Co',
        phoneE164: '+447700900123',
        phoneDisplay: '07700 900123',
        whatsappDigits: '447700900123',
        enquiryPath: formEnquiryPath('00000000-0000-4000-8000-0000000000aa'),
        showcasePath: '/',
        offerPath: '/offer',
        services: [],
        year: 2026,
        showcase: {},
        tree: treeWork,
      }}
    >
      <LeadForm />
    </LandingContext.Provider>,
  );
  const person = userEvent.setup();
  await person.type(screen.getByLabelText(treeWork.form.label), 'Take down the ash by the fence');
  await person.type(screen.getByLabelText('Postcode or address'), 'NG2 1AA');
  await person.type(screen.getByLabelText('Phone number'), '07700 900456');
  await person.click(screen.getByRole('button', { name: treeWork.form.button }));
  await screen.findByRole('heading', { name: 'Request Received!' });

  expect(sent).toHaveLength(1);
  const enquiry = FormEnquiryRequest.parse(JSON.parse(sent[0]!));
  expect(enquiry.message).toBe('Tree work: Take down the ash by the fence');
  expect(enquiry.postcode).toBe('NG2 1AA');
  expect(enquiry.phone).toBe('07700 900456');
});
