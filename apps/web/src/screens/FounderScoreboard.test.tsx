// @vitest-environment jsdom
/** The scoreboard, read only: the harness's latest run of each tier, or plainly that there is none. */
import type { ChatMarksView, EvalScoreboard, EvalScoreboardView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

function gateRun(): EvalScoreboard {
  return {
    version: 1,
    runId: 'harness-gate-2026-10-05',
    tier: 'gate',
    startedAt: '2026-10-05T08:00:00.000Z',
    endedAt: '2026-10-05T08:12:00.000Z',
    commit: 'abc1234',
    pass: false,
    finishLine: {
      pass: false,
      rows: [
        {
          measure: 'quotes_reached',
          label: 'Quotes reached',
          n: 17,
          of: 20,
          rate: 0.85,
          bar: 'at least 85%',
          pass: true,
        },
        {
          measure: 'needless_ben',
          label: 'Needless Ben',
          n: 3,
          of: 20,
          rate: 0.15,
          bar: 'under 10%',
          pass: false,
        },
      ],
    },
    sets: [
      {
        set: 'golden',
        status: 'failed',
        items: 20,
        passed: 17,
        outside: 2,
        spentPence: 0,
        durationMs: 80_000,
        note: null,
      },
      {
        set: 'scoping',
        status: 'spend_stopped',
        items: 12,
        passed: 9,
        outside: 0,
        spentPence: 150,
        durationMs: 45_000,
        note: 'The run cap was reached.',
      },
    ],
    topFailures: [
      {
        set: 'golden',
        id: 'golden-boiler-leak',
        misses: ['needless_ben', 'stall'],
        detail: 'Handed a simple tap washer job to Ben.',
      },
    ],
    failureCount: 4,
    spentPence: 150,
  };
}

function scoreboard(over: Partial<EvalScoreboardView> = {}): EvalScoreboardView {
  return {
    source: 'directory',
    tiers: [
      { tier: 'gate', latest: gateRun() },
      { tier: 'live', latest: null },
    ],
    unavailable: null,
    ...over,
  };
}

const owner = answer('me', meAs('owner', 'Test Owner'));
const noMonth: ChatMarksView = { month: null, rows: [], marked: 0, compared: 0, agreed: 0 };
const nothingCounted = {
  ...answer('deskScore', { days: [] }),
  ...answer('deskChatMarks', noMonth),
};

describe('the scoreboard', () => {
  it('shows the latest gate run: its finish line, its sets and its worst failures', async () => {
    renderApp({
      at: '/founder/scoreboard',
      answers: { ...owner, ...nothingCounted, ...answer('founderEvals', scoreboard()) },
    });
    expect(await screen.findByRole('heading', { name: 'Scoreboard' })).toBeInTheDocument();
    expect(screen.getByText('Read from the results directory')).toBeInTheDocument();

    const gate = screen.getByRole('region', { name: 'Gate: scripted models' });
    expect(within(gate).getByText('harness-gate-2026-10-05')).toBeInTheDocument();
    expect(within(gate).getByText('abc1234')).toBeInTheDocument();
    expect(within(gate).getByText('Not passed')).toBeInTheDocument();
    expect(within(gate).getByText('Finish line not met')).toBeInTheDocument();

    const finish = within(gate).getByRole('table', { name: 'Finish line, Gate: scripted models' });
    const quotes = within(finish).getByRole('row', { name: /Quotes reached/ });
    expect(
      within(quotes)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['17 of 20', '85%', 'at least 85%', 'Yes']);
    const ben = within(finish).getByRole('row', { name: /Needless Ben/ });
    expect(
      within(ben)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['3 of 20', '15%', 'under 10%', 'No']);

    const sets = within(gate).getByRole('table', { name: 'Sets, Gate: scripted models' });
    const scoping = within(sets).getByRole('row', { name: /Scoping/ });
    expect(
      within(scoping)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Stopped at the spend capThe run cap was reached.', '9 of 12', '0', '£1.50', '45s']);
    expect(within(sets).getByRole('row', { name: /Golden/ })).toHaveTextContent('1m 20s');

    const failures = within(gate).getByRole('table', { name: 'Top failures, Gate: scripted models' });
    expect(within(failures).getByText('golden-boiler-leak')).toBeInTheDocument();
    expect(within(failures).getByText('Needless ben, Stall')).toBeInTheDocument();
    expect(within(failures).getByText('Handed a simple tap washer job to Ben.')).toBeInTheDocument();
    expect(within(gate).getByText('The worst 1 of 4.')).toBeInTheDocument();

    // A tier with no run says so plainly.
    const live = screen.getByRole('region', { name: 'Live: real models' });
    expect(within(live).getByText('No live run yet.')).toBeInTheDocument();
    // Read only: the one button on the page is the shell's own.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Sign out']);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('says why when the source cannot be read, or none is configured', async () => {
    const unavailable =
      'No scoreboard source is configured: set LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY, or HANDY_EVAL_RESULTS_DIR.';
    renderApp({
      at: '/founder/scoreboard',
      answers: {
        ...owner,
        ...nothingCounted,
        ...answer(
          'founderEvals',
          scoreboard({
            source: 'none',
            tiers: [
              { tier: 'gate', latest: null },
              { tier: 'live', latest: null },
            ],
            unavailable,
          }),
        ),
      },
    });
    expect(await screen.findByText(unavailable)).toBeInTheDocument();
    expect(screen.getByText('No scoreboard source')).toBeInTheDocument();
    expect(screen.getByText('No gate run yet.')).toBeInTheDocument();
    expect(screen.getByText('No live run yet.')).toBeInTheDocument();
  });

  it('is on the founder’s menu', async () => {
    renderApp({
      at: '/founder/scoreboard',
      answers: { ...owner, ...nothingCounted, ...answer('founderEvals', scoreboard()) },
    });
    expect(await screen.findByRole('heading', { name: 'Scoreboard' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Scoreboard' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('is not a handyman’s, and is never asked for him', async () => {
    const { calls } = renderApp({
      at: '/founder/scoreboard',
      answers: answer('me', meAs('contractor', 'Test Handyman')),
    });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(calls.map((call) => call.path)).toEqual(['/v1/me']);
  });
});

describe('the real-chat counts and Ben’s marks', () => {
  const day = (date: string, counts: Record<string, number>) => ({ day: date, counts });
  const withCounts = {
    ...owner,
    ...answer('founderEvals', scoreboard()),
    ...answer('deskScore', {
      days: [
        day('2026-11-10', {
          chats: 12,
          replies_sent: 20,
          quote_messages: 4,
          quote_before_reply: 1,
          median_reply_seconds: 95,
        }),
        day('2026-11-09', {
          chats: 9,
          replies_sent: 14,
          quote_messages: 2,
          quote_before_reply: 0,
          median_reply_seconds: 60,
        }),
      ],
    }),
  };

  it('shows each night’s counts with a total, fault over what it is a share of', async () => {
    renderApp({ at: '/founder/scoreboard', answers: { ...withCounts, ...answer('deskChatMarks', noMonth) } });
    const region = await screen.findByRole('region', { name: 'Real chats, counted each night' });
    const row = within(within(region).getByRole('table', { name: 'Real chats, last days' })).getByRole(
      'row',
      {
        name: /Quote went before the reply/,
      },
    );
    expect(
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['1 of 6 (17%)', '1 of 4', '0 of 2']);
    const chats = within(region).getByRole('row', { name: /Chats with a message/ });
    expect(
      within(chats)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['21', '12', '9']);
  });

  it('says plainly when no night has been counted', async () => {
    renderApp({
      at: '/founder/scoreboard',
      answers: { ...owner, ...answer('founderEvals', scoreboard()), ...nothingCounted },
    });
    expect(await screen.findByText(/No night has been counted yet/)).toBeInTheDocument();
    expect(screen.getByText(/No month has been drawn yet/)).toBeInTheDocument();
  });

  it('lists the drawn chats, compares Ben with the judge, and sends a mark', async () => {
    const rows = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        day: '2026-10-04',
        jobId: '22222222-2222-4222-8222-222222222222',
        jobTitle: 'Rehang a cabinet door',
        mark: 'good' as const,
        judge: 'not_good' as const,
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        day: '2026-10-06',
        jobId: null,
        jobTitle: null,
        mark: null,
        judge: null,
      },
    ];
    const marksView: ChatMarksView = { month: '2026-10', rows, marked: 1, compared: 1, agreed: 0 };
    const { calls } = renderApp({
      at: '/founder/scoreboard',
      answers: {
        ...withCounts,
        ...answer('deskChatMarks', marksView),
        ...answer('deskChatMarkEdit', marksView),
      },
    });
    const region = await screen.findByRole('region', { name: "Ben's monthly marks" });
    expect(within(region).getByRole('status')).toHaveTextContent(
      'Chats drawn for 2026-10: 1 of 2 marked. Ben and the judge agree on 0 of the 1 both have marked (0%).',
    );
    expect(within(region).getByRole('link', { name: 'Rehang a cabinet door' })).toHaveAttribute(
      'href',
      '/jobs/22222222-2222-4222-8222-222222222222',
    );
    const open = within(region).getByRole('row', { name: /No job yet/ });
    await userEvent.click(within(open).getByRole('button', { name: 'Not good' }));
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.path).toBe('/v1/desk/chat-marks');
    expect(posted?.body).toEqual({ id: '33333333-3333-4333-8333-333333333333', mark: 'not_good' });
  });
});
