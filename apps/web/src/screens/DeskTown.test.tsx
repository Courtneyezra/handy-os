// @vitest-environment jsdom
/**
 * The street (Handy Street, phase 1): the Street tab on the desk, the cards a tap opens and where
 * they lead, the wall screen, the cursor it reads from, and the call pop-up on every desk screen.
 */
import type { DeskTownView, TownJob } from '@handy-os/contracts';
import { emptyTown, foldTown } from '@handy-os/domain';
import { sceneOf } from './town-scene';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CALLS_REFRESH_MS, LIVE_REFRESH_MS } from '../api/hooks';
import { meAs, NOW } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
import { TOWN_STEP_MS, TownHouseCard, TownVanCard } from './DeskTown';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const [VAN_1, VAN_2] = [uuid(901), uuid(902)];

const townJob = (n: number, over: Partial<TownJob> = {}): TownJob => ({
  jobId: uuid(n),
  district: 'NG7',
  street: 'Larkspur Lane',
  stage: 'quoted',
  progress: null,
  handymanId: null,
  slot: null,
  quote: 'sent',
  offerExpiresAt: null,
  exceptions: [],
  balanceOverdueAt: null,
  paidAt: null,
  waitingForPerson: false,
  ...over,
});

const event = (
  n: number,
  jobN: number,
  type: string,
  minutesAgo: number,
): DeskTownView['events'][number] => ({
  id: uuid(5000 + n),
  jobId: uuid(jobN),
  type,
  actor: 'system:test',
  subject: 'jobs',
  subjectId: uuid(jobN),
  at: ago(minutesAgo),
  payload: {},
});

const COMPLAINT = townJob(1, {
  street: 'Quarry Hill',
  district: 'NG5',
  stage: 'done',
  handymanId: VAN_1,
  exceptions: [{ id: `complaint:${uuid(1)}`, kind: 'complaint', since: ago(40) }],
});
const ON_SITE = townJob(2, {
  street: 'Tannery Row',
  stage: 'in_progress',
  progress: 'arrived',
  handymanId: VAN_1,
});
const ON_THE_WAY = townJob(3, {
  street: 'Mill Race',
  district: 'NG2',
  stage: 'in_progress',
  progress: 'on_my_way',
  handymanId: VAN_2,
});
const LATE = townJob(4, {
  street: 'Coppice Close',
  stage: 'scheduled',
  slot: { days: ['2026-10-06'], startsAt: ago(30), bookedAt: ago(3000) },
});
const QUOTED = townJob(5, { street: null, district: null });
const QUIET = townJob(6, { street: 'Foundry Street' });

const town = (over: Partial<DeskTownView> = {}): DeskTownView => ({
  cursor: '100',
  full: true,
  day: '2026-10-06',
  dayStart: '2026-10-05T23:00:00.000Z',
  at: NOW.toISOString(),
  districts: ['NG2', 'NG5', 'NG7'],
  jobs: [COMPLAINT, ON_SITE, ON_THE_WAY, LATE, QUOTED, QUIET],
  gone: [],
  handymen: [
    { handymanId: VAN_1, van: 1, baseDistrict: 'NG7' },
    { handymanId: VAN_2, van: 2, baseDistrict: 'NG5' },
    { handymanId: uuid(903), van: 3, baseDistrict: 'NG7' },
  ],
  events: [
    event(1, 3, 'job.progress_reported', 12),
    event(2, 2, 'job.progress_reported', 50),
    event(3, 5, 'quote.link_created', 20),
    event(4, 1, 'exception.raised', 40),
  ],
  today: { enquiries: 4, quotesSent: 3, booked: 2, done: 1, takingsPence: 42_050 },
  ...over,
});

const answers = (view: DeskTownView = town()) => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskTown', view),
  ...answer('deskCalls', { items: [] }),
});

afterEach(() => {
  vi.useRealTimers();
});

const street = () => screen.findByRole('group', { name: /^The street:/ });

describe('the Street tab', () => {
  it('is a tab on the desk, and draws every job that has earned a house today', async () => {
    renderApp({ answers: answers(), at: '/desk/town' });
    const picture = await street();
    expect(picture).toHaveAccessibleName('The street: 5 jobs live, 1 that needs you, 1 at risk, 3 vans.');
    expect(
      within(screen.getByRole('navigation', { name: 'Desk' })).getByRole('link', { name: 'Street' }),
    ).toHaveAttribute('aria-current', 'page');
    // A house is a district and a street's name, its stage, and why it wants looking at.
    const houses = within(picture);
    expect(
      houses.getByRole('button', { name: 'Quarry Hill, NG5: Work finished. Needs you: complaint. Van 1.' }),
    ).toBeVisible();
    expect(houses.getByRole('button', { name: 'Tannery Row, NG7: On site. Van 1.' })).toBeVisible();
    expect(houses.getByRole('button', { name: 'Mill Race, NG2: On the way. Van 2.' })).toBeVisible();
    expect(
      houses.getByRole('button', { name: 'Coppice Close, NG7: Booked for today. At risk: late.' }),
    ).toBeVisible();
    expect(houses.getByRole('button', { name: 'A job: Quote sent.' })).toBeVisible();
    // A quote that has gone quiet has no house.
    expect(houses.queryByRole('button', { name: /Foundry Street/ })).toBeNull();
  });

  it('shows today’s numbers above the picture', async () => {
    renderApp({ answers: answers(), at: '/desk/town' });
    const numbers = await screen.findByLabelText("Today's numbers");
    const figure = (label: string) => within(numbers).getByText(label).nextElementSibling;
    expect(figure('Live')).toHaveTextContent('5');
    expect(figure('Need you')).toHaveTextContent('1');
    expect(figure('At risk')).toHaveTextContent('1');
    expect(figure('Enquiries today')).toHaveTextContent('4');
    expect(figure('Done today')).toHaveTextContent('1');
    expect(figure('Taken today')).toHaveTextContent('£421');
  });

  it('has no office or yard: each district a handyman is based in has a home, with van numbers', async () => {
    renderApp({ answers: answers(), at: '/desk/town' });
    const picture = within(await street());
    expect(picture.getByRole('button', { name: 'Handymen based in NG5: van 2.' })).toBeVisible();
    expect(picture.getByRole('button', { name: 'Handymen based in NG7: vans 1 and 3.' })).toBeVisible();
    expect(picture.getByText('NG7 · 2 vans')).toBeInTheDocument();
    expect(picture.getByText('NG5 · Van 2')).toBeInTheDocument();
    // Van 3 has no job: it is parked at home. Van 1 is at the house he arrived at.
    expect(picture.getByRole('button', { name: 'Van 3, at home.' })).toBeVisible();
    expect(picture.getByRole('button', { name: 'Van 1, on site at Tannery Row.' })).toBeVisible();
    expect(picture.getByRole('button', { name: 'Van 2, on the way to Mill Race.' })).toBeVisible();
    expect(screen.queryByText(/office|yard/i)).toBeNull();
  });

  it('opens Handymen when a geographic van group is tapped', async () => {
    const handymen = Array.from({ length: 5 }, (_, i) => ({
      handymanId: uuid(950 + i),
      van: i + 1,
      baseDistrict: 'NG7',
    }));
    const view = renderApp({ answers: answers(town({ handymen, jobs: [], events: [] })), at: '/desk/town' });
    await userEvent.click(within(await street()).getByRole('button', { name: '5 vans in NG7.' }));
    expect(view.path()).toBe('/desk/handymen');
  });

  it('opens the queue item from a house that needs you, and the job page from any house', async () => {
    const view = renderApp({ answers: answers(), at: '/desk/town' });
    const picture = within(await street());
    await userEvent.click(picture.getByRole('button', { name: /^Quarry Hill/ }));
    const card = within(screen.getByRole('complementary', { name: 'Job on the street' }));
    expect(card.getByRole('heading', { name: 'Quarry Hill' })).toBeVisible();
    expect(card.getByText('NG5')).toBeVisible();
    expect(card.getByText(/Needs you:/).parentElement).toHaveTextContent(
      'Needs you: complaint, since 10:20.',
    );
    expect(
      within(card.getByRole('list', { name: 'Today on this job' })).getByRole('listitem'),
    ).toHaveTextContent('Raised for a person · 10:20');
    expect(card.getByRole('link', { name: 'Open the queue item' })).toHaveAttribute(
      'href',
      `/desk/item/${encodeURIComponent(`complaint:${uuid(1)}`)}`,
    );
    expect(card.getByRole('link', { name: 'Open the job' })).toHaveAttribute('href', `/jobs/${uuid(1)}`);

    // Another house: at risk says why, and the job page is the way in.
    await userEvent.click(picture.getByRole('button', { name: /^Coppice Close/ }));
    const late = within(screen.getByRole('complementary', { name: 'Job on the street' }));
    expect(late.getByText(/At risk:/).parentElement).toHaveTextContent(
      'At risk: The booked start has passed and he has not set off.',
    );
    expect(late.queryByRole('link', { name: 'Open the queue item' })).toBeNull();
    await userEvent.click(late.getByRole('link', { name: 'Open the job' }));
    expect(view.path()).toBe(`/jobs/${uuid(4)}`);
  });

  it('opens a van’s card with its number, where it is, and the handyman’s own screens', async () => {
    renderApp({ answers: answers(), at: '/desk/town' });
    const picture = within(await street());
    await userEvent.click(picture.getByRole('button', { name: /^Van 2/ }));
    const card = within(screen.getByRole('complementary', { name: 'Van on the street' }));
    expect(card.getByRole('heading', { name: 'Van 2' })).toBeVisible();
    expect(card.getByText('On the way to Mill Race, NG2.')).toBeVisible();
    expect(card.getByRole('link', { name: 'Open the job' })).toHaveAttribute('href', `/jobs/${uuid(3)}`);
    expect(card.getByRole('link', { name: 'His profile' })).toHaveAttribute(
      'href',
      `/desk/handymen/${VAN_2}`,
    );
    expect(card.getByRole('link', { name: 'Working days' })).toHaveAttribute(
      'href',
      `/desk/handymen/${VAN_2}/availability`,
    );
    await userEvent.click(card.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Van on the street' })).toBeNull();
  });

  it('is opened with the keyboard as well as a tap', async () => {
    renderApp({ answers: answers(), at: '/desk/town' });
    const house = within(await street()).getByRole('button', { name: /^Tannery Row/ });
    house.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('complementary', { name: 'Job on the street' })).toBeVisible();
  });

  it('says so when the street cannot be read, and reads it again when asked', async () => {
    const failing = { ...answer('me', meAs('operator')), ...answer('deskCalls', { items: [] }) };
    renderApp({ answers: failing, at: '/desk/town' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the street.');
    Object.assign(failing, answer('deskTown', town()));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await street()).toBeVisible();
  });

  it('is not there for a handyman', async () => {
    renderApp({ answers: { ...answer('me', meAs('contractor')) }, at: '/desk/town' });
    expect(await screen.findByText('There is nothing at this address')).toBeVisible();
  });
});

describe('the wall screen (?tv=1)', () => {
  it('shows the street with nothing to press, van numbers only, and no desk around it', async () => {
    const bridgeId = uuid(77);
    renderApp({
      answers: {
        ...answers(),
        ...answer('deskCalls', {
          items: [
            {
              bridgeId,
              status: 'connected',
              facts: { name: 'Alex', postcode: '', job: 'tap', fit: 'uncertain' },
            },
          ],
        }),
      },
      at: '/desk/town?tv=1',
    });
    const picture = await street();
    expect(within(picture).queryAllByRole('button')).toEqual([]);
    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    // The houses and vans are still named for a screen reader, and by number alone.
    expect(within(picture).getByRole('img', { name: 'Van 3, at home.' })).toBeInTheDocument();
    expect(
      within(picture).getByRole('img', { name: 'Tannery Row, NG7: On site. Van 1.' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Today's numbers")).toBeVisible();
    // Nobody is at a wall screen: the call pop-up, with the caller's name on it, is not shown there.
    expect(screen.queryByLabelText("Ben's calls")).toBeNull();
    expect(screen.queryByText('Alex')).toBeNull();
    expect(screen.queryByDisplayValue('Alex')).toBeNull();
  });
});

describe('keeping the street current', () => {
  it('asks from its cursor every few seconds, and redraws what the answer changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const table = answers();
    // The handyman on his way to Mill Race arrives; the quoted job is cancelled.
    Object.assign(table, {
      [`/v1/desk/town?since=100`]: town({
        cursor: '103',
        full: false,
        jobs: [{ ...ON_THE_WAY, progress: 'arrived' }],
        gone: [QUOTED.jobId],
        events: [event(9, 3, 'job.progress_reported', 0)],
      }),
      [`/v1/desk/town?since=103`]: town({ cursor: '103', full: false, jobs: [], events: [] }),
    });
    const { calls } = renderApp({ answers: table, at: '/desk/town' });
    const picture = within(await street());
    expect(picture.getByRole('button', { name: 'Van 2, on the way to Mill Race.' })).toBeVisible();

    await act(() => vi.advanceTimersByTimeAsync(TOWN_STEP_MS));
    await waitFor(() =>
      expect(picture.getByRole('button', { name: 'Van 2, on site at Mill Race.' })).toBeVisible(),
    );
    expect(picture.getByRole('button', { name: 'Mill Race, NG2: On site. Van 2.' })).toBeVisible();
    expect(picture.queryByRole('button', { name: 'A job: Quote sent.' })).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(TOWN_STEP_MS));
    const asked = calls.filter((call) => call.path.startsWith('/v1/desk/town')).map((call) => call.path);
    expect(asked.slice(0, 3)).toEqual([
      '/v1/desk/town',
      '/v1/desk/town?since=100',
      '/v1/desk/town?since=103',
    ]);
  });
});

describe('the cards', () => {
  const house = {
    jobId: uuid(1),
    district: 'NG7',
    street: 'Larkspur Lane',
    stage: 'booked' as const,
    handymanId: VAN_1,
    needs: null,
    risk: null,
    rank: 5,
    since: NOW.getTime(),
  };

  it('describes link creation without claiming the quote was sent', () => {
    render(
      <TownHouseCard
        house={house}
        van={1}
        events={[event(1, 1, 'quote.link_created', 20)]}
        now={NOW}
        canDecide
        onClose={() => undefined}
      />,
    );
    const timeline = within(screen.getByRole('list', { name: 'Today on this job' }));
    expect(timeline.getByRole('listitem')).toHaveTextContent('Quote link created');
    expect(timeline.queryByText(/Quote sent/)).toBeNull();
  });

  it('take extra actions: the place "Move this job" will go', async () => {
    const moved = vi.fn();
    render(
      <TownHouseCard
        house={house}
        van={1}
        events={[]}
        now={NOW}
        canDecide
        actions={[{ label: 'Move this job', onSelect: moved }]}
        onClose={() => undefined}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Move this job' }));
    expect(moved).toHaveBeenCalledOnce();
  });

  it('offer nothing of their own to move a job: that is not built here', () => {
    render(<TownHouseCard house={house} van={1} events={[]} now={NOW} canDecide onClose={() => undefined} />);
    expect(screen.queryByText(/move/i)).toBeNull();
  });

  it('show a van at home in its district, and keep the handyman’s screens from someone who may not decide', () => {
    render(
      <TownVanCard
        van={{ handymanId: VAN_1, van: 4, baseDistrict: 'NG7', mode: 'home', jobId: null, setOffAt: null }}
        job={null}
        canDecide={false}
        actions={[{ label: 'Move this job', href: '/desk/jobs' }]}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('At home in NG7.')).toBeVisible();
    expect(screen.queryByText('His profile')).toBeNull();
    expect(screen.getByText('Move this job')).toBeVisible();
  });
});

describe('the call pop-up', () => {
  const bridgeId = uuid(91);
  const facts = { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'uncertain' as const };
  const ringing = answer('deskCalls', { items: [{ bridgeId, status: 'ringing_business', facts }] });

  it('asks every few seconds, not every thirty', () => {
    expect(CALLS_REFRESH_MS).toBeLessThanOrEqual(5_000);
    expect(CALLS_REFRESH_MS).toBeLessThan(LIVE_REFRESH_MS);
  });

  it.each([
    ['/desk/town', 'the street'],
    ['/desk/jobs', 'all jobs'],
    ['/desk', 'the queue'],
  ])('shows over %s (%s), and says the call is answered on the phone', async (at) => {
    renderApp({
      answers: {
        ...answers(),
        ...answer('deskJobs', { jobs: [] }),
        ...answer('deskExceptions', { items: [] }),
        ...ringing,
      },
      at,
    });
    const popup = within(await screen.findByRole('region', { name: "Ben's calls" }));
    expect(popup.getByLabelText('Customer name')).toHaveValue('Alex');
    expect(popup.getByText(/Answer it there/)).toBeVisible();
    expect(screen.getAllByRole('region', { name: "Ben's calls" })).toHaveLength(1);
  });

  it('is not on a screen that is not the desk’s', async () => {
    renderApp({ answers: { ...answer('me', meAs('contractor')), ...ringing }, at: '/work' });
    await screen.findByRole('navigation', { name: /Main|Handyman/i }).catch(() => null);
    expect(screen.queryByRole('region', { name: "Ben's calls" })).toBeNull();
  });

  it('can be put aside without losing what was typed, and shows itself again', async () => {
    renderApp({ answers: { ...answers(), ...ringing }, at: '/desk/town' });
    const popup = within(await screen.findByRole('region', { name: "Ben's calls" }));
    await userEvent.clear(popup.getByLabelText('Customer name'));
    await userEvent.type(popup.getByLabelText('Customer name'), 'Robin');
    await userEvent.click(popup.getByRole('button', { name: 'Hide' }));
    expect(popup.getByLabelText('Customer name')).not.toBeVisible();
    expect(popup.getByRole('heading', { name: 'Live call' })).toBeVisible();
    await userEvent.click(popup.getByRole('button', { name: 'Show' }));
    expect(popup.getByLabelText('Customer name')).toHaveValue('Robin');
  });
});

describe('street layout capacity and geographic van groups', () => {
  const scene = (view: DeskTownView) =>
    sceneOf(
      foldTown(emptyTown(), view),
      { now: NOW.getTime(), today: view.day, dayStart: Date.parse(view.dayStart) },
      new Map(),
      { detail: 'street', kindWords: (kind) => kind },
    );

  it('keeps sixteen job plots available with or without homes', () => {
    const jobs = Array.from({ length: 16 }, (_, i) =>
      townJob(i + 1, {
        exceptions: [{ id: `complaint:${uuid(i + 1)}`, kind: 'complaint', since: ago(10) }],
      }),
    );
    for (const handymen of [[], town().handymen]) {
      const picture = scene(town({ jobs, handymen, events: [] }));
      expect(picture.houses).toHaveLength(16);
      expect(picture.over).toHaveLength(0);
      for (const home of picture.homes) {
        expect(picture.houses.some((house) => house.plot === home.plot)).toBe(false);
        expect(
          picture.houses.every(
            (house) => Math.abs(house.gx - home.gx) >= 1.7 || Math.abs(house.gy - home.gy) >= 1.7,
          ),
        ).toBe(true);
      }
    }
  });

  it('groups home and working vans together only when their districts match', () => {
    const handymen = Array.from({ length: 6 }, (_, i) => ({
      handymanId: uuid(900 + i),
      van: i + 1,
      baseDistrict: i === 5 ? 'NG5' : 'NG7',
    }));
    const jobs = handymen.slice(0, 2).map((handyman, i) =>
      townJob(i + 1, {
        handymanId: handyman.handymanId,
        stage: 'in_progress',
        progress: 'arrived',
      }),
    );
    const picture = scene(town({ handymen, jobs, events: [] }));
    expect(picture.vans).toHaveLength(2);
    expect(picture.vans.find((van) => van.group)).toMatchObject({
      number: 5,
      name: '5 vans in NG7.',
    });
    expect(picture.vans.find((van) => !van.group)).toMatchObject({ number: 6 });
  });

  it.each(['home', 'arrived', 'on_my_way'] as const)('groups five vans geographically in mode %s', (mode) => {
    for (const count of [4, 5]) {
      const handymen = Array.from({ length: count }, (_, i) => ({
        handymanId: uuid(900 + i),
        van: i + 1,
        baseDistrict: 'NG7',
      }));
      const jobs =
        mode === 'home'
          ? []
          : handymen.map((handyman, i) =>
              townJob(i + 1, {
                handymanId: handyman.handymanId,
                stage: 'in_progress',
                progress: mode,
              }),
            );
      const picture = scene(town({ handymen, jobs, events: [] }));
      expect(picture.vans).toHaveLength(count === 4 ? 4 : 1);
      if (count === 5)
        expect(picture.vans[0]).toMatchObject({
          group: true,
          number: 5,
          name: '5 vans in NG7.',
        });
    }
  });
});
