// @vitest-environment jsdom
/** All jobs: a job to keep an eye on is badged with why (the founder's rulings 159 and 251). */
import type { DeskJobCard } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { job, meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const card = (n: number, title: string, keepAnEye?: DeskJobCard['keepAnEye']): DeskJobCard => ({
  ...job(n, { title, stage: 'quoted' }),
  customerName: 'Taylor Sample',
  customerPartyId: `00000000-0000-4000-8000-00000000080${n}`,
  leadName: null,
  ...(keepAnEye ? { keepAnEye } : {}),
});

it('names why on a job to keep an eye on, and badges no other', async () => {
  renderApp({
    at: '/desk/jobs',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskJobs', {
        jobs: [card(1, 'Fit an office kitchen', ['big', 'complex', 'commercial']), card(2, 'Rehang a door')],
      }),
    },
  });
  const flagged = (await screen.findByRole('heading', { name: 'Fit an office kitchen' })).closest('li')!;
  expect(within(flagged).getByText('Keep an eye: big, complex, commercial')).toBeVisible();
  const plain = screen.getByRole('heading', { name: 'Rehang a door' }).closest('li')!;
  expect(within(plain).queryByText(/Keep an eye/)).toBeNull();
});
