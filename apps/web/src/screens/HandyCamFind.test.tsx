// @vitest-environment jsdom
/**
 * HandyCam's find screens, live (HAO-2059 part handycam-screens). The captain asked for the drawn
 * HandyCam in the Headline band look after a recording, behind handyman.handycam: agreed lines carry on
 * while only changed ones wait, the handyman's view never carries a price and one that does is
 * refused, Confirm and send / Record again / Handy's questions call today's routes, and with the
 * setting off today's Found Work shows unchanged. The API's answers are the screen contract's own
 * fixture views, which are what the API's view builds for each state.
 */
import {
  screenViewFixture,
  viewSpecFixture,
  type HandycamFindView,
  type ScreenView,
} from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { liveHandyCamProps } from '../r15/handyman/fromView';
import { job, meAs, sheet } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const JOB = sheet().job.jobId;
const EXTRA = '00000000-0000-4000-8000-000000000880';
const P = { jobId: JOB };
const at = `/jobs/${JOB}/handycam`;
const booked = sheet({ job: job(1, { stage: 'scheduled', title: 'Re-grout the bathroom tiles' }) });

const moment = (name: string) => ({ screen: 'handycam', moment: name }) as never;
const fixtureFind = (name: string, over: { canCorrect?: boolean; view?: ScreenView } = {}) => ({
  extraWorkId: EXTRA,
  canCorrect: over.canCorrect ?? false,
  questions: [],
  view: over.view ?? screenViewFixture(moment(name)),
  spec: viewSpecFixture(moment(name)),
});

const answers = (find: HandycamFindView) => ({
  ...answer('me', meAs('contractor', 'Test Handyman')),
  ...answer('handymanHandycam', { enabled: find.enabled, jobs: [], customers: [] }),
  ...answer('handymanHandycamFind', find, P),
  ...answer('jobSheet', booked, P),
  ...answer('jobExtraWorkSend', { extraWorkId: EXTRA, status: 'proposed' }, P),
  ...answer('jobExtraWorkNotRight', { extraWorkId: EXTRA, status: 'pricing' }, P),
  ...answer('jobExtraWorkReplies', { extraWorkId: EXTRA, status: 'pricing' }, P),
});
const on = (name: string, over: Parameters<typeof fixtureFind>[1] = {}) =>
  answers({ enabled: true, find: fixtureFind(name, over) });

const scopeStatus = (title: string) =>
  screen.getByText(title).closest('[data-status]')?.getAttribute('data-status');
const bodyOf = (calls: { path: string; body?: unknown }[], ending: string) =>
  calls.find((call) => call.path.endsWith(ending))?.body;

describe('HandyCam find screens with the setting on', () => {
  it('reads: Handy’s read to confirm, agreed lines carrying on and the changed ones proposed', async () => {
    renderApp({ at, answers: on('read') });
    expect(await screen.findByRole('region', { name: 'Handy’s read' })).toBeVisible();
    expect(scopeStatus('Fit the new basin tap')).toBe('agreed');
    expect(scopeStatus('Replace the rotten floor panel')).toBe('proposed');
    expect(screen.getByRole('button', { name: 'Confirm and send' })).toBeVisible();
    expect(document.querySelector('[data-stage="read"]')).not.toBeNull();
  });

  it('waits: only the changed lines wait for the customer', async () => {
    renderApp({ at, answers: on('waiting') });
    await screen.findByText('Sent to the customer.');
    expect(scopeStatus('Fit the new basin tap')).toBe('agreed');
    expect(scopeStatus('Re-seal around the bath')).toBe('agreed');
    expect(scopeStatus('Replace the rotten floor panel')).toBe('waiting');
    expect(scopeStatus('Fit an isolating valve')).toBe('waiting');
  });

  it('approved: the changed lines are approved beside the agreed ones', async () => {
    renderApp({ at, answers: on('approved') });
    await screen.findByText('Do the extra work.');
    expect(scopeStatus('Fit the new basin tap')).toBe('agreed');
    expect(scopeStatus('Replace the rotten floor panel')).toBe('approved');
  });

  it('declined: the agreed work stands and the changed lines are declined', async () => {
    renderApp({ at, answers: on('declined') });
    await screen.findByText('Agreed work stands.');
    expect(scopeStatus('Fit the new basin tap')).toBe('agreed');
    expect(scopeStatus('Fit an isolating valve')).toBe('declined');
  });

  it('draws no price, total or amount in any state', async () => {
    for (const name of ['read', 'waiting', 'approved', 'declined']) {
      const { container, unmount } = renderApp({ at, answers: on(name) });
      await screen.findByLabelText('Scope');
      expect(container.textContent ?? '').not.toMatch(/[£$€]|\btotal\b|\bprice\b/i);
      unmount();
    }
  });

  it('Confirm and send calls the send route with the find', async () => {
    const { calls } = renderApp({ at, answers: on('read') });
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm and send' }));
    await waitFor(() => expect(bodyOf(calls, '/extra-work/send')).toEqual({ extraWorkId: EXTRA }));
  });

  it('Record again calls not-right at once when he may not correct it by recording', async () => {
    const { calls } = renderApp({ at, answers: on('read', { canCorrect: false }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Record again' }));
    await waitFor(() => expect(bodyOf(calls, '/extra-work/not-right')).toEqual({ extraWorkId: EXTRA }));
  });

  it('Record again opens the recorder first when he may correct it, and sends nothing yet', async () => {
    const { calls } = renderApp({ at, answers: on('read', { canCorrect: true }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Record again' }));
    expect(await screen.findByRole('button', { name: 'Get the price again' })).toBeVisible();
    expect(bodyOf(calls, '/extra-work/not-right')).toBeUndefined();
  });

  it('asks Handy’s questions and posts his answers to the replies route', async () => {
    const asking = screenViewFixture(moment('read'));
    const cam = asking.subjects.find((s) => s.kind === 'scope')!.facts.handycam!;
    cam.status = 'asking';
    cam.questions = ['Are the rails metal or wooden?'];
    delete cam.heard;
    delete cam.made;
    cam.scope_items = cam.scope_items!.filter((i) => !i.changed);
    cam.actions = [];
    const find = { ...fixtureFind('read', { view: asking }), questions: ['Are the rails metal or wooden?'] };
    const { calls } = renderApp({ at, answers: answers({ enabled: true, find }) });
    const form = (await screen.findByText('Are the rails metal or wooden?', { selector: 'label' })).closest(
      'form',
    )!;
    await userEvent.type(within(form).getByRole('textbox'), 'Wooden');
    await userEvent.click(within(form).getByRole('button', { name: 'Get the price' }));
    await waitFor(() =>
      expect(bodyOf(calls, '/extra-work/replies')).toEqual({ extraWorkId: EXTRA, answers: ['Wooden'] }),
    );
  });
});

describe('HandyCam find screens refuse a price', () => {
  it('a view carrying a price fact never reaches the screen', () => {
    const view = screenViewFixture(moment('read'));
    const scope = view.subjects.find((s) => s.kind === 'scope')!;
    scope.facts.quote = { preview_pence: 8400 };
    expect(() => liveHandyCamProps({ view, spec: viewSpecFixture(moment('read')) })).toThrow(
      /price_in_role_view/,
    );
  });

  it('a layout with a price block never reaches the screen', () => {
    const view = screenViewFixture(moment('read'));
    const spec = viewSpecFixture(moment('read'));
    spec.blocks.push({
      block: 'price_summary',
      bind: [{ subject: spec.subjects[0]!, fact: 'quote.preview_pence' }],
      subjects: spec.subjects,
    });
    expect(() => liveHandyCamProps({ view, spec })).toThrow(/price_in_role_view/);
  });
});

describe('with the setting off', () => {
  it('shows no HandyCam screen', async () => {
    renderApp({ at, answers: answers({ enabled: false, find: null }) });
    expect(await screen.findByText('HandyCam is off.')).toBeVisible();
  });
});
