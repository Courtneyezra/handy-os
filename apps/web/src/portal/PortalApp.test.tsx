// @vitest-environment jsdom
/**
 * A homeowner's page in Handy Home, opened on their private link. Intent: the approved homeowner-portal
 * plan: a homeowner sees Home (next visit, who is coming), Jobs, Your home and Account; "Message Handy"
 * opens their own chat with the job named; they may leave. Invented people, Ofcom drama numbers.
 */
import { API_ROUTES, HANDY_HOME_SESSION_API_PATH, type MyPortalView } from '@handy-os/contracts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { answer, fakeApi, refusal, type Answers } from '../test/harness';
import * as analytics from '../analytics/analytics';
import { HandyHomeApp } from './HandyHomeApp';

afterEach(() => vi.restoreAllMocks());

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
      photoCount: 0,
      bookAgain: null,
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
      fromBooking: null,
    },
  ],
  perks: { reminders: 'off' },
};
const FINISHED: MyPortalView['jobs'][number] = {
  ...view.jobs[0]!,
  state: 'done',
  bookAgain: {
    propertyId: '00000000-0000-4000-8000-000000000952',
    handyman: 'Sam',
    started: false,
    accessNotes: 'Side gate is open',
    parkingNotes: null,
  },
};
const again = `${API_ROUTES.myPortalBookAgain.path.replace(':jobId', JOB)}`;
const refusedPortal = (): Answers => ({ [API_ROUTES.myPortal.path]: refusal(403, 'forbidden') });
const linked = (): Answers => ({
  [`POST ${HANDY_HOME_SESSION_API_PATH}`]: { ok: true },
  ...answer('myPortal', view),
  [`POST ${API_ROUTES.myPortalLeave.path}`]: { ok: true },
  [`DELETE ${HANDY_HOME_SESSION_API_PATH}`]: { ok: true },
});

function open(at: string, extra: Answers = {}, held: MyPortalView = view) {
  const answers: Answers = { ...linked(), ...extra };
  const api = fakeApi(answers);
  const location = memoryLocation({ path: at, record: true });
  const onLink = at === `/handy-home/${TOKEN}`;
  render(
    <Router hook={location.hook}>
      <HandyHomeApp
        token={onLink ? TOKEN : undefined}
        api={{ fetch: api.fetch }}
        held={onLink ? undefined : held}
      />
    </Router>,
  );
  return { calls: api.calls, answers, path: () => location.history?.at(-1) };
}

describe('a homeowner’s private link', () => {
  it('opens Handy Home with the next visit, who is coming, and a Message Handy that names the job', async () => {
    open(`/handy-home/${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Hello Marguerite' })).toBeInTheDocument();
    expect(screen.getByText(/Sam is coming/)).toBeInTheDocument();
    const message = screen.getAllByRole('link', { name: 'Message Handy' })[0]!;
    const href = new URL(message.getAttribute('href')!);
    expect(href.pathname).toBe('/447700900951');
    expect(href.searchParams.get('text')).toBe(
      'About my job: Fix the dripping kitchen tap at 3 Test Street, Nottingham, NG1 1AA. ',
    );
    // A homeowner has no landlord's tabs.
    const tabs = within(screen.getByRole('navigation', { name: 'Handy Home' }));
    expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Home',
      'Jobs',
      'Your home',
      'Account',
    ]);
    expect(screen.queryByText('Plan')).not.toBeInTheDocument();
  });

  // Intent: the approved homeowner-portal plan, "Message Handy ... no WhatsApp number: no link".
  it('shows no Message Handy link on any tab when no WhatsApp number is on record', async () => {
    open(`/handy-home/${TOKEN}`, answer('myPortal', { ...view, whatsapp: null }));
    expect(await screen.findByRole('heading', { name: 'Hello Marguerite' })).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Message Handy' })).toHaveLength(0);
    await userEvent.click(screen.getByRole('link', { name: 'Jobs' }));
    expect(await screen.findByText('Fix the dripping kitchen tap')).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Message Handy' })).toHaveLength(0);
    await userEvent.click(screen.getByRole('link', { name: 'Account' }));
    expect(await screen.findByRole('heading', { name: 'Leave Handy Home' })).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Message Handy' })).toHaveLength(0);
  });

  it('opens each job on its own link', async () => {
    const { calls } = open('/handy-home/jobs');
    const job = await screen.findByRole('link', { name: 'Open this job' });
    expect(job).toHaveAttribute('href', '/quote/abc');
    expect(calls.some((call) => call.method === 'POST' && call.path.includes('/access'))).toBe(false);
  });

  it('leaves only after a second press and then ends the session on this device', async () => {
    const { calls } = open('/handy-home/account');
    await userEvent.click(await screen.findByRole('button', { name: 'Leave Handy Home' }));
    expect(calls.filter((call) => call.path === API_ROUTES.myPortalLeave.path)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, close my account' }));
    expect(await screen.findByText('You have closed your private page')).toBeInTheDocument();
    expect(calls.filter((call) => call.path === API_ROUTES.myPortalLeave.path)).toHaveLength(1);
  });

  it('marks a paid job that was cancelled as Cancelled, not as booked', async () => {
    const cancelled: MyPortalView = {
      ...view,
      next: null,
      jobs: [{ ...view.jobs[0]!, state: 'cancelled', day: null, handyman: null }],
    };
    open('/handy-home/jobs', answer('myPortal', cancelled), cancelled);
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(screen.queryByText(/Sam is coming/)).not.toBeInTheDocument();
  });

  it('takes the private page off the screen when the read is refused as forbidden', async () => {
    open(`/handy-home/${TOKEN}`, refusedPortal());
    expect(await screen.findByText('Your private page has closed')).toBeInTheDocument();
    expect(screen.queryByText('Fix the dripping kitchen tap')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Hello Marguerite' })).not.toBeInTheDocument();
  });

  it('shows a saved home as the answer gives it, with no second read of the page', async () => {
    const { calls } = open('/handy-home/home', {
      [`POST /v1/handy-home/portal/homes/${view.homes[0]!.propertyId}/access`]: {
        ...view.homes[0]!,
        accessNotes: 'Key safe by the porch',
        parkingNotes: 'Front drive',
      },
    });
    const box = await screen.findByRole('textbox', { name: 'Getting in' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Key safe by the porch');
    const reads = calls.filter((call) => call.path === API_ROUTES.myPortal.path).length;
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved for every visit');
    // Leave and come back: the form is built again from what the page holds, which is the answer.
    const tabs = within(screen.getByRole('navigation', { name: 'Handy Home' }));
    await userEvent.click(tabs.getByRole('link', { name: 'Jobs' }));
    await userEvent.click(tabs.getByRole('link', { name: 'Your home' }));
    expect(await screen.findByRole('textbox', { name: 'Getting in' })).toHaveValue('Key safe by the porch');
    expect(screen.getByRole('textbox', { name: 'Parking' })).toHaveValue('Front drive');
    expect(calls.filter((call) => call.path === API_ROUTES.myPortal.path)).toHaveLength(reads);
  });

  it('takes a page that was read off the screen when a later read is refused as forbidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { answers } = open(`/handy-home/${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Hello Marguerite' })).toBeInTheDocument();
    answers[API_ROUTES.myPortal.path] = refusal(403, 'forbidden');
    // The page's own half-minute read.
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();
    expect(await screen.findByText('Your private page has closed')).toBeInTheDocument();
    expect(screen.queryByText('Fix the dripping kitchen tap')).not.toBeInTheDocument();
  });

  it('offers the words left on a booked page for confirmation, and says they were for one visit', async () => {
    const withWords: MyPortalView = {
      ...view,
      homes: [
        {
          ...view.homes[0]!,
          accessNotes: null,
          fromBooking: { accessNotes: 'Key under the pot', parkingNotes: 'Drive' },
        },
      ],
    };
    open('/handy-home/home', answer('myPortal', withWords), withWords);
    expect(await screen.findByRole('note')).toHaveTextContent('for that visit only');
    expect(screen.getByRole('textbox', { name: 'Getting in' })).toHaveValue('Key under the pot');
    expect(screen.getByRole('textbox', { name: 'Parking' })).toHaveValue('Drive');
  });

  it('reads a job’s photos only while the Jobs history is on screen', async () => {
    const done: MyPortalView = {
      ...view,
      next: null,
      jobs: [{ ...view.jobs[0]!, state: 'done', photoCount: 2 }],
    };
    const photosPath = API_ROUTES.myPortalPhotos.path.replace(':jobId', JOB);
    const { calls } = open(
      '/handy-home',
      {
        ...answer('myPortal', done),
        [photosPath]: { photos: [{ url: '/p/1.jpg' }, { url: '/p/2.jpg' }] },
      },
      done,
    );
    expect(await screen.findByRole('heading', { name: 'No visit booked' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path === photosPath)).toHaveLength(0);
    await userEvent.click(
      within(screen.getByRole('navigation', { name: 'Handy Home' })).getByRole('link', { name: 'Jobs' }),
    );
    expect(await screen.findAllByRole('img', { name: 'Finished work' })).toHaveLength(2);
    expect(calls.filter((call) => call.path === photosPath)).toHaveLength(1);
  });

  it('reads a job’s photos only once its card is on screen, renews them while it is, and stops when it leaves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const watching: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          watching.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const done: MyPortalView = {
      ...view,
      next: null,
      jobs: [{ ...view.jobs[0]!, state: 'done', photoCount: 1 }],
    };
    const photosPath = API_ROUTES.myPortalPhotos.path.replace(':jobId', JOB);
    const { calls } = open(
      '/handy-home/jobs',
      { ...answer('myPortal', done), [photosPath]: { photos: [{ url: '/p/1.jpg' }] } },
      done,
    );
    expect(await screen.findByText('Done')).toBeInTheDocument();
    expect(calls.filter((call) => call.path === photosPath)).toHaveLength(0);
    act(() => watching.forEach((callback) => callback([{ isIntersecting: true }])));
    expect(await screen.findAllByRole('img', { name: 'Finished work' })).toHaveLength(1);
    expect(calls.filter((call) => call.path === photosPath)).toHaveLength(1);
    // Their addresses last ten minutes: on screen they are read again before then.
    await vi.advanceTimersByTimeAsync(8 * 60_000 + 1_000);
    await waitFor(() => expect(calls.filter((call) => call.path === photosPath)).toHaveLength(2));
    // Off screen nothing is read, however long the page stays open.
    act(() => watching.forEach((callback) => callback([{ isIntersecting: false }])));
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(calls.filter((call) => call.path === photosPath)).toHaveLength(2);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('counts a visit once the page has opened, and not when the read is refused', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    open(`/handy-home/${TOKEN}`, refusedPortal());
    expect(await screen.findByText('Your private page has closed')).toBeInTheDocument();
    expect(counted).not.toHaveBeenCalled();
    cleanup();
    open(`/handy-home/${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Hello Marguerite' })).toBeInTheDocument();
    expect(counted.mock.calls).toEqual([['portal_visit']]);
  });

  // Intent: the approved perks answer, "Book again in one tap from Handy Home, address and access notes
  // filled in, the last handyman offered first".
  it('books a finished job again in one tap, naming the address, the getting-in words and the handyman, and counts it', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    const { calls } = open(
      '/handy-home/jobs',
      {
        ...answer('myPortal', { ...view, jobs: [FINISHED] }),
        [`POST ${again}`]: { jobId: '00000000-0000-4000-8000-000000000960', created: true },
      },
      { ...view, jobs: [FINISHED] },
    );
    const card = await screen.findByRole('region', { name: /Book .* again/ });
    expect(card).toHaveTextContent('3 Test Street, Nottingham, NG1 1AA');
    expect(card).toHaveTextContent('Getting in: Side gate is open');
    expect(card).toHaveTextContent('Sam is asked first');
    await userEvent.type(within(card).getByLabelText(/Anything different/), 'Now the bathroom tap too');
    await userEvent.click(within(card).getByRole('button', { name: 'Book again' }));
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent('We have it'));
    expect(calls.filter((call) => call.method === 'POST' && call.path === again)).toEqual([
      expect.objectContaining({ body: { note: 'Now the bathroom tap too' } }),
    ]);
    expect(counted).toHaveBeenCalledWith('portal_book_again');
  });

  it('offers no Book again on a job that is not finished, and no second tap on one already started', async () => {
    open('/handy-home/jobs');
    await screen.findByRole('link', { name: 'Open this job' });
    expect(screen.queryByRole('button', { name: 'Book again' })).not.toBeInTheDocument();
    cleanup();
    const started = { ...FINISHED, bookAgain: { ...FINISHED.bookAgain!, started: true } };
    open('/handy-home/jobs', answer('myPortal', { ...view, jobs: [started] }), { ...view, jobs: [started] });
    expect(await screen.findByText(/We have it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Book again' })).not.toBeInTheDocument();
  });

  // Intent: the review's finding that Home must not say reminders are coming while nothing can be sent.
  it('says the reminders have not started where the account said yes but none can go yet', async () => {
    const waiting = { ...view, perks: { reminders: 'waiting' as const } };
    open('/handy-home', answer('myPortal', waiting), waiting);
    expect(
      await screen.findByText(/not started sending seasonal maintenance reminders yet/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/You get an occasional seasonal/)).not.toBeInTheDocument();
  });

  // Intent: the words saved on Your home are the ones the Book again card names, without a second read.
  it('names the getting-in words just saved on the home on the finished job’s card', async () => {
    const stale = { ...FINISHED, bookAgain: { ...FINISHED.bookAgain!, accessNotes: null } };
    const staleView = { ...view, jobs: [stale], homes: [{ ...view.homes[0]!, accessNotes: null }] };
    const saved = { ...view.homes[0]!, accessNotes: 'Key under the blue pot' };
    open(
      '/handy-home/home',
      {
        ...answer('myPortal', staleView),
        [`POST /v1/handy-home/portal/homes/${saved.propertyId}/access`]: saved,
      },
      staleView,
    );
    await userEvent.type(await screen.findByLabelText('Getting in'), 'Key under the blue pot');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Saved for every visit/);
    await userEvent.click(screen.getByRole('link', { name: 'Jobs' }));
    expect(await screen.findByRole('region', { name: /again$/ })).toHaveTextContent(
      'Getting in: Key under the blue pot',
    );
  });
});
