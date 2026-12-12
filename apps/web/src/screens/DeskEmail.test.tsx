// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: uuid(n),
  from: 'sam@supplier.example.invalid',
  fromName: 'Sam Supplier',
  to: ['maintenance@handyservices.app'],
  subject: `Subject ${n}`,
  receivedAt: minutesAgo(60 * n),
  unread: false,
  unverified: false,
  attachmentCount: 0,
  ...over,
});

const DESK = {
  ...answer('me', meAs('operator')),
  ...answer('deskExceptions', { items: [] }),
  ...answer('deskHome', emptyDeskHome()),
  ...answer('settingProposals', { proposals: [] }),
};
const emailTab = async () =>
  within(await screen.findByRole('region', { name: 'Activity' })).getByRole('button', { name: /^Email/ });

beforeEach(() => localStorage.clear());

// Ruling 290: the email log is a tab of Today's Activity, and its old address opens that tab.
it('lists the kept email newest first with its unread mark, and the tab counts the unread', async () => {
  renderApp({
    at: '/desk/email',
    answers: {
      ...DESK,
      ...answer('deskEmail', {
        emails: [item(1, { unread: true, attachmentCount: 2 }), item(2), item(3, { unverified: true })],
        unread: 1,
      }),
    },
  });
  const list = await screen.findByRole('list', { name: 'Email' });
  const rows = within(list).getAllByRole('listitem');
  expect(rows.map((row) => within(row).getByText(/^Subject \d$/).textContent)).toEqual([
    'Subject 1',
    'Subject 2',
    'Subject 3',
  ]);
  expect(rows[0]).toHaveTextContent('Unread');
  expect(rows[0]).toHaveTextContent('2 attached');
  expect(rows[1]).not.toHaveTextContent('Unread');
  expect(rows[2]).toHaveTextContent('Unverified');
  const tab = await emailTab();
  expect(tab).toHaveAttribute('aria-pressed', 'true');
  expect(tab).toHaveAccessibleName('Email 1 unread');
});

it('opens one email with its words, its attachment and a link to the customer, and marks it read', async () => {
  const { calls } = renderApp({
    at: '/desk/email',
    answers: {
      ...DESK,
      ...answer('deskEmail', { emails: [item(1, { unread: true })], unread: 1 }),
      ...answer(
        'deskEmailOne',
        {
          ...item(1, { unread: true, attachmentCount: 1, unverified: true }),
          cc: [],
          text: 'Please find the invoice.',
          attachments: [
            {
              filename: 'invoice.pdf',
              contentType: 'application/pdf',
              size: 20480,
              url: 'https://files.example.invalid/x',
            },
          ],
          customer: { partyId: uuid(50), name: 'Pat Customer', jobId: uuid(60) },
        },
        { emailId: uuid(1) },
      ),
      ...answer('deskEmailRead', { ok: true }, { emailId: uuid(1) }),
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Subject 1/ }));
  const sheet = await screen.findByRole('region', { name: 'Email' });
  expect(await within(sheet).findByText('Please find the invoice.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'invoice.pdf' })).toHaveAttribute(
    'href',
    'https://files.example.invalid/x',
  );
  expect(screen.getByRole('link', { name: 'Pat Customer' })).toHaveAttribute(
    'href',
    `/desk/jobs/${uuid(60)}`,
  );
  expect(screen.getByText(/failed both SPF and DKIM/)).toBeInTheDocument();
  await waitFor(() =>
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: expect.stringContaining(`/v1/desk/email/${uuid(1)}/read`),
    }),
  );
});

it('says so when nothing has been kept, and the tab carries no count', async () => {
  renderApp({ at: '/desk/email', answers: { ...DESK, ...answer('deskEmail', { emails: [], unread: 0 }) } });
  expect(await screen.findByText('No email yet.')).toBeInTheDocument();
  expect(await emailTab()).toHaveAccessibleName('Email');
});

it('is not offered to someone without the email capability', async () => {
  renderApp({ at: '/desk/email', answers: { ...answer('me', meAs('contractor')) } });
  await waitFor(() => expect(screen.queryByRole('list', { name: 'Email' })).not.toBeInTheDocument());
  expect(screen.queryByText('No email yet')).not.toBeInTheDocument();
});
