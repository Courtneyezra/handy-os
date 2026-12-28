// @vitest-environment jsdom
// Intent: HAO-1755 founder-screens. Controls lists the four money powers, each off with Handy only
// suggesting until it has a limit and a review date; previewing a limit writes no setting; the share
// of paid jobs nobody touched opens onto its jobs; Handy's suggestion shows only after Ben decides.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ControlsScreen } from './ControlsScreen';
import { moments as controls } from './ControlsScreen.preview';
import { WeekScreen } from './WeekScreen';
import { moments as week } from './WeekScreen.preview';

afterEach(cleanup);

const controlsOf = (id: string) => controls.find((m) => m.id === id)!.props;
const weekOf = (id: string) => week.find((m) => m.id === id)!.props;

describe('Founder Controls', () => {
  it('lists the four money powers, all off until a limit and review date are given', () => {
    const { container } = render(<ControlsScreen {...controlsOf('off')} />);
    const list = container.querySelector('ul.r15f-powers') as HTMLElement;
    const rows = within(list)
      .getAllByRole('listitem')
      .filter((li) => li.classList.contains('r15f-power'));
    expect(rows.map((r) => r.querySelector('b')!.textContent)).toEqual([
      'Quote discount',
      'Goodwill',
      'Refund',
      'Return visit',
    ]);
    for (const row of rows) expect(row.textContent).toMatch(/Off · /);
    expect(screen.getAllByText('A limit and a review date')).toHaveLength(4);
  });

  it('draws a previewed limit without turning the power on', () => {
    render(<ControlsScreen {...controlsOf('previewing')} />);
    const form = screen.getByRole('region', { name: 'Preview a Goodwill limit' });
    expect(within(form).getByDisplayValue('31 March 2027')).toBeTruthy();
    expect(within(form).getByText(/Goodwill is still off and no setting was written/)).toBeTruthy();
    expect(screen.queryByText(/^On · /)).toBeNull();
  });

  it('shows the limit and review date once goodwill is on, and the other three stay off', () => {
    render(<ControlsScreen {...controlsOf('goodwill-on')} />);
    expect(screen.getByText('On · £25 per incident, £200 a month')).toBeTruthy();
    expect(screen.getAllByText(/^Off · /)).toHaveLength(3);
  });

  it('hides Handy’s suggestion on a case Ben has not decided', () => {
    render(<ControlsScreen {...controlsOf('off')} />);
    const table = screen.getByRole('table');
    const open = within(table).getByRole('row', { name: /Second visit/ });
    expect(open.textContent).toContain('Not decided yet');
    expect(open.textContent).toContain('Hidden until Ben decides');
    expect(open.textContent).not.toContain('Goodwill £15');
    const decided = within(table).getByRole('row', { name: /Late arrival/ });
    expect(decided.textContent).toContain('Goodwill £20');
    expect(decided.textContent).toContain('Goodwill £25');
  });

  it('shows the untouched share and opens onto the jobs behind it', () => {
    const { container, rerender } = render(<ControlsScreen {...controlsOf('off')} />);
    expect(screen.getByText('71%')).toBeTruthy();
    expect(container.querySelector('details')!.open).toBe(false);
    rerender(<ControlsScreen {...controlsOf('goodwill-on')} />);
    expect(container.querySelector('details')!.open).toBe(true);
    expect(screen.getByText('JOB-101')).toBeTruthy();
  });
});

describe('Founder week band', () => {
  it('says the week in the band and shows the untouched share', () => {
    render(<WeekScreen {...weekOf('steady')} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('A steady week. 71% ran untouched.');
    expect(screen.getByText('71%')).toBeTruthy();
  });

  it('lights the figure that needs a look when the untouched share falls', () => {
    const { container } = render(<WeekScreen {...weekOf('drifting')} />);
    expect(container.querySelectorAll('.r15f-lit')).toHaveLength(1);
    expect(screen.getByText('48%')).toBeTruthy();
  });
});
