// @vitest-environment jsdom
/**
 * Every open job, which folded into the Pipeline (ruling 290): a job to keep an eye on is badged with
 * why (the founder's rulings 159 and 251), and an urgent one carries its Priority marker (ruling 284).
 */
import type { DeskJobCard, PipelineCard } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const card = (n: number, title: string, keepAnEye?: DeskJobCard['keepAnEye']): DeskJobCard => ({
  ...job(n, { title, stage: 'quoted' }),
  customerName: 'Taylor Sample',
  customerPartyId: `00000000-0000-4000-8000-00000000080${n}`,
  leadName: null,
  ...(keepAnEye ? { keepAnEye } : {}),
});
const tile = (n: number, title: string): PipelineCard => ({
  key: uuid(n),
  place: 'sent',
  jobId: uuid(n),
  callerPartyId: null,
  exceptionId: null,
  title,
  district: 'NG2',
  holder: null,
  standing: 'quote_sent',
  since: minutesAgo(30),
  bookedDay: null,
  slot: null,
  hold: null,
});
const pipeline = (jobs: DeskJobCard[]) =>
  renderApp({
    at: '/desk/pipeline',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskExceptions', { items: [] }),
      ...answer('deskHome', emptyDeskHome({ pipeline: jobs.map((one, n) => tile(n + 1, one.title)) })),
      ...answer('deskJobs', { jobs }),
    },
  });

it('names why on a job to keep an eye on, and badges no other', async () => {
  pipeline([card(1, 'Fit an office kitchen', ['big', 'complex', 'commercial']), card(2, 'Rehang a door')]);
  const flagged = await screen.findByRole('button', { name: /Fit an office kitchen/ });
  expect(await within(flagged).findByText('Keep an eye: big, complex, commercial')).toBeVisible();
  const plain = screen.getByRole('button', { name: /Rehang a door/ });
  expect(within(plain).queryByText(/Keep an eye/)).toBeNull();
});

it('marks an urgent job Priority, and no other', async () => {
  pipeline([
    {
      ...card(1, 'Stop a dripping tap'),
      customerTimeframe: { urgency: 'urgent', byDate: null, label: 'as soon as possible' },
    },
    {
      ...card(2, 'Rehang a door'),
      customerTimeframe: { urgency: 'this_week', byDate: null, label: 'this week' },
    },
  ]);
  const urgent = await screen.findByRole('button', { name: /Stop a dripping tap/ });
  expect(await within(urgent).findByText('Priority')).toBeVisible();
  expect(within(screen.getByRole('button', { name: /Rehang a door/ })).queryByText('Priority')).toBeNull();
});
