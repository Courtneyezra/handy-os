// @vitest-environment jsdom
/**
 * A home visit on the handyman's phone. The intent: home visits appear in running-late messages, so
 * he says he is late from the visit as he does from a job.
 *
 * A second intent is piece 5 of the approved landlord offer plan (video visit): "the handyman confirms
 * with one tap a room", and the captain's pick that the tenant's upkeep, 1 to 5, is for the landlord.
 */
import type { HandymanVisitView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { meAs } from '../test/fixtures';
import { standInCamera } from '../test/recorder';
import { answer, renderApp } from '../test/harness';

const VISIT = '00000000-0000-4000-8000-000000000b01';
const LATE = `/v1/handyman/visits/${VISIT}/running-late`;

// The harness clock is Tuesday 6 October 2026, 11:00 in London.
const view: HandymanVisitView = {
  visitId: VISIT,
  address: '14 Test Road, Beeston, NG9 2AB',
  day: '2026-10-06',
  slot: 'pm',
  tenants: ['Sam'],
  blocked: null,
  started: false,
  finished: false,
  fixMinutesUsed: 0,
  fixMinutesIncluded: 60,
  checks: [],
  upkeep: { enabled: true, score: null, suggested: null },
  missing: [],
  wishes: [],
  pay: {
    approvedPayPence: 6000,
    materialsPence: 0,
    owedPence: 0,
    paidPence: 0,
    status: 'not_approved',
    paidOn: null,
  },
};
const answers = (shown: HandymanVisitView) => ({
  ...answer('me', meAs('contractor')),
  ...answer('handymanVisit', shown, { visitId: VISIT }),
  ...answer('handymanVisitRunningLate', { told: 1, toMove: 1 }, { visitId: VISIT }),
});

describe('running late for a home visit', () => {
  it('sends how late he is from a visit booked today, and says who is being told', async () => {
    const { calls } = renderApp({ at: `/visits/${VISIT}`, answers: answers(view) });
    await userEvent.click(await screen.findByRole('button', { name: 'Running late' }));
    const how = screen.getByRole('group', { name: 'How late are you' });
    await userEvent.click(within(how).getByRole('button', { name: '30 min' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      '1 household is being told the new time. 1 household is being told the visit no longer fits the day.',
    );
    expect(calls.filter((call) => call.path === LATE).map((call) => call.body)).toEqual([{ minutes: 30 }]);
  });

  it('is not offered for a visit on another day', async () => {
    renderApp({
      at: `/visits/${VISIT}`,
      answers: answers({ ...view, day: '2026-10-07', blocked: 'not_the_day' }),
    });
    expect(await screen.findByRole('button', { name: 'Start the visit' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Running late' })).not.toBeInTheDocument();
  });
});

describe('a room filmed on a visit', () => {
  const CHECK = '00000000-0000-4000-8000-000000000c01';
  const kitchen = {
    checkId: CHECK,
    kind: 'room' as const,
    name: 'Kitchen',
    state: null,
    note: '',
    fixMinutes: 0,
    photo: null,
    before: null,
    after: null,
    video: { documentId: '00000000-0000-4000-8000-000000000d01', url: 'https://files.example.invalid/clip' },
    draft: {
      videoId: '00000000-0000-4000-8000-000000000d01',
      state: 'needs_work' as const,
      note: 'The oven door seal is split',
      said: 'Said: the seal is split.',
      upkeep: 4,
      items: [{ item: 'Oven', make: 'Bosch', model: '', year: null }],
      places: [{ kind: 'stopcock' as const, where: 'Under the sink', note: '' }],
    },
  };
  const walking: HandymanVisitView = {
    ...view,
    started: true,
    checks: [kitchen],
    upkeep: { enabled: true, score: null, suggested: 4 },
    missing: [{ checkId: CHECK, name: 'Kitchen', needs: ['answer'] }],
  };

  it('shows Handy’s reading and confirms the room, with its file items, in one tap', async () => {
    const { calls } = renderApp({
      at: `/visits/${VISIT}`,
      answers: {
        ...answers(walking),
        ...answer('handymanVisitConfirmRoom', { ok: true }, { visitId: VISIT, checkId: CHECK }),
      },
    });
    const reading = await screen.findByRole('region', { name: 'Handy’s reading of Kitchen' });
    expect(reading).toHaveTextContent('Needs work: The oven door seal is split');
    expect(reading).toHaveTextContent('For the home’s file: Oven Bosch');
    await userEvent.click(within(reading).getByRole('button', { name: 'Confirm Kitchen' }));
    expect(
      calls
        .filter((call) => call.path === `/v1/handyman/visits/${VISIT}/checks/${CHECK}/confirm`)
        .map((call) => call.body),
    ).toEqual([{}]);
  });

  it('offers the suggested upkeep score and sends the one he picks, for the landlord only', async () => {
    const { calls } = renderApp({
      at: `/visits/${VISIT}`,
      answers: { ...answers(walking), ...answer('handymanVisitUpkeep', { ok: true }, { visitId: VISIT }) },
    });
    const group = await screen.findByRole('group', { name: 'Upkeep score' });
    expect(within(group).getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Tenant upkeep' })).toHaveTextContent(
      'The landlord sees this score; the tenant does not.',
    );
    await userEvent.click(within(group).getByRole('button', { name: '2' }));
    expect(
      calls.filter((call) => call.path === `/v1/handyman/visits/${VISIT}/upkeep`).map((call) => call.body),
    ).toEqual([{ score: 2 }]);
  });

  it('offers no upkeep score while the business has it switched off', async () => {
    renderApp({
      at: `/visits/${VISIT}`,
      answers: answers({ ...walking, upkeep: { enabled: false, score: null, suggested: null } }),
    });
    expect(await screen.findByRole('region', { name: 'Handy’s reading of Kitchen' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Tenant upkeep' })).not.toBeInTheDocument();
  });

  it('looks at the visit again while a clip waits for Handy’s reading, so the reading appears by itself', async () => {
    const waiting: HandymanVisitView = {
      ...walking,
      checks: [{ ...kitchen, draft: null }],
    };
    const { calls } = renderApp({ at: `/visits/${VISIT}`, answers: answers(waiting) });
    expect(await screen.findByText('Handy is reading the clip.')).toBeInTheDocument();
    const reads = () => calls.filter((call) => call.path === `/v1/handyman/visits/${VISIT}`).length;
    const before = reads();
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 8000 });
  });

  it('films a room for up to a minute, the limit shown while it records', async () => {
    standInCamera();
    renderApp({
      at: `/visits/${VISIT}`,
      answers: answers({ ...walking, checks: [{ ...kitchen, video: null, draft: null }] }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Record video' }));
    expect(await screen.findByText(/Recording 0:00 of 1:00/)).toBeInTheDocument();
  });
});
