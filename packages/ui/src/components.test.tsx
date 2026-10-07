// @vitest-environment jsdom
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import {
  Button,
  CheckItem,
  Chip,
  ExceptionCard,
  Meter,
  OfferClock,
  Photos,
  ProgressSteps,
  QuotePrice,
  SlotPicker,
  TabBar,
  TimeStepper,
  Wordmark,
} from './components';

afterEach(() => cleanup());

const root = path.dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.(ts|tsx|css|json)$/.test(name) && !name.endsWith('.test.ts') && !name.endsWith('.test.tsx')
      ? [file]
      : [];
  });
}

describe('accessibility of the components', () => {
  it('gives every control a focus ring and a 44px target, and does not animate the offer clock', () => {
    const css = readFileSync(path.join(root, 'components.css'), 'utf8');
    expect(css).toContain('.hs-btn:focus-visible');
    expect(css).toContain('outline: 3px solid var(--navy)');
    expect(css).toContain('outline-color: var(--amber-400)');
    expect(css).toContain('min-height: var(--touch-target)');
    expect(css).not.toMatch(/animation\s*:/);
    expect(css).not.toContain('@keyframes');
  });

  it('never hard-codes the customer trust line; that line comes from business settings when a screen has them', () => {
    const banned = 'ID checked';
    for (const file of sourceFiles(root)) {
      expect(readFileSync(file, 'utf8'), file).not.toContain(banned);
    }
  });
});

describe('Button', () => {
  it('is a button, fills the row, and goes busy as disabled', async () => {
    const onClick = vi.fn();
    render(
      <Button variant="hy" busy onClick={onClick}>
        Book Thu 8 Oct
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Book Thu 8 Oct' });
    expect(button).toHaveClass('hs-btn-hy', 'hs-grow');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('stays at content width when block is false', () => {
    render(
      <Button block={false} variant="ghost">
        Decline
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Decline' })).not.toHaveClass('hs-grow');
  });
});

describe('words, not colour alone', () => {
  it('names each exception kind in the chip', () => {
    const { rerender } = render(
      <ExceptionCard kind="complaint" rank={1} waited="Waiting 2h" title="A complaint" />,
    );
    expect(screen.getByText('Complaint')).toBeInTheDocument();
    expect(screen.getByLabelText('Rank 1')).toHaveTextContent('1');
    rerender(<ExceptionCard kind="unassigned" rank={2} waited="Waiting 1h" title="No one" />);
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
    rerender(<ExceptionCard kind="range" rank={3} waited="Waiting 20 min" title="Too long" />);
    expect(screen.getByText('Quote out of range')).toBeInTheDocument();
    rerender(<ExceptionCard kind="quality" rank={4} waited="Waiting 5 min" title="Check" />);
    expect(screen.getByText('Quality check')).toBeInTheDocument();
  });

  it('says whether a check is done', () => {
    const { rerender } = render(<CheckItem done title="Insured" />);
    expect(screen.getByRole('img', { name: 'Done' })).toBeInTheDocument();
    rerender(<CheckItem title="Insured" />);
    expect(screen.getByRole('img', { name: 'Not done' })).toBeInTheDocument();
  });

  it('gives a photo its alt text and a placeholder its label', () => {
    render(
      <Photos
        items={[
          { src: 'https://files.example.invalid/tap.jpg', alt: 'The kitchen tap' },
          { label: 'Before' },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'The kitchen tap' })).toHaveAttribute(
      'src',
      'https://files.example.invalid/tap.jpg',
    );
    expect(screen.getByRole('img', { name: 'Before' })).toBeInTheDocument();
  });
});

describe('OfferClock', () => {
  it('reads the time in words and does not animate', () => {
    render(<OfferClock seconds={24 * 60 + 18} />);
    const clock = screen.getByRole('img', { name: '24 minutes 18 seconds left' });
    expect(clock.closest('.hs-clock')).toHaveTextContent('Yours for 24 more minutes');
    expect(clock.closest('.hs-clock')?.querySelector('[style*="animation"]')).toBeNull();
    expect(clock.ownerDocument.getAnimations?.() ?? []).toHaveLength(0);
  });

  it('says the offer is paused, in words', () => {
    render(<OfferClock seconds={600} paused />);
    expect(screen.getByRole('img', { name: 'Paused until 8am' })).toBeInTheDocument();
    expect(screen.getByText('Paused until 8am')).toBeInTheDocument();
  });
});

describe('SlotPicker', () => {
  it('presses the chosen slot and reports the index', async () => {
    const onChange = vi.fn();
    render(
      <SlotPicker
        label="Dates"
        value={0}
        onChange={onChange}
        slots={[
          { day: 'Thu 8 Oct', window: '10:30 to 11:00' },
          { day: 'Fri 9 Oct', window: '14:00 to 15:00' },
        ]}
      />,
    );
    const group = screen.getByRole('group', { name: 'Dates' });
    const [first, second] = screen.getAllByRole('button');
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(second).toHaveAttribute('aria-pressed', 'false');
    expect(group).toHaveTextContent('10:30 to 11:00');
    await userEvent.click(second!);
    expect(onChange).toHaveBeenCalledWith(1);
  });
});

describe('TimeStepper', () => {
  it('moves one step, stops at the ends, and offers Ben at the top step', async () => {
    const onChange = vi.fn();
    const onAskBen = vi.fn();
    const { rerender } = render(
      <TimeStepper
        title="Replace the tap"
        aiMinutes={60}
        minutes={60}
        step={15}
        onChange={onChange}
        onAskBen={onAskBen}
      />,
    );
    expect(screen.getByRole('group', { name: 'Replace the tap: 1h' })).toBeInTheDocument();
    expect(screen.getByText('AI estimate')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Less time' }));
    expect(onChange).toHaveBeenCalledWith(45);

    rerender(
      <TimeStepper
        title="Replace the tap"
        aiMinutes={60}
        minutes={45}
        step={15}
        onChange={onChange}
        onAskBen={onAskBen}
      />,
    );
    expect(screen.getByRole('button', { name: 'Less time' })).toBeDisabled();
    expect(screen.getByText('15m less than the AI')).toBeInTheDocument();

    rerender(
      <TimeStepper
        title="Replace the tap"
        aiMinutes={60}
        minutes={75}
        step={15}
        onChange={onChange}
        onAskBen={onAskBen}
      />,
    );
    expect(screen.getByRole('button', { name: 'More time' })).toBeDisabled();
    expect(screen.getByText('15m more than the AI · the most you can add')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ask Ben for more time' }));
    expect(onAskBen).toHaveBeenCalledOnce();
  });
});

describe('TabBar, meter, price and progress', () => {
  it('marks the current tab', async () => {
    const onChange = vi.fn();
    render(<TabBar label="Day" tabs={['Morning', 'Afternoon']} current={0} onChange={onChange} />);
    expect(screen.getByRole('navigation', { name: 'Day' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Morning' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', { name: 'Afternoon' }));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('exposes the meter as a meter', () => {
    render(<Meter value={40} max={200} label="Pay towards the aim" />);
    const meter = screen.getByRole('meter', { name: 'Pay towards the aim' });
    expect(meter).toHaveAttribute('aria-valuenow', '40');
    expect(meter).toHaveAttribute('aria-valuemax', '200');
  });

  it('writes a numeric price with a pound sign and keeps a string amount as given', () => {
    const { rerender } = render(<QuotePrice amount={244} eyebrow="Your quote" />);
    expect(screen.getByText('£244')).toBeInTheDocument();
    expect(screen.getByText('Fixed price. Labour and materials included.')).toBeInTheDocument();
    rerender(<QuotePrice amount="£197.88" note="Includes £32.98 VAT" />);
    expect(screen.getByText('£197.88')).toBeInTheDocument();
    expect(screen.getByText('Includes £32.98 VAT')).toBeInTheDocument();
  });

  it('marks the current progress step in words', () => {
    render(<ProgressSteps current={1} />);
    expect(screen.getByText('Arrived')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('On my way')).toHaveClass('done');
  });

  it('names the wordmark for assistive tech', () => {
    render(<Wordmark />);
    expect(screen.getByRole('img', { name: 'Handy Services' })).toBeInTheDocument();
  });

  it('renders a chip as its words', () => {
    render(<Chip tone="g">Accepted</Chip>);
    expect(screen.getByText('Accepted')).toHaveClass('hs-chip-g');
  });
});
