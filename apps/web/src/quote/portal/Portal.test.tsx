// @vitest-environment jsdom
/**
 * Address after payment, and the paid link as her portal (the founder's decision of 23 Nov 2026):
 * the booked screens ask where we are coming first thing, and the portal lets her change it with
 * her access notes until he sets off, add photos, cancel on the terms shown, and message the team.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import type {
  QuoteCancelBookingRequest,
  QuotePageInteraction,
  QuoteServiceAddressRequest,
} from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { QuoteFailure, type QuoteClient } from '../api';
import { BookedSheet } from '../express/BookedSheet';
import { expressView, type View } from '../express/fixtures';
import { PicksBooked } from '../picks/PicksBooked';
import { Portal } from './Portal';

afterEach(cleanup);

const PHOTO = 'https://api.handy.example.invalid/public/v1/quotes/t/media/doc-1';

const paid = (over: Partial<View> = {}): View =>
  expressView({
    state: 'accepted',
    dates: [],
    checkout: null,
    booking: { days: ['2026-10-09'], slot: 'am', paidPence: 6_900, balancePence: 13_500, invoiceUrl: null },
    visit: 'booked',
    visitAddress: { address: null, postcode: 'NG1 1AA', accessNotes: null, editable: true },
    cancellation: {
      allowed: true,
      refundPence: 6_900,
      keptPence: 0,
      terms: 'Cancel now and the £69 you paid comes back to your card.',
      requested: false,
    },
    ...over,
  });

interface Portal {
  client: QuoteClient;
  page: View;
  addresses: QuoteServiceAddressRequest[];
  uploads: Blob[];
  cancels: QuoteCancelBookingRequest[];
  refuseAddress: string | null;
}

/** A client that answers her paid link and records what the portal asked of it. */
function portalApi(page: View): Portal {
  const api: Portal = {
    page,
    addresses: [],
    uploads: [],
    cancels: [],
    refuseAddress: null,
    client: {
      open: async () => api.page,
      view: async () => api.page,
      checkout: async () => {
        throw new Error('paid already');
      },
      refresh: async () => api.page,
      cancel: async () => api.page,
      acceptExtraWork: async () => api.page,
      declineExtraWork: async () => api.page,
      concern: async () => api.page,
      serviceAddress: async (address) => {
        api.addresses.push(address);
        if (api.refuseAddress) throw new QuoteFailure(409, api.refuseAddress);
        const { accessNotes, ...door } = address;
        api.page = {
          ...api.page,
          visitAddress: {
            address: { ...door, postcode: door.postcode.toUpperCase() },
            postcode: door.postcode.toUpperCase(),
            accessNotes: accessNotes || null,
            editable: true,
          },
        };
        return api.page;
      },
      uploadMedia: async (file) => {
        api.uploads.push(file);
        api.page = { ...api.page, customerMedia: [{ url: PHOTO, media: 'photo' }] };
        return api.page;
      },
      cancelBooking: async (request) => {
        api.cancels.push(request);
        api.page = {
          ...api.page,
          cancellation: { ...api.page.cancellation!, allowed: false, requested: true },
        };
        return api.page;
      },
    },
  };
  return api;
}

function Holder({ children }: { children: ReactNode }) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <QueryClientProvider client={queries}>{children}</QueryClientProvider>;
}

/** Renders as the router does: the page read again whenever it changes here. */
function Live({ api, children }: { api: Portal; children: (view: View, changed: () => void) => ReactNode }) {
  const [view, setView] = useState(api.page);
  return <>{children(view, () => setView(api.page))}</>;
}

describe('the booked screen asks where we are coming', () => {
  it('asks for the address first thing, with access notes, and then says it is saved', async () => {
    const user = userEvent.setup();
    const api = portalApi(paid());
    render(
      <Holder>
        <Live api={api}>
          {(view, changed) => (
            <BookedSheet
              view={view}
              client={api.client}
              onChanged={changed}
              paidFor={null}
              waitedTooLong={false}
              onClose={() => undefined}
            />
          )}
        </Live>
      </Holder>,
    );
    const form = screen.getByRole('form', { name: 'Where are we coming?' });
    // It comes before who is coming: the first thing she is asked.
    const sheet = screen.getByRole('dialog');
    expect(sheet.textContent!.indexOf('Where are we coming?')).toBeLessThan(
      sheet.textContent!.indexOf('Alex is coming'),
    );
    expect(within(form).getByLabelText('Postcode')).toHaveValue('NG1 1AA');
    expect(screen.getByText('Tell us where we’re coming')).toBeInTheDocument();

    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    expect(form).toHaveTextContent('Enter the first line of the address.');
    expect(api.addresses).toEqual([]);

    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    await user.type(within(form).getByLabelText(/Parking, access or pets/), 'Friendly dog');
    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
    expect(api.addresses).toEqual([
      { line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA', accessNotes: 'Friendly dog' },
    ]);
    expect(screen.getByText('Address saved')).toBeInTheDocument();
  });

  it('says what is wrong when the postcode is outside the area the quote was priced for', async () => {
    const user = userEvent.setup();
    const api = portalApi(paid());
    api.refuseAddress = 'address_outside_quote';
    render(
      <Holder>
        <BookedSheet
          view={api.page}
          client={api.client}
          onChanged={() => undefined}
          paidFor={null}
          waitedTooLong={false}
          onClose={() => undefined}
        />
      </Holder>,
    );
    const form = screen.getByRole('form', { name: 'Where are we coming?' });
    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    expect(await within(form).findByText(/outside the area your quote was priced for/)).toBeInTheDocument();
  });

  it('records the address asked, the field sent back and the save, but never what was typed', async () => {
    const user = userEvent.setup();
    const api = portalApi(paid());
    const steps: QuotePageInteraction[] = [];
    render(
      <Holder>
        <Live api={api}>
          {(view, changed) => (
            <BookedSheet
              view={view}
              client={api.client}
              onChanged={changed}
              track={(step) => steps.push(step)}
              paidFor={null}
              waitedTooLong={false}
              onClose={() => undefined}
            />
          )}
        </Live>
      </Holder>,
    );
    const form = screen.getByRole('form', { name: 'Where are we coming?' });
    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
    expect(steps).toEqual([
      { name: 'address_asked' },
      { name: 'address_invalid', field: 'line1' },
      { name: 'address_saved' },
    ]);
    expect(JSON.stringify(steps)).not.toMatch(/Fiction Row|Nottingham|NG1/);
  });

  it('records an address save that got no answer', async () => {
    const user = userEvent.setup();
    const api = portalApi(paid());
    api.client.serviceAddress = async () => {
      throw new QuoteFailure(0, 'unreachable');
    };
    const steps: QuotePageInteraction[] = [];
    render(
      <Holder>
        <BookedSheet
          view={api.page}
          client={api.client}
          onChanged={() => undefined}
          track={(step) => steps.push(step)}
          paidFor={null}
          waitedTooLong={false}
          onClose={() => undefined}
        />
      </Holder>,
    );
    const form = screen.getByRole('form', { name: 'Where are we coming?' });
    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    await waitFor(() =>
      expect(steps).toContainEqual({ name: 'page_error', at: 'address', reason: 'unreachable' }),
    );
    expect(steps.map((step) => step.name)).not.toContain('address_saved');
  });

  it('asks it on Handy AI’s booked screen too, before any handyman has the job', async () => {
    const api = portalApi(
      paid({ booking: { days: [], slot: null, paidPence: 6_900, balancePence: 13_500, invoiceUrl: null } }),
    );
    render(
      <Holder>
        <PicksBooked
          view={api.page}
          client={api.client}
          onChanged={() => undefined}
          booked={{
            kind: 'instant',
            day: '2026-10-09',
            slot: 'am',
            doneBy: null,
            priority: false,
            handyman: null,
          }}
        />
      </Holder>,
    );
    expect(screen.getByRole('form', { name: 'Where are we coming?' })).toBeInTheDocument();
    expect(screen.getByText('Your handyman can take the job once we have it.')).toBeInTheDocument();
    // Her portal is beneath: what she paid at a glance; who and when are the screen's own, above.
    const glance = screen.getByRole('region', { name: 'At a glance' });
    expect(glance).toHaveTextContent('£69');
    expect(glance).not.toHaveTextContent(/Day to be confirmed|Who/);
    // One address form, not two.
    expect(screen.getAllByRole('form')).toHaveLength(1);
  });
});

describe('the portal', () => {
  const portal = (api: Portal) =>
    render(
      <Holder>
        <Live api={api}>
          {(view, changed) => <Portal view={view} client={api.client} onChanged={changed} />}
        </Live>
      </Holder>,
    );

  it('shows her booking at a glance, with what is included', async () => {
    const user = userEvent.setup();
    portal(portalApi(paid()));
    const glance = screen.getByRole('region', { name: 'At a glance' });
    expect(glance).toHaveTextContent('Alex');
    expect(glance).toHaveTextContent('Fri 9 Oct, morning');
    expect(glance).toHaveTextContent('£135 after the job');
    await user.click(within(glance).getByRole('button', { name: 'What’s included' }));
    expect(within(glance).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it('shows her address and notes back, and changes them until he sets off', async () => {
    const user = userEvent.setup();
    const api = portalApi(
      paid({
        visitAddress: {
          address: { line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' },
          postcode: 'NG1 1AA',
          accessNotes: 'Side gate',
          editable: true,
        },
      }),
    );
    portal(api);
    const where = screen.getByRole('region', { name: 'Where we’re coming' });
    expect(where).toHaveTextContent('7 Fiction Row, Nottingham, NG1 1AA');
    expect(where).toHaveTextContent('Side gate');
    await user.click(within(where).getByRole('button', { name: 'Change address or notes' }));
    const form = screen.getByRole('form', { name: 'Where are we coming?' });
    expect(within(form).getByLabelText('Address line 1')).toHaveValue('7 Fiction Row');
    const notes = within(form).getByLabelText(/Parking, access or pets/);
    await user.clear(notes);
    await user.type(notes, 'Park on the drive');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Where we’re coming' })).toHaveTextContent(
        'Park on the drive',
      ),
    );
  });

  it('says to message the team once he is on his way', () => {
    portal(
      portalApi(
        paid({
          visit: 'on_the_way',
          visitAddress: {
            address: { line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' },
            postcode: 'NG1 1AA',
            accessNotes: null,
            editable: false,
          },
        }),
      ),
    );
    const where = screen.getByRole('region', { name: 'Where we’re coming' });
    expect(within(where).queryByRole('button')).toBeNull();
    expect(where).toHaveTextContent('message the team');
  });

  it('adds photos or videos for the handyman', async () => {
    const user = userEvent.setup();
    const api = portalApi(paid());
    portal(api);
    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'tap.jpg', { type: 'image/jpeg' });
    await user.upload(screen.getByLabelText('Add photos or videos'), photo);
    await waitFor(() => expect(api.uploads).toHaveLength(1));
    expect(await screen.findByRole('button', { name: /Photo 1 of 1/ })).toBeInTheDocument();
  });

  it('shows the cancellation terms before she confirms, then that it is cancelled', async () => {
    const user = userEvent.setup();
    const api = portalApi(paid());
    portal(api);
    expect(screen.queryByText(/comes back to your card/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cancel booking' }));
    expect(screen.getByText('Cancel now and the £69 you paid comes back to your card.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep my booking' }));
    expect(api.cancels).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Cancel booking' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel my booking' }));
    await waitFor(() => expect(api.cancels).toEqual([{ refundPence: 6_900 }]));
    expect(await screen.findByRole('heading', { name: 'Booking cancelled' })).toBeInTheDocument();
    expect(screen.getByText(/£69 refund is on its way to your card/)).toBeInTheDocument();
  });

  it('messages the team on WhatsApp', () => {
    portal(portalApi(paid()));
    expect(screen.getByRole('link', { name: 'Message the team' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/wa\.me\//),
    );
  });
});
