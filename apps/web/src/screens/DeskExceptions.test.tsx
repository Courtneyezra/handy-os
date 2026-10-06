// @vitest-environment jsdom
/** Ben's queue: only what needs him, ranked, each with the context to decide it. */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo, sheet, trail, unassigned } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const ME = answer('me', meAs('operator', 'Test Operator'));

const outside: ExceptionItem = {
  id: 'outside_guardrails:quote-1',
  kind: 'outside_guardrails',
  job: job(7, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Customer',
  since: minutesAgo(45),
  handymanName: 'Test Handyman',
  estimatedMinutes: 240,
  proposedMinutes: 330,
  bandPercent: 25,
};
const held: ExceptionItem = {
  id: 'held:hold-1',
  kind: 'held',
  job: job(8, { title: 'Put up shelves in the study' }),
  customerName: 'Test Customer',
  since: minutesAgo(26 * 60),
  reason: 'refund_request',
};

/** The queue's own items, in order: not the lists inside a card. */
const cards = () => {
  const queue = screen.getByRole('list', { name: 'What needs you, in order' });
  return within(queue)
    .getAllByRole('listitem')
    .filter((item) => item.parentElement === queue);
};
const part = (card: HTMLElement, term: string) => within(card).getByText(term).closest('div')!;

describe('the exceptions queue', () => {
  it('lists what needs him in the order it came, numbered, saying how long each has waited', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', {
          items: [
            held,
            unassigned(5, 180, []),
            unassigned(6, 90, [trail(1), trail(2, { response: 'timed_out' })]),
            outside,
          ],
        }),
      },
    });
    expect(await screen.findByText('4 things waiting, the longest wait first.')).toBeInTheDocument();
    expect(cards().map((card) => within(card).getByRole('heading').textContent)).toEqual([
      'Put up shelves in the study',
      'Replace a cracked window pane',
      'Repair the garden fence',
      'Fit a new kitchen worktop',
    ]);
    expect(cards().map((card) => within(card).getByLabelText(/in the queue/).textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect(cards().map((card) => within(card).getByText(/^Waiting/).textContent)).toEqual([
      'Waiting 1 day',
      'Waiting 3h',
      'Waiting 1h',
      'Waiting 45 min',
    ]);
  });

  it('carries, on the card, what happened, why it stopped and what he can do, for a job nobody took', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', {
          items: [unassigned(6, 90, [trail(1), trail(2, { response: 'timed_out' })])],
        }),
      },
    });
    const [card] = await screen.findByRole('list', { name: 'What needs you, in order' }).then(cards);
    expect(card).toHaveTextContent('Unassigned');
    expect(card).toHaveTextContent('For Test Customer');
    expect(card).toHaveTextContent('Nottingham NG2');
    expect(part(card!, 'What happened')).toHaveTextContent('Offered to 2 handymen; nobody took it.');
    expect(part(card!, 'What happened')).toHaveTextContent('1. Test Handymandeclined, 09:10');
    expect(part(card!, 'What happened')).toHaveTextContent('2. Test Handyman Twono answer, 09:40');
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'The offers ran out 09:30, so nobody holds the job.',
    );
    expect(
      within(part(card!, 'Your options'))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Assign a handyman by hand', 'Offer it round again']);
  });

  it('says there was nobody to offer a job to, when there was not', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [unassigned(5, 180, [])] }) } });
    const [card] = await screen.findByRole('list', { name: 'What needs you, in order' }).then(cards);
    expect(part(card!, 'What happened')).toHaveTextContent('There was no handyman to offer it to.');
    expect(part(card!, 'Why it stopped')).toHaveTextContent('It came to the desk 08:00 with nobody matched.');
  });

  it('shows a quote outside its guardrails with both times and the band, and never a price', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [outside] }) } });
    const [card] = await screen.findByRole('list', { name: 'What needs you, in order' }).then(cards);
    expect(card).toHaveTextContent('Outside guardrails');
    expect(part(card!, 'What happened')).toHaveTextContent(
      'Test Handyman asked for 5h 30m; the estimate was 4h (38% more).',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'He may change the time by up to 25% himself. Beyond that it is yours to approve.',
    );
    expect(
      within(part(card!, 'Your options'))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(["Approve the handyman's time", 'Keep the estimate']);
    expect(document.body).not.toHaveTextContent('£');
  });

  it('shows a held item with the reason it was held', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [held] }) } });
    const [card] = await screen.findByRole('list', { name: 'What needs you, in order' }).then(cards);
    expect(card).toHaveTextContent('Held: refund request');
    expect(part(card!, 'What happened')).toHaveTextContent(
      'The desk held this for a person: refund request.',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent('It goes no further until someone decides.');
  });

  it('shows nothing when nothing needs him, and says that is what it means', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [] }) } });
    expect(await screen.findByText('Nothing needs you')).toBeInTheDocument();
    expect(screen.getByText('Jobs that are going fine do not show here.')).toBeInTheDocument();
    expect(screen.getByText('Only what needs a decision shows here.')).toBeInTheDocument();
  });

  it('opens the job from its card, with the whole record one step away', async () => {
    const item = unassigned(6, 90, [trail(1)]);
    const { path } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('jobSheet', sheet({ viewer: 'desk', job: item.job, lead: null, offers: [trail(1)] }), {
          jobId: item.job.jobId,
        }),
      },
    });
    await userEvent.click(await screen.findByRole('link', { name: 'Repair the garden fence' }));
    expect(await screen.findByRole('region', { name: 'Who holds it' })).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${item.job.jobId}`);
  });
});
