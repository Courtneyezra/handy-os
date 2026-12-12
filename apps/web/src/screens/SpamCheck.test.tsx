// @vitest-environment jsdom
/**
 * Intent: the captain's ask of 10 Dec 2026, "We need future suspected spams to be tagged and we can
 * un-tick after manually checking", and their pick of "One Spam to check card on the pile while any
 * tag waits". What Ben presses and what the page then asks of the API; what the API does with it is
 * tools/v1/spam-sender.test.ts.
 */
import type { DeskSpamTag } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { pathOf } from '../api/client';
import { emptyDeskHome, meAs, uuid } from '../test/fixtures';
import { answer, renderApp, type Answers } from '../test/harness';

const tag: DeskSpamTag = {
  id: uuid(920),
  partyId: uuid(902),
  name: 'Lead Boost Example',
  address: '+447700900901',
  channel: 'whatsapp',
  status: 'tagged',
  sure: 97,
  taggedAt: '2026-10-02T09:15:00Z',
  words: 'We can get your business more leads',
  call: false,
  again: 1,
  lastAt: '2026-10-02T09:40:00Z',
};

const desk = (tags: DeskSpamTag[]): Answers => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskExceptions', { items: [] }),
  ...answer('deskHome', emptyDeskHome()),
  ...answer('deskSpamTags', { tags }),
});

const card = () => screen.findByRole('region', { name: 'Needs you' });

it('puts one card on the pile while a tag waits, and takes it off once he says it looks right', async () => {
  const answers: Answers = { ...desk([tag]), ...answer('confirmSpam', { outcome: 'done' }) };
  const { calls } = renderApp({ at: '/desk', answers });
  const shown = await card();
  expect(within(shown).getByRole('heading', { name: 'Spam to check' })).toBeVisible();
  expect(within(shown).getByText('WhatsApp · Fri 2 Oct, 10:15 · 97% sure · wrote again once')).toBeVisible();
  expect(screen.getByRole('button', { name: /Spam to check.*1 sender tagged/ })).toBeVisible();

  Object.assign(answers, answer('deskSpamTags', { tags: [{ ...tag, status: 'checked' }] }));
  await userEvent.click(within(shown).getByRole('button', { name: 'Looks right' }));
  // As every card the pile held does once nothing waits on it.
  expect(await screen.findByText('Done. Nothing more needs you here.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Looks right' })).toBeNull();
  expect(calls).toContainEqual(
    expect.objectContaining({ path: pathOf('confirmSpam'), method: 'POST', body: { ids: [tag.id] } }),
  );
});

it('unticks a sender from the card', async () => {
  const { calls } = renderApp({
    at: '/desk',
    answers: {
      ...desk([tag]),
      ...answer('stopIgnoringSender', { outcome: 'done' }, { partyId: tag.partyId }),
    },
  });
  await userEvent.click(within(await card()).getByRole('checkbox', { name: 'Spam: Lead Boost Example' }));
  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('stopIgnoringSender', { partyId: tag.partyId }),
        method: 'POST',
      }),
    ),
  );
});

it('lays no card when every tag has been looked at', async () => {
  renderApp({ at: '/desk', answers: desk([{ ...tag, status: 'checked' }]) });
  // The brief is what the stage holds with no card up.
  await waitFor(() => expect(screen.getByText('Nothing needs you.')).toBeVisible());
  expect(screen.queryByRole('heading', { name: 'Spam to check' })).toBeNull();
});

// The captain's answer of 11 Dec 2026 on where every tag is opened once none waits: "Add an All tags
// link in Activity's Latest whenever any tag exists".
it('opens every tag from Latest when none waits to be checked', async () => {
  renderApp({ at: '/desk', answers: desk([{ ...tag, status: 'checked' }]) });
  await userEvent.click(await screen.findByRole('button', { name: 'Latest' }));
  await userEvent.click(screen.getByRole('button', { name: 'All tags' }));
  const shown = await screen.findByRole('region', { name: 'Spam tags' });
  expect(within(shown).getByRole('checkbox', { name: 'Spam: Lead Boost Example' })).toBeChecked();
  expect(within(shown).queryByRole('button', { name: 'All look right' })).toBeNull();
  await userEvent.click(within(shown).getByRole('button', { name: 'Back to cards' }));
  expect(screen.queryByRole('region', { name: 'Spam tags' })).toBeNull();
});
