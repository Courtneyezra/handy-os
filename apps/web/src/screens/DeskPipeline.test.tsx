// @vitest-environment jsdom
/**
 * The Pipeline tab of Ben's screen, as the approved plan for it sets it: two tabs in the top bar, a
 * Board or a Flow of the same jobs with Board first and the last one remembered, a pressed job opening
 * its card, an update by itself, and the same on a phone. The API places the cards; this draws them.
 */
import {
  API_ROUTES,
  type DeskHomeView,
  type ExceptionItem,
  type PipelineCard,
  type PipelinePlace,
} from '@handy-os/contracts';
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_REFRESH_MS } from '../api/hooks';
import { emptyDeskHome, job, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp, type Answers } from '../test/harness';

const complaint: ExceptionItem = {
  id: `complaint:${uuid(1)}`,
  kind: 'complaint',
  job: job(10, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Customer',
  since: minutesAgo(20),
  urgency: 70,
  assignee: 'desk',
  reason: 'complaint',
  refundedPence: 0,
};

const card = (
  n: number,
  place: PipelinePlace,
  title: string,
  over: Partial<PipelineCard> = {},
): PipelineCard => ({
  key: uuid(n),
  place,
  jobId: uuid(n),
  callerPartyId: null,
  exceptionId: null,
  title,
  district: 'NG2',
  holder: null,
  standing: 'working_out',
  since: minutesAgo(12),
  bookedDay: null,
  slot: null,
  hold: null,
  ...over,
});

const pipeline: PipelineCard[] = [
  card(20, 'calls', 'New caller', {
    key: 'call:one',
    jobId: null,
    callerPartyId: uuid(600),
    district: null,
    standing: 'missed_call',
  }),
  card(21, 'chatting', 'Hang a mirror', { standing: 'customer_turn' }),
  card(22, 'chatting', 'Seal a bath', { standing: 'person_has_chat' }),
  card(23, 'booked', 'Fit a cat flap', {
    standing: 'booked',
    holder: 'Test Handyman',
    bookedDay: '2026-10-07',
    slot: 'am',
    since: null,
  }),
  card(10, 'on_hold', 'Fit a new kitchen worktop', {
    exceptionId: complaint.id,
    hold: { kind: 'complaint', reason: 'complaint' },
  }),
  card(24, 'on_hold', 'Repair the garden fence', {
    hold: { kind: 'unassigned', reason: 'nobody_to_offer' },
  }),
];

const PLACES = [
  'On hold',
  'Calls in',
  'Messages in',
  'Handy chatting',
  'Being priced',
  'Quote sent',
  'Paid',
  'Booked',
];
const EXPECTED: Record<string, string[]> = {
  'On hold': ['Fit a new kitchen worktop', 'Repair the garden fence'],
  'Calls in': ['New caller'],
  'Messages in': [],
  'Handy chatting': ['Hang a mirror', 'Seal a bath'],
  'Being priced': [],
  'Quote sent': [],
  Paid: [],
  Booked: ['Fit a cat flap'],
};

const homeWith = (cards: PipelineCard[]): DeskHomeView => emptyDeskHome({ pipeline: cards });

const open = (at = '/desk/pipeline', cards = pipeline, items: ExceptionItem[] = [complaint]) => {
  const answers: Answers = {
    ...answer('me', meAs('operator', 'Test Operator')),
    ...answer('deskExceptions', { items }),
    ...answer('deskHome', homeWith(cards)),
    ...answer('settingProposals', { proposals: [] }),
  };
  return { ...renderApp({ at, answers }), answers };
};

const design = () => screen.getByRole('group', { name: 'Design' });
const choose = (name: 'Board' | 'Flow') => userEvent.click(within(design()).getByRole('button', { name }));
const titlesIn = (region: HTMLElement) =>
  within(region)
    .queryAllByRole('button')
    .map((tile) => tile.querySelector('.dpl-title')!.textContent);
const group = (name: string) => screen.getByRole('region', { name });
const circle = (name: string) =>
  within(screen.getByRole('list', { name: 'Places' })).getByRole('button', {
    name: new RegExp(`${name}$`),
  });
const tile = (title: string) => screen.findByRole('button', { name: new RegExp(title) });

/** Every place's jobs as the Flow lists them, pressing each circle in turn. */
async function flowed() {
  const found: Record<string, string[]> = {};
  for (const place of PLACES) {
    await userEvent.click(circle(place));
    expect(circle(place)).toHaveAttribute('aria-pressed', 'true');
    const listed = titlesIn(group(place)) as string[];
    found[place] = listed;
    expect(circle(place).textContent).toBe(`${listed.length}${place}`);
  }
  return found;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the pipeline tab', () => {
  it('sits beside Cards in the top bar, and a look at it leaves Ben on the card he was on', async () => {
    const other: ExceptionItem = { ...complaint, id: `complaint:${uuid(2)}`, urgency: 60, job: job(40) };
    open('/desk', pipeline, [complaint, other]);
    const heading = () =>
      within(screen.getByRole('region', { name: 'Needs you' })).getByRole('heading', { level: 2 });
    await userEvent.click(await screen.findByRole('button', { name: 'Next card' }));
    expect(heading()).toHaveTextContent('Test job 40');
    const views = () => screen.getByRole('navigation', { name: 'Desk views' });
    const cards = () => within(views()).getByRole('link', { name: /^Cards/ });
    expect(cards()).toHaveAttribute('aria-current', 'page');
    expect(cards()).toHaveAccessibleName('Cards');
    await userEvent.click(within(views()).getByRole('link', { name: 'Pipeline' }));
    expect(within(views()).getByRole('link', { name: 'Pipeline' })).toHaveAttribute('aria-current', 'page');
    expect(await tile('Hang a mirror')).toBeVisible();
    // Ruling 290: away from the cards, their tab says how many wait on him.
    expect(cards()).toHaveAccessibleName('Cards 2 waiting on you');
    await userEvent.click(cards());
    expect(heading()).toHaveTextContent('Test job 40');
  });

  it('opens on the Board: On hold first, then a column a place, each job in its own', async () => {
    open();
    await tile('Hang a mirror');
    expect(within(design()).getByRole('button', { name: 'Board' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.firstChild!.textContent)).toEqual(
      PLACES,
    );
    for (const place of PLACES) expect(titlesIn(group(place))).toEqual(EXPECTED[place]);
    expect(group('On hold')).toHaveTextContent('Nobody to give it to');
    expect(group('On hold')).toHaveTextContent('Complaint');
    expect(group('Booked')).toHaveTextContent('Test Handyman, Wed 7 Oct, morning');
  });

  // A failed completion check is told apart by what happened, never by its stored reason.
  it('names a job held on its completion check as the check’s own card does', async () => {
    const held = (n: number, title: string, check: 'unhappy' | 'held' | 'unchecked') =>
      card(n, 'on_hold', title, { hold: { kind: 'held', reason: 'completion_validation_failed', check } });
    open('/desk/pipeline', [
      held(31, 'Fix a sticking door', 'unhappy'),
      held(32, 'Hang two shelves', 'held'),
      held(33, 'Regrout a shower', 'unchecked'),
    ]);
    expect(await tile('Fix a sticking door')).toHaveTextContent('Not happy with the work');
    expect(await tile('Hang two shelves')).toHaveTextContent('Held by another card');
    expect(await tile('Regrout a shower')).toHaveTextContent('Finish not checked');
    expect(group('On hold')).not.toHaveTextContent('Completion validation failed');
  });

  it('draws the same jobs as a Flow, wider pipes for more of them, and remembers the choice', async () => {
    const first = open();
    await tile('Hang a mirror');
    await choose('Flow');
    expect(await flowed()).toEqual(EXPECTED);
    const width = (from: PipelinePlace) =>
      Number(first.container.querySelector(`.dpl-pipe[data-from="${from}"]`)!.getAttribute('stroke-width'));
    // Out of Calls in runs one job, out of Messages in none.
    expect(width('calls')).toBeGreaterThan(width('messages'));
    cleanup();
    open();
    expect(await screen.findByRole('list', { name: 'Places' })).toBeVisible();
    expect(within(design()).getByRole('button', { name: 'Flow' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a pressed job’s card among the cards: the one that holds it, or else the job’s own', async () => {
    const other: ExceptionItem = { ...complaint, id: `complaint:${uuid(2)}`, urgency: 90, job: job(40) };
    const first = open('/desk/pipeline', pipeline, [other, complaint]);
    await userEvent.click(await tile('Fit a new kitchen worktop'));
    expect(first.path()).toBe('/desk');
    const asking = await screen.findByRole('region', { name: 'Needs you' });
    expect(within(asking).getByRole('heading', { level: 2 })).toHaveTextContent('Fit a new kitchen worktop');
    expect(asking).toHaveFocus();
    cleanup();
    const second = open();
    await userEvent.click(await tile('Hang a mirror'));
    expect(second.path()).toBe('/desk');
    expect(await screen.findByRole('region', { name: 'Job' })).toHaveFocus();
    expect(second.calls.map((one) => one.path)).toContain(
      API_ROUTES.jobSheet.path.replace(':jobId', uuid(21)),
    );
  });

  it('updates by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { answers } = open();
    await tile('Hang a mirror');
    Object.assign(answers, answer('deskHome', homeWith([card(21, 'pricing', 'Hang a mirror')])));
    await act(() => vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS + 1_000));
    expect(titlesIn(group('Being priced'))).toEqual(['Hang a mirror']);
    expect(titlesIn(group('Handy chatting'))).toEqual([]);
  });

  it('runs the Flow’s circles down a phone, with the same jobs', async () => {
    // One column at a time (ruling 98).
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 899.98px)',
      addEventListener() {},
      removeEventListener() {},
    }));
    const { container } = open();
    await tile('Hang a mirror');
    await choose('Flow');
    expect(container.querySelector('.dpl-pipes svg')).toBeNull();
    expect(await flowed()).toEqual(EXPECTED);
  });
});
