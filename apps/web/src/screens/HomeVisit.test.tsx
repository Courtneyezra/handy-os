// @vitest-environment jsdom
/**
 * A home visit on the handyman's phone. The intent: home visits appear in running-late messages, so
 * he says he is late from the visit as he does from a job.
 */
import type { HandymanVisitView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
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
