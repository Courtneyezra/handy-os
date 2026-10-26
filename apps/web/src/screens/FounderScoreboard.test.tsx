// @vitest-environment jsdom
/** The scoreboard, read only: the harness's latest run of each tier, or plainly that there is none. */
import type { EvalScoreboard, EvalScoreboardView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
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

describe('the scoreboard', () => {
  it('shows the latest gate run: its finish line, its sets and its worst failures', async () => {
    renderApp({ at: '/founder/scoreboard', answers: { ...owner, ...answer('founderEvals', scoreboard()) } });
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

  it('is offered to Ben as well as the founder', async () => {
    renderApp({
      at: '/founder/scoreboard',
      answers: {
        ...answer('me', meAs('operator', 'Test Operator')),
        ...answer('founderEvals', scoreboard()),
      },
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
