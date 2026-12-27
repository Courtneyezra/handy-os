// @vitest-environment jsdom
// Intent: HAO-1755 desk-operate-screens. Operate lists only obligations a person is accountable for,
// the lead open and the rest one line; the case screen files each message under its subject; Friday
// stays booked until the picker confirms; an urgent report names its backup and deadline.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { moments as caseMoments } from './CaseScreen.preview';
import { CaseScreen } from './CaseScreen';
import { moments as operateMoments } from './OperateScreen.preview';
import { OperateScreen } from './OperateScreen';

afterEach(cleanup);

const operate = (id: string) => operateMoments.find((m) => m.id === id)!.props;
const caseOf = (id: string) => caseMoments.find((m) => m.id === id)!.props;

describe('Desk Operate', () => {
  it('names the backup and acknowledgement deadline of an urgent report nobody holds', () => {
    render(<OperateScreen {...operate('open')} />);
    const card = screen.getByRole('article', { name: 'Water through the kitchen ceiling' });
    expect(within(card).getByText('Nobody yet')).toBeTruthy();
    expect(within(card).getByText(/Acknowledge by 22:31, or Sam is alerted/)).toBeTruthy();
    expect(within(card).getByText(/A visit ending does not close it/)).toBeTruthy();
  });

  it('lists no obligation owned by Handy, and gives the lead the full card and the rest one line', () => {
    const { container } = render(<OperateScreen {...operate('open')} />);
    expect(screen.queryByText('Match the refund to the payment')).toBeNull();
    expect(container.querySelectorAll('.r15d-main .r15d-ob')).toHaveLength(1);
    expect(container.querySelectorAll('.r15d-main .r15d-line')).toHaveLength(1);
  });

  it('keeps the urgent report open after its visit ends', () => {
    render(<OperateScreen {...operate('visit-ended')} />);
    const card = screen.getByRole('article', { name: 'Water through the kitchen ceiling' });
    expect(within(card).getByText('Still open: no outcome recorded')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Record outcome' })).toBeTruthy();
  });

  it('pauses Handy and hides its suggestion while Ben holds a complaint chat', () => {
    render(<OperateScreen {...operate('held')} />);
    expect(screen.getByText(/Handy’s replies in this chat are paused/)).toBeTruthy();
    expect(screen.getByText(/suggestion stays hidden until you record a decision/)).toBeTruthy();
  });
});

describe('Case screen', () => {
  it('files each message under its own subject', () => {
    const { container } = render(<CaseScreen {...caseOf('arrived')} />);
    const rows = [...container.querySelectorAll('.r15d-msg')];
    const tag = (text: string) =>
      rows.find((r) => r.textContent?.includes(text))!.querySelector('.r15d-tag')!.textContent;
    expect(tag('Can you move Friday')).toBe('Sticking back door');
    expect(tag('Here’s the tap')).toBe('Leaking kitchen tap');
  });

  it('shows each subject its own owner, due, next and closing evidence, and keeps Friday booked', () => {
    render(<CaseScreen {...caseOf('waiting')} />);
    const door = screen.getByRole('article', { name: 'Sticking back door' });
    expect(within(door).getByText('Booked Fri 10:00')).toBeTruthy();
    expect(within(door).getByText(/Friday stays booked until the customer confirms/)).toBeTruthy();
    expect(within(door).getByText('The customer confirms a day on the picker')).toBeTruthy();
    const tap = screen.getByRole('article', { name: 'Leaking kitchen tap' });
    expect(within(tap).getByText('Quote delivered to the customer')).toBeTruthy();
  });
});
