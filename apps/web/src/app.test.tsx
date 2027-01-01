// @vitest-environment jsdom
/** Who sees what: the sign-in, the navigation a person's capabilities give them, and the screens behind it. */
import { BUSINESS_HEADER, type PipelineCard } from '@handy-os/contracts';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fakeSignedIn } from './session/fake';
import {
  BUSINESS_ID,
  emptyDeskHome,
  emptyFounderView,
  job,
  meAs,
  minutesAgo,
  offerCard,
} from './test/fixtures';
import { answer, refusal, renderApp } from './test/harness';

const CUSTOMER = '00000000-0000-4000-8000-000000000800';
const mainNav = () => screen.getByRole('navigation', { name: 'Main' });
const viewsNav = () => screen.getByRole('navigation', { name: 'Desk views' });
const navLabels = () =>
  within(mainNav())
    .getAllByRole('link')
    .map((link) => link.textContent);

const EMPTY_WORK = answer('handymanWork', { offers: [], quoted: [], booked: [] });
const EMPTY_QUEUE = {
  ...answer('deskExceptions', { items: [] }),
  ...answer('deskHome', emptyDeskHome()),
};

describe('signed out', () => {
  it('shows the provider’s sign-in and asks the API nothing', () => {
    const { calls } = renderApp({ session: { status: 'signed_out' } });
    expect(screen.getByText('Sign in with the fake provider')).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('shows that it is loading while the provider has not said who is there', () => {
    const { calls } = renderApp({ session: { status: 'loading' } });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(calls).toEqual([]);
  });
});

describe('a handyman', () => {
  const answers = {
    ...answer('me', meAs('contractor', 'Test Handyman')),
    ...EMPTY_WORK,
    ...answer('handymanInbox', { conversations: [] }),
  };

  it('lands on the Feed, has his work a tab away, and is offered nothing of the desk', async () => {
    const landed = renderApp({ answers: { ...answers, ...answer('feed', { posts: [], next: null }) } });
    expect(await screen.findByText('You are up to date')).toBeInTheDocument();
    expect(landed.path()).toBe('/feed');
    cleanup();
    const { path } = renderApp({ answers, at: '/work' });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(path()).toBe('/work');
    // The top bar is Handy's, not his: no name, no account button. Sign out is on Me.
    expect(screen.getByText('Handy')).toBeInTheDocument();
    expect(screen.queryByText('Test Handyman')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Your account/ })).not.toBeInTheDocument();
    const bar = screen.getByRole('navigation', { name: 'Your app' });
    expect(
      within(bar)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Feed', 'Work', 'Today', 'Messages', 'Me']);
    expect(within(bar).getByRole('link', { name: 'Work' })).toHaveAttribute('aria-current', 'page');
    expect(within(bar).getByRole('link', { name: 'Messages' })).toHaveAttribute('href', '/messages');
    expect(screen.queryByRole('link', { name: /Picks|Profile/ })).not.toBeInTheDocument();
  });

  it('finds no screen at the desk’s addresses, and the desk’s routes are never asked', async () => {
    for (const at of [
      '/desk',
      '/desk/jobs',
      '/desk/payouts',
      '/desk/brief',
      '/desk/quality',
      '/desk/handymen',
      '/desk/item/outside_guardrails%3Aquote-1',
      '/founder',
    ]) {
      const { calls, unmount } = renderApp({ answers, at });
      expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
      expect(calls.map((call) => call.path)).toEqual(['/v1/me']);
      unmount();
    }
  });

  it('sends his credential and names his business with every request', async () => {
    const { calls } = renderApp({ answers, at: '/work' });
    await screen.findByRole('heading', { name: 'My work' });
    // His work reads nothing of the Feed: no handyman sends a quote from it.
    expect(calls.map((call) => call.path).sort()).toEqual(
      ['/v1/handyman/handycam', '/v1/handyman/messages', '/v1/handyman/work', '/v1/me'].sort(),
    );
    for (const call of calls)
      expect(call.headers).toMatchObject({
        authorization: 'Bearer fake-token',
        [BUSINESS_HEADER]: BUSINESS_ID,
      });
  });
});

describe('Ben', () => {
  const answers = { ...answer('me', meAs('operator', 'Test Operator')), ...EMPTY_QUEUE };

  it('lands on what needs him, with every view of the desk in one bar and no menu of pages', async () => {
    const { path } = renderApp({ answers });
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
    expect(path()).toBe('/desk');
    // Ruling 290: the desk is one screen, so its views are the only navigation there is.
    expect(screen.getAllByRole('navigation')).toEqual([viewsNav()]);
    expect(
      within(viewsNav())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Cards', 'Pipeline', 'Team', 'Landlords']);
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/desk/settings');
  });

  it('opens every job on the Pipeline at the address the list of all jobs had', async () => {
    const tile: PipelineCard = {
      key: CUSTOMER,
      place: 'sent',
      jobId: job(2).jobId,
      callerPartyId: null,
      exceptionId: null,
      title: 'Re-grout the bathroom tiles',
      district: 'NG2',
      holder: null,
      standing: 'quote_sent',
      since: minutesAgo(30),
      bookedDay: null,
      slot: null,
      hold: null,
    };
    const { path } = renderApp({
      answers: {
        ...answers,
        ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
        ...answer('deskJobs', { jobs: [] }),
      },
      at: '/desk/jobs',
    });
    expect(await screen.findByRole('button', { name: /Re-grout the bathroom tiles/ })).toBeVisible();
    expect(path()).toBe('/desk/jobs');
    expect(within(viewsNav()).getByRole('link', { name: 'Pipeline' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('finds no screen at the handyman’s address', async () => {
    const { calls } = renderApp({ answers, at: '/work' });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(calls.map((call) => call.path)).toEqual(['/v1/me']);
  });

  // Ruling 290: the pages the desk did not take in are the founder's, whatever their routes allow Ben.
  it.each([
    '/founder',
    '/founder/bookings',
    '/founder/settings',
    '/founder/scoreboard',
    '/desk/cis-return',
    '/desk/quote-page',
    '/desk/feed',
    '/desk/config',
    '/desk/evals',
    '/desk/ladder',
    '/desk/metrics',
    '/desk/queue',
  ])('finds no screen at %s, a page outside the desk, and does not ask for it', async (at) => {
    const { calls } = renderApp({ answers, at });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(calls.map((call) => call.path)).toEqual(['/v1/me']);
  });
});

describe('the founder', () => {
  // PRODUCT.md, who sees what: the founder's pages are one surface, and ruling 290 keeps the desk and
  // the pages that left it within the founder's reach.
  it('lands on the week, with the founder’s pages in the bar and every other page a click away', async () => {
    const { path } = renderApp({
      answers: { ...answer('me', meAs('owner', 'Test Owner')), ...answer('founderView', emptyFounderView()) },
    });
    expect(await screen.findByRole('heading', { name: 'Your week' })).toBeInTheDocument();
    expect(path()).toBe('/founder');
    expect(navLabels()).toEqual(['The week', 'Who books', 'Settings', 'Scoreboard']);
    expect(screen.getByRole('link', { name: 'Desk' })).toHaveAttribute('href', '/desk');

    const others = screen.getByRole('navigation', { name: 'Other pages' });
    await userEvent.click(within(others).getByText('More'));
    expect(
      within(others)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['CIS return', '/desk/cis-return'],
      ['Quote page', '/desk/quote-page'],
      ['Feed', '/desk/feed'],
      ['Config', '/desk/config'],
      ['Evals', '/desk/evals'],
      ['Autonomy', '/desk/ladder'],
      ['Review', '/desk/review'],
      ['Metrics', '/desk/metrics'],
      ['Operate', '/desk/operate'],
      ['Oversee', '/desk/oversee'],
      ['Stuck work', '/desk/queue'],
    ]);
  });
});

describe('the pages that left the desk', () => {
  // The captain's round for the nine other founder screens: one bar from the week to each of them.
  it.each([
    '/desk/cis-return',
    '/desk/quote-page',
    '/desk/feed',
    '/desk/config',
    '/desk/evals',
    '/desk/ladder',
    '/desk/review',
    '/desk/metrics',
    '/desk/queue',
  ])('wears the founder’s bar at %s, with the four pages as its tabs', async (at) => {
    renderApp({ answers: answer('me', meAs('owner', 'Test Owner')), at });
    expect(await screen.findByRole('link', { name: 'Desk' })).toHaveAttribute('href', '/desk');
    expect(navLabels()).toEqual(['The week', 'Who books', 'Settings', 'Scoreboard']);
    expect(screen.getByRole('navigation', { name: 'Other pages' })).toBeInTheDocument();
  });
});

describe('office staff', () => {
  it('keeps the desk and the settings, and is not offered the founder’s week', async () => {
    renderApp({ answers: { ...answer('me', meAs('admin', 'Test Admin')), ...EMPTY_QUEUE } });
    await screen.findByRole('heading', { name: 'Today' });
    expect(screen.getAllByRole('navigation')).toEqual([viewsNav()]);
    expect(screen.queryByRole('link', { name: 'The week' })).not.toBeInTheDocument();
  });
});

describe('someone the business has given nothing to do', () => {
  it('is told their login has not been invited when the API says they are nobody, and can sign out', async () => {
    const signOut = vi.fn(async () => {});
    renderApp({ session: fakeSignedIn({ signOut }), answers: { '/v1/me': refusal(401, 'unauthenticated') } });
    expect(
      await screen.findByRole('heading', { name: 'This login has not been invited' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('is nobody without asking when their login names no business', async () => {
    const { calls } = renderApp({ session: fakeSignedIn({ businessId: null }) });
    expect(
      await screen.findByRole('heading', { name: 'This login has not been invited' }),
    ).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('is shown an empty home when their role opens no screen', async () => {
    renderApp({ answers: answer('me', meAs('customer')) });
    expect(await screen.findByText('Nothing for you here yet')).toBeInTheDocument();
    expect(within(mainNav()).queryAllByRole('link')).toEqual([]);
  });
});

describe('when the API cannot answer', () => {
  it('says so, and asks again on request', async () => {
    const answers: Record<string, unknown> = { '/v1/me': refusal(500, 'internal') };
    const { calls } = renderApp({ answers, at: '/work' });
    expect(await screen.findByRole('heading', { name: 'Handy could not be reached' })).toBeInTheDocument();
    Object.assign(answers, answer('me', meAs('contractor')), EMPTY_WORK);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path === '/v1/me')).toHaveLength(2);
  });
});

describe('signing out', () => {
  it('is beside the title on the handyman’s Me', async () => {
    const signOut = vi.fn(async () => {});
    renderApp({
      session: fakeSignedIn({ signOut }),
      at: '/me',
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('handymanWork', { offers: [offerCard(1)], quoted: [], booked: [] }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'Me' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledOnce();
  });
});
