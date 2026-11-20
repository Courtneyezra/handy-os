// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SKELETON_AFTER_MS, WorkSkeleton } from './skeleton';
import { Splash } from './states';

describe('the handyman app’s loading state', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.documentElement.classList.remove('hs-boot');
  });

  it('names the load for screen readers at once and draws nothing for a quick one', () => {
    const { container } = render(<WorkSkeleton />);
    const status = screen.getByRole('status', { name: 'Loading your work' });
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelector('.hs-skel')).toBeNull();
    act(() => void vi.advanceTimersByTime(SKELETON_AFTER_MS - 1));
    expect(container.querySelector('.hs-skel')).toBeNull();
  });

  it('draws the screen’s blocks once the load has gone on, and they say nothing', () => {
    const { container } = render(<WorkSkeleton />);
    act(() => void vi.advanceTimersByTime(SKELETON_AFTER_MS));
    const blocks = container.querySelectorAll('.hs-skel');
    expect(blocks.length).toBeGreaterThan(3);
    for (const block of blocks) expect(block.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('holds the splash on his addresses and the plain line everywhere else', () => {
    const plain = render(<Splash />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(plain.container.querySelector('.hs-splash')).toBeNull();
    plain.unmount();
    document.documentElement.classList.add('hs-boot');
    const { container } = render(<Splash />);
    expect(container.querySelector('.hs-splash img')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
  });
});
