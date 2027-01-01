// @vitest-environment jsdom
/**
 * HandyCam in the handyman app (HAO-2059 part handycam-button). The captain chose the button in the
 * bar's centre slot with Me as a round button at the top right, a menu of Amend job, a list of his
 * assigned jobs that skips itself when he is on site, and a camera that opens full screen and films
 * for up to 3 minutes; with the setting off the bar is as it was.
 */
import type { HandycamCustomer, HandycamJob, HandycamView } from '@handy-os/contracts';
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, sheet } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
import { standInCamera } from '../test/recorder';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const TAP = { jobId: sheet().job.jobId };
const LATER_ID = job(2).jobId;
const DOC = '00000000-0000-4000-8000-000000000891';
const EXTRA_ID = '00000000-0000-4000-8000-000000000880';
const MADE = {
  jobId: '00000000-0000-4000-8000-000000000a77',
  siteQuoteId: '00000000-0000-4000-8000-000000000a78',
};
const SITE_DOC = '00000000-0000-4000-8000-000000000892';

const adaHome = (over: Partial<HandycamCustomer> = {}): HandycamCustomer => ({
  fromJobId: TAP.jobId,
  customerName: 'Ada Example',
  address: '2 Test Street, Nottingham, NG1 2BB',
  day: '2026-10-07',
  today: true,
  ...over,
});

const grout = (over: Partial<HandycamJob> = {}): HandycamJob => ({
  jobId: TAP.jobId,
  title: 'Re-grout the bathroom tiles',
  customerName: 'Ada Example',
  address: '2 Test Street, Nottingham, NG1 2BB',
  day: '2026-10-07',
  today: true,
  slot: 'am',
  step: null,
  ...over,
});
const shelf = (): HandycamJob => ({
  jobId: LATER_ID,
  title: 'Fit a shelf',
  customerName: 'Bob Example',
  address: '9 Other Road, Nottingham, NG1 1AA',
  day: '2026-10-09',
  today: false,
  slot: 'pm',
  step: null,
});

const booked = sheet({ job: job(1, { stage: 'scheduled', title: 'Re-grout the bathroom tiles' }) });

const base = (view: HandycamView): Record<string, unknown> => ({
  ...answer('me', meAs('contractor', 'Test Handyman')),
  ...answer('handymanWork', { offers: [], quoted: [], booked: [] }),
  ...answer('handymanInbox', { conversations: [] }),
  ...answer('feed', { posts: [], next: null }),
  ...answer('handymanHandycam', view),
  ...answer('jobSheet', booked, { jobId: TAP.jobId }),
  ...answer('jobProgress', { step: 'on_my_way', words: 'On my way.' }, TAP),
  ...answer('jobExtraWork', { extraWorkId: EXTRA_ID, status: 'pricing' }, TAP),
  ...answer(
    'jobFileUpload',
    {
      documentId: DOC,
      uploadUrl: 'https://files.example.invalid/upload',
      headers: { 'content-type': 'video/mp4' },
    },
    TAP,
  ),
  ...answer(
    'jobFileStored',
    { documentId: DOC, durability: 'stored', url: null },
    { ...TAP, documentId: DOC },
  ),
});

const siteBase = (customers: HandycamCustomer[]) => ({
  ...on([grout()], customers),
  ...answer('jobSiteQuoteStart', MADE, TAP),
  ...answer('jobSiteQuote', { siteQuoteId: MADE.siteQuoteId, status: 'pricing' }, { jobId: MADE.jobId }),
  ...answer(
    'handymanSiteQuote',
    {
      ...MADE,
      customerName: 'Ada Example',
      address: '2 Test Street, Nottingham, NG1 2BB',
      status: 'pricing',
      work: [],
      offer: 'none',
      offerEndsAt: null,
    },
    { jobId: MADE.jobId },
  ),
  ...answer(
    'jobFileUpload',
    {
      documentId: SITE_DOC,
      uploadUrl: 'https://files.example.invalid/upload',
      headers: { 'content-type': 'video/mp4' },
    },
    { jobId: MADE.jobId },
  ),
  ...answer(
    'jobFileStored',
    { documentId: SITE_DOC, durability: 'stored', url: null },
    { jobId: MADE.jobId, documentId: SITE_DOC },
  ),
});

const on = (jobs: HandycamJob[], customers: HandycamCustomer[] = []) =>
  base({ enabled: true, jobs, customers });
const bar = () => screen.getByRole('navigation', { name: 'Your app' });
const open = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Amend job' }));
};
const bodies = (calls: { path: string; body?: unknown }[], ending: string) =>
  calls.filter((call) => call.path.endsWith(ending)).map((call) => call.body);

describe('with the setting on', () => {
  it('puts HandyCam in the middle of the bar and Me at the top right, on every screen', async () => {
    for (const at of ['/work', '/feed', '/messages']) {
      const { unmount } = renderApp({ at, answers: on([grout()]) });
      const button = await screen.findByRole('button', { name: 'HandyCam' });
      const labels = [...bar().children].map(
        (child) => (child as HTMLElement).textContent || (child.querySelector('button')?.ariaLabel ?? ''),
      );
      expect(labels).toEqual(['Feed', 'Work', 'HandyCam', 'Today', 'Messages']);
      expect(bar().children[2]).toContainElement(button);
      expect(within(bar()).queryByRole('link', { name: 'Me' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Me' })).toHaveAttribute('href', '/me');
      unmount();
    }
  });

  it('opens a small menu with New quote and Amend job', async () => {
    renderApp({ at: '/work', answers: on([grout()]) });
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    const menu = screen.getByRole('menu', { name: 'HandyCam' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['New quote', 'Amend job']);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lists today first, asks where he is for today’s job and opens no camera for a later one', async () => {
    standInCamera();
    renderApp({ at: '/work', answers: on([grout(), shelf()]) });
    await open();
    const list = screen.getByRole('list', { name: 'Your jobs' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByText(/Re-grout|Fit a shelf/).textContent)).toEqual([
      'Re-grout the bathroom tiles',
      'Fit a shelf',
    ]);
    expect(
      within(rows[0]!).getByRole('button', { name: 'I’m at 2 Test Street, Nottingham, NG1 2BB' }),
    ).toBeVisible();
    expect(within(rows[1]!).getByText('Amend on the day.')).toBeVisible();
    expect(within(rows[1]!).queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Camera preview')).toBeNull();
  });

  it('records his arrival through the progress route, then films the find and lands on the job’s page', async () => {
    standInCamera();
    const { calls, path } = renderApp({ at: '/work', answers: on([grout()]) });
    await open();
    await userEvent.click(screen.getByRole('button', { name: /^I’m at 2 Test Street/ }));
    expect(await screen.findByLabelText('Camera preview')).toBeInTheDocument();
    expect(bodies(calls, '/progress')).toEqual([{ step: 'on_my_way' }, { step: 'arrived' }]);
    expect(screen.getByRole('status')).toHaveTextContent('Recording 0:00 of 3:00');
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(await screen.findByText('Video added')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(bodies(calls, '/extra-work')).toEqual([{ videoId: DOC }]));
    expect(bodies(calls, '/files')[0]).toMatchObject({ kind: 'extra_work_video' });
    await waitFor(() => expect(path()).toBe(`/jobs/${TAP.jobId}/handycam`));
  });

  it('skips the list when he is on site and goes straight to that job’s camera', async () => {
    standInCamera();
    const { calls } = renderApp({ at: '/work', answers: on([grout({ step: 'arrived' }), shelf()]) });
    await open();
    expect(await screen.findByLabelText('Camera preview')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Your jobs' })).toBeNull();
    expect(bodies(calls, '/progress')).toEqual([]);
  });

  it('sets off first when he has not, and only arrives when he already has', async () => {
    standInCamera();
    const { calls } = renderApp({ at: '/work', answers: on([grout({ step: 'on_my_way' })]) });
    await open();
    await userEvent.click(screen.getByRole('button', { name: /^I’m at/ }));
    await screen.findByLabelText('Camera preview');
    expect(bodies(calls, '/progress')).toEqual([{ step: 'arrived' }]);
  });

  it('tells him how to allow the camera in his phone’s settings when it is refused', async () => {
    standInCamera({ refused: true });
    renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Settings.*Safari.*Camera and Microphone/);
  });

  // HAO-2059 part voice-only: Voice only on the camera screen, a note of up to 3 minutes, photos optional.
  it('offers Voice only on the camera screen and sends the note with its length as a job file', async () => {
    const { tracks } = standInCamera();
    const { calls, path } = renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    await open();
    expect(await screen.findByLabelText('Camera preview')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Voice only' }));
    // The camera is let go of, and the note records for the same 3 minutes.
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(screen.queryByLabelText('Camera preview')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Record voice note' }));
    expect(screen.getByRole('status')).toHaveTextContent('Recording 0:00 of 3:00');
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(await screen.findByText('Voice note added')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() =>
      expect(bodies(calls, '/extra-work')).toEqual([{ voiceId: DOC, voiceSeconds: expect.any(Number) }]),
    );
    expect(bodies(calls, '/extra-work')[0]).not.toHaveProperty('videoId');
    expect(bodies(calls, '/files')[0]).toMatchObject({ kind: 'extra_work_voice', contentType: 'audio/mp4' });
    await waitFor(() => expect(path()).toBe(`/jobs/${TAP.jobId}/handycam`));
  });

  it('offers Voice only when the camera is refused, and the note goes through', async () => {
    standInCamera({ refused: true });
    const { calls } = renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Camera and Microphone/);
    await userEvent.click(screen.getByRole('button', { name: 'Voice only' }));
    // Only the microphone is asked for now, and it is the same stand-in that allows it.
    standInCamera();
    await userEvent.click(screen.getByRole('button', { name: 'Record voice note' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(bodies(calls, '/extra-work')).toHaveLength(1));
  });

  it('leaves a job’s own extra-work page as a video-only find, with no Voice only', async () => {
    standInCamera();
    renderApp({ at: `/jobs/${TAP.jobId}`, answers: base({ enabled: false, jobs: [] }) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByText('Extra or changed work'));
    expect(within(day).queryByRole('button', { name: 'Voice only' })).toBeNull();
  });

  it('shows no customer price in the menu or the list', async () => {
    renderApp({ at: '/work', answers: on([grout(), shelf()]) });
    await open();
    expect(screen.getByRole('dialog', { name: 'Amend job' }).textContent).not.toMatch(/£/);
  });
});

describe('New quote', () => {
  const openQuote = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'New quote' }));
  };

  it('lists the customers whose quote it can be, with their home and day, and no price', async () => {
    renderApp({
      at: '/work',
      answers: siteBase([
        adaHome(),
        adaHome({
          fromJobId: LATER_ID,
          customerName: 'Bob Example',
          today: false,
          day: '2026-10-09',
          address: '9 Other Road, Nottingham, NG1 1AA',
        }),
      ]),
    });
    await openQuote();
    const rows = within(screen.getByRole('list', { name: 'Whose quote' })).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByRole('button').textContent)).toEqual([
      'Quote for Ada Example',
      'Quote for Bob Example',
    ]);
    expect(within(rows[0]!).getByText(/2 Test Street, Nottingham, NG1 2BB · Today/)).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'New quote' }).textContent).not.toMatch(/£/);
  });

  it('says so when no customer of his has a home on record this week', async () => {
    renderApp({ at: '/work', answers: siteBase([]) });
    await openQuote();
    expect(await screen.findByRole('status')).toHaveTextContent(/home on record/);
  });

  it('makes the customer’s new job on the tap, films in the camera and lands on the new quote', async () => {
    standInCamera();
    const { calls, path } = renderApp({ at: '/work', answers: siteBase([adaHome()]) });
    await openQuote();
    await userEvent.click(screen.getByRole('button', { name: 'Quote for Ada Example' }));
    expect(await screen.findByLabelText('Camera preview')).toBeInTheDocument();
    expect(bodies(calls, '/site-quote/start')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(await screen.findByText('Video added')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(path()).toBe(`/jobs/${MADE.jobId}/site-quote`));
    expect(bodies(calls, `${MADE.jobId}/site-quote`).filter(Boolean)).toEqual([{ videoId: SITE_DOC }]);
    expect(bodies(calls, '/files')[0]).toMatchObject({ kind: 'extra_work_video' });
    expect(await screen.findByRole('status')).toHaveTextContent(/Handy is pricing the work/);
    expect(screen.queryByText(/£/)).toBeNull();
  });
});

describe('with the setting off', () => {
  it('leaves the bar as it was, with Me in it and no HandyCam', async () => {
    renderApp({ at: '/work', answers: base({ enabled: false, jobs: [], customers: [] }) });
    await screen.findByRole('heading', { name: 'My work' });
    expect(
      within(bar())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Feed', 'Work', 'Today', 'Messages', 'Me']);
    expect(screen.queryByRole('button', { name: 'HandyCam' })).toBeNull();
  });

  it('leaves the job’s day as it was', async () => {
    renderApp({ at: `/jobs/${TAP.jobId}`, answers: base({ enabled: false, jobs: [], customers: [] }) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(within(day).getByText('Extra or changed work')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'HandyCam' })).toBeNull();
  });
});
