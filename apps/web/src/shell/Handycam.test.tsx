// @vitest-environment jsdom
/**
 * HandyCam in the handyman app (HAO-2059 part handycam-button). The captain chose the button in the
 * bar's centre slot with Me as a round button at the top right, a menu of Amend job, a list of his
 * assigned jobs that skips itself when he is on site, and a camera that opens full screen and films
 * for up to 3 minutes; with the setting off the bar is as it was.
 */
import 'fake-indexeddb/auto';
import type { HandycamJob, HandycamView } from '@handy-os/contracts';
import { webcrypto } from 'node:crypto';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { job, meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { standInCamera } from '../test/recorder';
import { LIVE_REFRESH_MS } from '../api/hooks';
import { allDrafts, forgetDrafts, putDraft, type Draft } from '../lib/drafts';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

afterEach(async () => {
  // A spy left by a failed test must not hide the phone's storage from the next one.
  vi.restoreAllMocks();
  await forgetDrafts();
});

const TAP = { jobId: sheet().job.jobId };
const LATER_ID = job(2).jobId;
const DOC = '00000000-0000-4000-8000-000000000891';
const EXTRA_ID = '00000000-0000-4000-8000-000000000880';

const grout = (over: Partial<HandycamJob> = {}): HandycamJob => ({
  jobId: TAP.jobId,
  title: 'Re-grout the bathroom tiles',
  customerName: 'Ada Example',
  address: '2 Test Street, Nottingham, NG1 2BB',
  day: '2026-10-07',
  today: true,
  slot: 'am',
  step: null,
  scopeVersion: 3,
  scopeLines: ['Re-grout the bathroom tiles'],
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
  scopeVersion: 1,
  scopeLines: [],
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

const on = (jobs: HandycamJob[]) => base({ enabled: true, jobs });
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

  it('opens a small menu with Amend job', async () => {
    renderApp({ at: '/work', answers: on([grout()]) });
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    const menu = screen.getByRole('menu', { name: 'HandyCam' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Amend job']);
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
    await waitFor(() =>
      expect(bodies(calls, '/extra-work')).toEqual([
        { videoId: DOC, effectKey: expect.any(String), scopeVersion: 3 },
      ]),
    );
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
      expect(bodies(calls, '/extra-work')).toEqual([
        { voiceId: DOC, voiceSeconds: expect.any(Number), effectKey: expect.any(String), scopeVersion: 3 },
      ]),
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

describe('with the setting off', () => {
  it('leaves the bar as it was, with Me in it and no HandyCam', async () => {
    renderApp({ at: '/work', answers: base({ enabled: false, jobs: [] }) });
    await screen.findByRole('heading', { name: 'My work' });
    expect(
      within(bar())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Feed', 'Work', 'Today', 'Messages', 'Me']);
    expect(screen.queryByRole('button', { name: 'HandyCam' })).toBeNull();
  });

  it('leaves the job’s day as it was', async () => {
    renderApp({ at: `/jobs/${TAP.jobId}`, answers: base({ enabled: false, jobs: [] }) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(within(day).getByText('Extra or changed work')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'HandyCam' })).toBeNull();
  });
});

// HAO-2059 part offline-drafts: a find made with no signal is kept on the phone and goes once, when
// signal returns, under one effect key; a draft made against an older scope is read again first.
describe('with no signal', () => {
  const RETRY = { up: true };
  /** A path that fails as a dropped connection does, for as long as the test holds the signal down. */
  const cutWith = (answers: Record<string, unknown>, state: { up: boolean }) => {
    const cut = (path: string) => {
      const was = answers[path];
      Object.defineProperty(answers, path, {
        configurable: true,
        enumerable: true,
        get: () => {
          if (!state.up) throw new TypeError('Failed to fetch');
          return was;
        },
      });
    };
    cut(`POST /v1/jobs/${TAP.jobId}/files`);
    cut(`POST /v1/jobs/${TAP.jobId}/files/${DOC}/stored`);
    cut(`POST /v1/jobs/${TAP.jobId}/extra-work`);
    return answers;
  };
  const film = async (words?: string) => {
    await open();
    expect(await screen.findByLabelText('Camera preview')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    await screen.findByText('Video added');
    if (words) await userEvent.type(screen.getByLabelText(/Anything to add in words/), words);
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
  };
  const setup = () => {
    standInCamera();
    RETRY.up = false;
    return cutWith(on([grout({ step: 'arrived' })]), RETRY);
  };
  const backOnline = () => {
    RETRY.up = true;
    window.dispatchEvent(new Event('online'));
  };
  /** What he does once signal is back: opens Saved on your phone and taps Send on the first draft. */
  const tapSend = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Saved on your phone \(\d\)/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Send' }));
  };
  const posted = (calls: { path: string; method: string; body?: unknown }[]) =>
    calls.filter((call) => call.method === 'POST' && call.path.endsWith('/extra-work'));

  it('shows Saved on your phone, sends nothing when signal returns, and sends once under its one effect key when he taps Send', async () => {
    const { calls } = renderApp({ at: '/work', answers: setup() });
    await film('The grout behind the bath is also gone.');
    expect(await screen.findByText('Saved on your phone.')).toBeVisible();
    const [kept] = await allDrafts();
    expect(kept).toMatchObject({ jobId: TAP.jobId, scopeVersion: 3, state: 'pending' });
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    const sentBefore = calls.length;

    // Signal returns: the phone waits for him, whatever its clock or its online event says.
    backOnline();
    await waitFor(() => expect(calls.slice(sentBefore).filter((call) => call.method !== 'GET')).toEqual([]));
    expect(await allDrafts()).toHaveLength(1);

    await tapSend();
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    backOnline();
    const goes = posted(calls.slice(sentBefore));
    expect(goes.map((call) => call.body)).toEqual([
      {
        effectKey: kept!.effectKey,
        scopeVersion: 3,
        videoId: DOC,
        description: 'The grout behind the bath is also gone.',
      },
    ]);
  });

  it('is still saved after the page is reloaded, and goes when he taps Send there', async () => {
    const answers = setup();
    const first = renderApp({ at: '/work', answers });
    await film();
    await screen.findByText('Saved on your phone.');
    first.unmount();

    // A new page: nothing in memory but what the phone kept.
    const { calls } = renderApp({ at: '/work', answers });
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Saved on your phone (1)' }));
    const list = await screen.findByRole('list', { name: 'Waiting to go' });
    expect(within(list).getByText('Re-grout the bathroom tiles')).toBeVisible();

    backOnline();
    expect(posted(calls)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    expect(await screen.findByText('Nothing is waiting on your phone.')).toBeVisible();
  });

  it('deletes a draft from the phone when he discards it', async () => {
    renderApp({ at: '/work', answers: setup() });
    await film();
    await screen.findByText('Saved on your phone.');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Saved on your phone (1)' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    expect(screen.getByText('Nothing is waiting on your phone.')).toBeVisible();
  });

  it('never sends, and drops, a draft another person left on the phone', async () => {
    standInCamera();
    RETRY.up = true;
    const other: Draft = {
      effectKey: '00000000-0000-4000-8000-0000000000aa',
      partyId: '00000000-0000-4000-8000-0000000000bb',
      jobId: TAP.jobId,
      title: 'Someone else’s find',
      scopeVersion: 3,
      state: 'pending',
      video: new File(['x'], 'v.mp4', { type: 'video/mp4' }),
      photos: [],
      savedAt: 1,
    };
    await putDraft(other);
    const { calls } = renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    await screen.findByRole('button', { name: 'HandyCam' });
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    expect(posted(calls)).toEqual([]);
  });

  it('shows the saved find beside the scope it will be sent against, and again when the scope moves while he reads', async () => {
    standInCamera();
    RETRY.up = true;
    let latest = 3;
    let lines = ['Re-grout the bathroom tiles'];
    const answers: Record<string, unknown> = {
      ...on([grout({ step: 'arrived' })]),
      [`POST /v1/jobs/${TAP.jobId}/extra-work`]: refusal(409, 'scope_changed'),
    };
    Object.defineProperty(answers, '/v1/handyman/handycam', {
      configurable: true,
      enumerable: true,
      get: () => ({
        enabled: true,
        jobs: [grout({ step: 'arrived', scopeVersion: latest, scopeLines: lines })],
      }),
    });
    const { calls } = renderApp({ at: '/work', answers });
    await film('Also the sealant.');
    expect(await screen.findByText('Saved on your phone.')).toBeVisible();
    expect(screen.getByText(/scope changed since you recorded it/)).toBeVisible();
    expect((await allDrafts())[0]).toMatchObject({ state: 'review', scopeVersion: 3 });
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));

    latest = 4;
    lines = ['Re-grout the bathroom tiles', 'Replace the bath seal'];
    await userEvent.click(await screen.findByRole('button', { name: 'HandyCam' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Saved on your phone (1)' }));
    // It waits for his word: what he saved and the job as it now stands, and nothing goes unread.
    expect(await screen.findByText(/scope changed since you recorded this/)).toBeVisible();
    expect(screen.getByText('Also the sealant.')).toBeVisible();
    expect(screen.getByText('1 video')).toBeVisible();
    expect(
      within(await screen.findByRole('list', { name: 'The job now' })).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(posted(calls)).toHaveLength(1);

    // It moves again while he reads: the tap goes against 4, the server refuses, and 5 is shown.
    latest = 5;
    lines = ['Replace the bath seal'];
    await userEvent.click(screen.getByRole('button', { name: 'It still fits: send it' }));
    expect(await screen.findByText('The job changed again. Read it once more.')).toBeVisible();
    await waitFor(() =>
      expect(within(screen.getByRole('list', { name: 'The job now' })).getAllByRole('listitem')).toHaveLength(
        1,
      ),
    );
    answers[`POST /v1/jobs/${TAP.jobId}/extra-work`] = { extraWorkId: EXTRA_ID, status: 'pricing' };
    await userEvent.click(screen.getByRole('button', { name: 'It still fits: send it' }));
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    const versions = posted(calls).map((call) => (call.body as { scopeVersion: number }).scopeVersion);
    expect(versions).toEqual([3, 4, 5]);
    expect(new Set(posted(calls).map((call) => (call.body as { effectKey: string }).effectKey)).size).toBe(1);
  });

  it('keeps a draft with no known scope version for reading rather than sending it unchecked', async () => {
    standInCamera();
    RETRY.up = true;
    const { calls } = renderApp({
      at: '/work',
      answers: on([grout({ step: 'arrived', scopeVersion: null, scopeLines: [] })]),
    });
    await film();
    expect(await screen.findByText('Saved on your phone.')).toBeVisible();
    expect(posted(calls)).toEqual([]);
    expect((await allDrafts())[0]).toMatchObject({ state: 'review', scopeVersion: null });
  });

  it('sends the same key again when the reply is lost after the server has the find', async () => {
    standInCamera();
    RETRY.up = true;
    const answers = on([grout({ step: 'arrived' })]);
    // The first reply arrives with its body cut off, as a tunnel does after the server has acted.
    answers[`POST /v1/jobs/${TAP.jobId}/extra-work`] = new Response('{"extraWo', { status: 200 });
    const { calls } = renderApp({ at: '/work', answers });
    await film();
    expect(await screen.findByText('Saved on your phone.')).toBeVisible();
    answers[`POST /v1/jobs/${TAP.jobId}/extra-work`] = { extraWorkId: EXTRA_ID, status: 'pricing' };
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await tapSend();
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    const keys = posted(calls).map((call) => (call.body as { effectKey: string }).effectKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('does not say Saved, and keeps the recording, when the phone would not keep the draft', async () => {
    const answers = setup();
    renderApp({ at: '/work', answers });
    const refuse = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('storage refused');
    });
    await film();
    expect(await screen.findByText(/Your phone could not keep this/)).toBeVisible();
    expect(screen.queryByText('Saved on your phone.')).toBeNull();
    // The recording is still in the form, ready to go again.
    expect(screen.getByRole('button', { name: 'Get the price' })).toBeEnabled();
    refuse.mockRestore();
    expect(await allDrafts()).toEqual([]);
  });

  it('waits for the answer with Send and Discard held while a send is on its way, then clears the draft', async () => {
    const answers = setup();
    const { calls } = renderApp({ at: '/work', answers });
    await film();
    await screen.findByText('Saved on your phone.');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    let release!: (response: Response) => void;
    Object.defineProperty(answers, `POST /v1/jobs/${TAP.jobId}/extra-work`, {
      configurable: true,
      value: new Promise<Response>((resolve) => (release = resolve)),
    });
    RETRY.up = true;
    await tapSend();
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    expect(await allDrafts()).toHaveLength(1);
    release(new Response(JSON.stringify({ extraWorkId: EXTRA_ID, status: 'pricing' }), { status: 200 }));
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
    expect(await screen.findByText('Nothing is waiting on your phone.')).toBeVisible();
  });

  it('says so when the find went but the phone could not delete its copy', async () => {
    standInCamera();
    RETRY.up = true;
    const answers = on([grout({ step: 'arrived' })]);
    let refuse: { mockRestore(): void } | undefined;
    Object.defineProperty(answers, `POST /v1/jobs/${TAP.jobId}/extra-work`, {
      configurable: true,
      enumerable: true,
      get: () => {
        // The server has it; from here the phone's storage refuses.
        refuse = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
          throw new Error('storage refused');
        });
        return { extraWorkId: EXTRA_ID, status: 'pricing' };
      },
    });
    renderApp({ at: '/work', answers });
    await film();
    expect(await screen.findByText('Sent.')).toBeVisible();
    expect(screen.getByText(/could not clear its copy/)).toBeVisible();
    refuse?.mockRestore();
    expect(await allDrafts()).toHaveLength(1);
  });

  it('sends nothing when the phone would not keep the draft, and sends it under the same key once it can', async () => {
    standInCamera();
    RETRY.up = true;
    const { calls } = renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    const refuse = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('storage refused');
    });
    await film();
    expect(await screen.findByText(/Your phone could not keep this/)).toBeVisible();
    // No save, no send: the server was never asked while the phone held nothing.
    expect(posted(calls)).toEqual([]);
    expect(bodies(calls, '/files')).toEqual([]);
    refuse.mockRestore();
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const key = (posted(calls)[0]!.body as { effectKey: string }).effectKey;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps the camera sheet open until the send answers', async () => {
    standInCamera();
    RETRY.up = true;
    const answers = on([grout({ step: 'arrived' })]);
    let release!: (response: Response) => void;
    Object.defineProperty(answers, `POST /v1/jobs/${TAP.jobId}/extra-work`, {
      configurable: true,
      enumerable: true,
      value: new Promise<Response>((resolve) => (release = resolve)),
    });
    const { calls } = renderApp({ at: '/work', answers });
    await film();
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('dialog', { name: 'HandyCam' })).toBeInTheDocument();
    release(new Response(JSON.stringify({ extraWorkId: EXTRA_ID, status: 'pricing' }), { status: 200 }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'HandyCam' })).toBeNull());
  });

  it('makes the find for the job the camera opened on, even when his list then names another on site', async () => {
    standInCamera();
    RETRY.up = true;
    let onSite = TAP.jobId;
    const answers: Record<string, unknown> = {
      ...on([grout({ step: 'arrived' })]),
      [`POST /v1/jobs/${TAP.jobId}/extra-work`]: { extraWorkId: EXTRA_ID, status: 'pricing' },
      [`POST /v1/jobs/${LATER_ID}/extra-work`]: { extraWorkId: EXTRA_ID, status: 'pricing' },
      [`POST /v1/jobs/${LATER_ID}/files`]: {
        documentId: DOC,
        uploadUrl: 'https://files.example.invalid/u',
        headers: {},
      },
    };
    Object.defineProperty(answers, '/v1/handyman/handycam', {
      configurable: true,
      enumerable: true,
      get: () => ({
        enabled: true,
        jobs: [grout({ jobId: onSite, step: 'arrived' })],
      }),
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = renderApp({ at: '/work', answers });
    await open();
    await screen.findByLabelText('Camera preview');
    // His list refreshes while he films, and now names the other job as the one he is at.
    onSite = LATER_ID;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS + 1);
    });
    vi.useRealTimers();
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    await screen.findByText('Video added');
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/extra-work'))).toBe(true));
    expect(calls.filter((call) => call.path.endsWith('/extra-work')).map((call) => call.path)).toEqual([
      `/v1/jobs/${TAP.jobId}/extra-work`,
    ]);
  });

  it('checks the find against the scope the camera opened with, not one a refresh brings in', async () => {
    standInCamera();
    RETRY.up = true;
    let latest = 3;
    const answers: Record<string, unknown> = {
      ...on([grout({ step: 'arrived' })]),
      [`POST /v1/jobs/${TAP.jobId}/extra-work`]: { extraWorkId: EXTRA_ID, status: 'pricing' },
    };
    let reads = 0;
    Object.defineProperty(answers, '/v1/handyman/handycam', {
      configurable: true,
      enumerable: true,
      get: () => {
        reads += 1;
        return { enabled: true, jobs: [grout({ step: 'arrived', scopeVersion: latest })] };
      },
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = renderApp({ at: '/work', answers });
    await open();
    await screen.findByLabelText('Camera preview');
    // His list refreshes on its own while he is still filming, and the job has moved on to 4.
    latest = 4;
    const before = reads;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS + 1);
    });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    vi.useRealTimers();
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    await screen.findByText('Video added');
    await userEvent.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect((posted(calls)[0]!.body as { scopeVersion: number }).scopeVersion).toBe(3);
  });

  it('keeps an open camera and its saved draft through a dropped connection', async () => {
    standInCamera();
    RETRY.up = true;
    let down = false;
    const answers: Record<string, unknown> = {
      ...on([grout({ step: 'arrived' })]),
      [`POST /v1/jobs/${TAP.jobId}/extra-work`]: refusal(409, 'scope_changed'),
    };
    Object.defineProperty(answers, '/v1/handyman/handycam', {
      configurable: true,
      enumerable: true,
      get: () => {
        if (down) throw new TypeError('Failed to fetch');
        return { enabled: true, jobs: [grout({ step: 'arrived' })] };
      },
    });
    renderApp({ at: '/work', answers });
    await screen.findByRole('button', { name: 'HandyCam' });
    down = true;
    await film();
    expect(await screen.findByText('Saved on your phone.')).toBeVisible();
    // The refusal read the job list again and it failed; the button and the draft are still there.
    expect(await screen.findByRole('button', { name: 'Done' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'HandyCam' })).toBeInTheDocument();
  });

  it('keeps the camera open when a refresh of his own profile fails on a dropped connection', async () => {
    standInCamera();
    RETRY.up = true;
    let down = false;
    let reads = 0;
    const answers = on([grout({ step: 'arrived' })]);
    const profile = answers['/v1/me'];
    Object.defineProperty(answers, '/v1/me', {
      configurable: true,
      enumerable: true,
      get: () => {
        reads += 1;
        if (down) throw new TypeError('Failed to fetch');
        return profile;
      },
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp({ at: '/work', answers });
    await open();
    await screen.findByLabelText('Camera preview');
    down = true;
    const before = reads;
    // Past the profile's freshness, the phone reports signal lost and found: it is read again, and fails.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    vi.useRealTimers();
    expect(screen.queryByText('Handy could not be reached')).toBeNull();
    expect(screen.getByLabelText('Camera preview')).toBeVisible();
  });

  it('sends his words and photo with the recording, and turns away a photo the server would refuse while he can pick another', async () => {
    standInCamera();
    RETRY.up = true;
    const { calls } = renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    const user = userEvent.setup({ applyAccept: false });
    await open();
    await screen.findByLabelText('Camera preview');
    await user.click(screen.getByRole('button', { name: 'Stop recording' }));
    await screen.findByText('Video added');
    await user.upload(
      screen.getByLabelText(/Photos/),
      new File(['notes'], 'notes.txt', { type: 'text/plain' }),
    );
    expect(await screen.findByText('That photo could not be added. Try it again.')).toBeVisible();
    await user.upload(screen.getByLabelText(/Photos/), new File(['png'], 'grout.png', { type: 'image/png' }));
    expect(await screen.findByText('1 photo added')).toBeVisible();
    await user.type(screen.getByLabelText(/Anything to add in words/), 'The seal is gone too.');
    await user.click(screen.getByRole('button', { name: 'Get the price' }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(posted(calls)[0]!.body).toMatchObject({
      description: 'The seal is gone too.',
      photoIds: [DOC],
      videoId: DOC,
    });
    expect(bodies(calls, '/files').map((body) => (body as { kind: string }).kind)).toEqual([
      'extra_work_video',
      'extra_work_photo',
    ]);
  });

  it('leaves nothing on the phone after he signs out', async () => {
    renderApp({ at: '/work', answers: setup() });
    await film();
    await screen.findByText('Saved on your phone.');
    expect(await allDrafts()).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Me' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(async () => expect(await allDrafts()).toEqual([]));
  });

  it('signs out with no draft on the phone even when the phone refuses its storage', async () => {
    standInCamera();
    RETRY.up = true;
    renderApp({ at: '/work', answers: on([grout({ step: 'arrived' })]) });
    await screen.findByRole('button', { name: 'HandyCam' });
    const refuse = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('storage refused');
    });
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    await userEvent.click(await screen.findByRole('link', { name: 'Me' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(alert).not.toHaveBeenCalled();
    expect(refuse).not.toHaveBeenCalled();
    refuse.mockRestore();
    alert.mockRestore();
  });
});
