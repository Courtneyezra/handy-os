// @vitest-environment jsdom
/** A video starts fast: its still at once, nothing fetched far down a list, the next one warmed. */
import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaStrip, type MediaItem } from './MediaStrip';

const video = (n: number): MediaItem => ({
  url: `https://example.invalid/v${n}.mp4`,
  kind: 'video',
  label: `Video ${n} of 2`,
  poster: `https://example.invalid/v${n}.jpg`,
});

/** Where the page says each video is: jsdom lays nothing out. */
function place(top: (node: Element) => number) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const y = top(this);
    return { top: y, bottom: y + 400, left: 0, right: 390, width: 390, height: 400, x: 0, y } as DOMRect;
  });
}
const frame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'connection');
});

describe('a video that starts fast', () => {
  it('shows its still at once and buffers the one on screen', () => {
    place(() => 0);
    render(<MediaStrip items={[video(1)]} hero />);
    const node = screen.getByLabelText('Video 1 of 2');
    expect(node).toHaveAttribute('poster', 'https://example.invalid/v1.jpg');
    expect(node).toHaveAttribute('src', 'https://example.invalid/v1.mp4');
    expect(node).toHaveAttribute('preload', 'auto');
  });

  it('fetches nothing for a video far down the list until it is within a screen', async () => {
    let scrolled = 0;
    place((node) => (node.getAttribute('aria-label') === 'Video 2 of 2' ? 4000 - scrolled : -scrolled));
    render(
      <>
        <MediaStrip items={[video(1)]} hero />
        <MediaStrip items={[video(2)]} hero />
      </>,
    );
    const far = screen.getByLabelText('Video 2 of 2');
    expect(far).not.toHaveAttribute('src');
    expect(far).not.toHaveAttribute('poster');

    // He scrolls: it is now the next one down, so it is made ready and buffered.
    scrolled = 3300;
    document.dispatchEvent(new Event('scroll'));
    await frame();
    expect(far).toHaveAttribute('src', 'https://example.invalid/v2.mp4');
    expect(far).toHaveAttribute('poster', 'https://example.invalid/v2.jpg');
    expect(far).toHaveAttribute('preload', 'auto');
    // The one he has passed keeps its source: scrolling back fetches nothing again.
    expect(screen.getByLabelText('Video 1 of 2')).toHaveAttribute('src');
  });

  it('keeps a video behind him ready without buffering it', () => {
    place(() => -500);
    render(<MediaStrip items={[video(1)]} hero />);
    expect(screen.getByLabelText('Video 1 of 2')).toHaveAttribute('preload', 'metadata');
  });

  it('buffers nothing ahead when he is saving data or the connection is slow', () => {
    place(() => 0);
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    const saving = render(<MediaStrip items={[video(1)]} hero />);
    expect(screen.getByLabelText('Video 1 of 2')).toHaveAttribute('preload', 'none');
    expect(screen.getByLabelText('Video 1 of 2')).toHaveAttribute('poster');
    saving.unmount();
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '3g' } });
    render(<MediaStrip items={[video(1)]} hero />);
    expect(screen.getByLabelText('Video 1 of 2')).toHaveAttribute('preload', 'none');
  });

  it('uses the still as a thumbnail, so a list of videos fetches no video', () => {
    const { container } = render(<MediaStrip items={[video(1)]} />);
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.invalid/v1.jpg');
  });
});
