// @vitest-environment jsdom
/**
 * A homeowner's page in Your homes, opened on their private link. Intent: the approved homeowner-portal
 * plan: a homeowner sees Home (next visit, who is coming), Jobs, Your home and Account; "Message Handy"
 * opens their own chat with the job named; they may leave. Invented people, Ofcom drama numbers.
 */
import { API_ROUTES, LANDLORD_SESSION_API_PATH, type MyPortalView } from '@handy-os/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { answer, fakeApi, type Answers } from '../test/harness';
import { LandlordApp } from '../landlord/LandlordApp';

const TOKEN = 'A'.repeat(22) + 'b'.repeat(22);
const JOB = '00000000-0000-4000-8000-000000000951';
const view: MyPortalView = {
  name: 'Marguerite Holloway',
  whatsapp: '+447700900951',
  next: { jobId: JOB, title: 'Fix the dripping kitchen tap', day: '2026-10-08', handyman: 'Sam' },
  jobs: [
    {
      jobId: JOB,
      title: 'Fix the dripping kitchen tap',
      address: '3 Test Street, Nottingham, NG1 1AA',
      state: 'booked',
      day: '2026-10-08',
      handyman: 'Sam',
      paidPence: 4500,
      quotePath: '/quote/abc',
      invoice: null,
      photos: [],
      createdAt: '2026-10-01T09:00:00.000Z',
    },
  ],
  homes: [
    {
      propertyId: '00000000-0000-4000-8000-000000000952',
      address: '3 Test Street, Nottingham, NG1 1AA',
      accessNotes: 'Side gate is open',
      parkingNotes: null,
      editable: true,
    },
  ],
};
const linked = (): Answers => ({
  [`POST ${LANDLORD_SESSION_API_PATH}`]: { ok: true, portal: true },
  ...answer('myPortal', view),
  [`POST ${API_ROUTES.myPortalLeave.path}`]: { ok: true },
  [`DELETE ${LANDLORD_SESSION_API_PATH}`]: { ok: true },
});

function open(at: string) {
  const api = fakeApi(linked());
  const location = memoryLocation({ path: at, record: true });
  render(
    <Router hook={location.hook}>
      <LandlordApp
        token={at.startsWith('/landlord/') ? TOKEN : undefined}
        api={{ fetch: api.fetch }}
        heldPortal={at.startsWith('/landlord/') ? undefined : view}
      />
    </Router>,
  );
  return { calls: api.calls, path: () => location.history?.at(-1) };
}

describe('a homeowner’s private link', () => {
  it('opens Your homes with the next visit, who is coming, and a Message Handy that names the job', async () => {
    open(`/landlord/${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Hello Marguerite' })).toBeInTheDocument();
    expect(screen.getByText(/Sam is coming/)).toBeInTheDocument();
    const message = screen.getAllByRole('link', { name: 'Message Handy' })[0]!;
    const href = new URL(message.getAttribute('href')!);
    expect(href.pathname).toBe('/447700900951');
    expect(href.searchParams.get('text')).toBe(
      'About my job: Fix the dripping kitchen tap at 3 Test Street, Nottingham, NG1 1AA. ',
    );
    // A homeowner has no landlord's tabs.
    const tabs = within(screen.getByRole('navigation', { name: 'Your homes' }));
    expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Home',
      'Jobs',
      'Your home',
      'Account',
    ]);
    expect(screen.queryByText('Plan')).not.toBeInTheDocument();
  });

  it('opens each job on its own link', async () => {
    const { calls } = open('/my-homes/jobs');
    const job = await screen.findByRole('link', { name: 'Open this job' });
    expect(job).toHaveAttribute('href', '/quote/abc');
    expect(calls.some((call) => call.method === 'POST' && call.path.includes('/access'))).toBe(false);
  });

  it('leaves only after a second press and then ends the session on this device', async () => {
    const { calls } = open('/my-homes/account');
    await userEvent.click(await screen.findByRole('button', { name: 'Leave Your homes' }));
    expect(calls.filter((call) => call.path === API_ROUTES.myPortalLeave.path)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, close my account' }));
    expect(await screen.findByText('You have closed your private page')).toBeInTheDocument();
    expect(calls.filter((call) => call.path === API_ROUTES.myPortalLeave.path)).toHaveLength(1);
  });
});
