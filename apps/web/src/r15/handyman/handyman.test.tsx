// @vitest-environment jsdom
// Intent: HAO-1755 handyman-screens. The handyman's screens draw no price, total or customer pay;
// agreed work carries on while only the changed lines wait; a draft made without signal is shown as
// pending and checked against the latest scope; the payer's page shows the lines and new total and
// never mentions AI. The tab bar is the staff bar with Today current.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { moments as cam } from './HandyCamScreen.preview';
import { HandyCamScreen } from './HandyCamScreen';
import { moments as found } from './FoundWorkScreen.preview';
import { FoundWorkScreen } from './FoundWorkScreen';
import { moments as payer } from './PayerApprovalPage.preview';
import { PayerApprovalPage } from './PayerApprovalPage';
import { moments as today } from './TodayScreen.preview';
import { TodayScreen } from './TodayScreen';

afterEach(cleanup);

const camOf = (id: string) => cam.find((m) => m.id === id)!.props;

describe('handyman screens', () => {
  it('draw no price, total or amount of money in any moment', () => {
    const drawn = [
      ...today.map((m) => render(<TodayScreen {...m.props} />)),
      ...cam.map((m) => render(<HandyCamScreen {...m.props} />)),
      ...found.map((m) => render(<FoundWorkScreen {...m.props} />)),
    ];
    for (const { container } of drawn) {
      expect(container.textContent ?? '').not.toMatch(/[£$€]|\btotal\b|\bprice\b|\bquote\b/i);
    }
  });

  it('carry the staff tab bar with Today current', () => {
    render(<TodayScreen {...today[0]!.props} />);
    const bar = screen.getByRole('navigation', { name: 'Tabs' });
    expect(
      within(bar)
        .getAllByText(/./)
        .map((t) => t.textContent),
    ).toEqual(['Feed', 'Work', 'Today', 'Messages', 'Me']);
    expect(bar.querySelector('[aria-current="page"]')?.textContent).toBe('Today');
  });

  it('keep agreed work carrying on while only the changed lines wait', () => {
    const { container } = render(<HandyCamScreen {...camOf('waiting')} />);
    const rows = [...container.querySelectorAll('.r15h-scope')];
    const status = (title: string) =>
      rows.find((r) => r.textContent?.includes(title))?.getAttribute('data-status');
    expect(status('Fit the new basin tap')).toBe('agreed');
    expect(status('Replace the rotten floor panel')).toBe('waiting');
    expect(status('Fit an isolating valve')).toBe('waiting');
  });

  it('shows Handy’s read for the handyman to confirm', () => {
    render(<HandyCamScreen {...camOf('read')} />);
    expect(screen.getByRole('region', { name: 'Handy’s read' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm and send' })).toBeTruthy();
  });

  it('keeps a draft made without signal pending, then checks it against the latest scope', () => {
    const offline = render(<HandyCamScreen {...camOf('no-signal')} />);
    expect(screen.getByRole('status').textContent).toMatch(/No signal/);
    expect(screen.getByText(/checked against the latest scope before it goes/)).toBeTruthy();
    expect(offline.container.querySelectorAll('[data-status="pending-send"]')).toHaveLength(2);
    cleanup();
    render(<HandyCamScreen {...camOf('checked')} />);
    expect(screen.getByText(/Checked against scope version 3/)).toBeTruthy();
  });

  it('draws Found Work’s steps in every state', () => {
    for (const m of found) {
      const { container } = render(<FoundWorkScreen {...m.props} />);
      expect(container.querySelectorAll('.r15h-steps li')).toHaveLength(3);
      cleanup();
    }
  });
});

describe('payer’s approval page', () => {
  it('shows the lines and the new total, and never mentions AI', () => {
    const { container } = render(<PayerApprovalPage {...payer[0]!.props} />);
    expect(screen.getByText('£274.00')).toBeTruthy();
    expect(screen.getByText('Replace the rotten floor panel')).toBeTruthy();
    expect(container.textContent ?? '').not.toMatch(/\bAI\b|artificial|handy ai/i);
  });

  it('keeps the old total when the change is declined', () => {
    render(<PayerApprovalPage {...payer[2]!.props} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/left out/);
  });
});
