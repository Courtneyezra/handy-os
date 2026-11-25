// @vitest-environment jsdom
/**
 * The click-to-play Wistia facade: the frame holds the video's shape from the start, nothing from
 * Wistia but the poster loads until the customer taps play, intent only warms the connection, and
 * the preview clip waits until the frame is near the screen.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import { QuoteVideo } from '@handy-os/contracts';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WISTIA_PLAYER_SCRIPT, WistiaVideo, type PageVideo } from './WistiaVideo';

const TESTIMONIAL: PageVideo = {
  wistiaId: 'tst0video1',
  aspect: 1.3333333333333333,
  posterUrl:
    'https://embed-ssl.wistia.com/deliveries/0000000000000000000000000000poster.jpg?image_crop_resized=1280x720',
  previewUrl: 'https://embed-ssl.wistia.com/deliveries/000000000000000000000000000000000preview.mp4',
  caption: 'A customer on their new kitchen',
};

/** The IntersectionObserver jsdom lacks, driven by hand. */
let near: ((visible: boolean) => void) | null = null;
class FakeObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {
    near = (visible) =>
      this.callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as never);
  }
  observe() {}
  disconnect() {}
}

const wistiaScripts = () => document.querySelectorAll(`script[src="${WISTIA_PLAYER_SCRIPT}"]`);
const wistiaLinks = () => document.querySelectorAll('link[href*="wistia"]');

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  near = null;
  document.head.querySelectorAll('script, link').forEach((node) => node.remove());
  delete window._wq;
});

describe('the Wistia facade', () => {
  it('shows the poster in a frame of the video’s shape and loads no Wistia script until tapped', () => {
    render(<WistiaVideo video={TESTIMONIAL} />);
    const frame = screen.getByTestId('wistia-frame');
    expect(frame.style.aspectRatio).toMatch(/^1\.3333/);
    expect(frame.querySelector('img')).toHaveAttribute('src', TESTIMONIAL.posterUrl);
    expect(wistiaScripts()).toHaveLength(0);
    expect(wistiaLinks()).toHaveLength(0);

    // Pointing at play warms the connection, and still loads no script.
    const play = screen.getByRole('button', { name: 'Play video: A customer on their new kitchen' });
    fireEvent.pointerEnter(play);
    fireEvent.touchStart(play);
    expect(wistiaScripts()).toHaveLength(0);
    expect([...wistiaLinks()].map((link) => link.getAttribute('rel'))).toEqual(['preconnect', 'preconnect']);

    // The tap loads the player, once, and puts it in the same frame.
    fireEvent.click(play);
    expect(wistiaScripts()).toHaveLength(1);
    expect(frame.querySelector('.wistia_embed.wistia_async_tst0video1')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Play video/ })).not.toBeInTheDocument();
    expect(window._wq).toHaveLength(1);
  });

  it('loads the player script once for the page, however many videos are played', () => {
    render(
      <>
        <WistiaVideo video={TESTIMONIAL} />
        <WistiaVideo video={{ ...TESTIMONIAL, wistiaId: 'flr0video2', caption: 'A floor' }} />
      </>,
    );
    for (const button of screen.getAllByRole('button', { name: /Play video/ })) fireEvent.click(button);
    expect(wistiaScripts()).toHaveLength(1);
  });

  it('starts the muted preview only once the frame is near the screen', () => {
    render(<WistiaVideo video={TESTIMONIAL} />);
    const frame = screen.getByTestId('wistia-frame');
    expect(frame.querySelector('video')).toBeNull();
    act(() => near!(true));
    const preview = frame.querySelector('video')!;
    expect(preview).toHaveAttribute('src', TESTIMONIAL.previewUrl);
    expect(preview.muted).toBe(true);
    expect(preview).toHaveAttribute('loop');
    expect(wistiaScripts()).toHaveLength(0);
  });

  it('keeps to the poster for a customer who asked for less motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }) as MediaQueryList);
    render(<WistiaVideo video={TESTIMONIAL} />);
    act(() => near?.(true));
    expect(screen.getByTestId('wistia-frame').querySelector('video')).toBeNull();
  });
});

describe('the video setting', () => {
  const floor = { wistiaId: 'flr0video2', aspect: 1, caption: 'A floor brought back to life' };

  it('takes a Wistia media id, a shape, a caption, and a poster or preview only on Wistia', () => {
    expect(QuoteVideo.safeParse({ ...TESTIMONIAL }).success).toBe(true);
    expect(QuoteVideo.safeParse(floor).success).toBe(true);
    expect(QuoteVideo.safeParse({ ...floor, wistiaId: 'N3DH959ARN!' }).success).toBe(false);
    expect(QuoteVideo.safeParse({ ...floor, aspect: 0 }).success).toBe(false);
    expect(QuoteVideo.safeParse({ ...floor, caption: ' ' }).success).toBe(false);
    expect(QuoteVideo.safeParse({ ...floor, posterUrl: 'http://fast.wistia.com/x.jpg' }).success).toBe(false);
    expect(
      QuoteVideo.safeParse({ ...floor, posterUrl: 'https://wistia.com.example.invalid/x.jpg' }).success,
    ).toBe(false);
    expect(QuoteVideo.safeParse({ ...floor, previewUrl: 'https://cdn.example.invalid/a.mp4' }).success).toBe(
      false,
    );
    expect(QuoteVideo.safeParse({ ...floor, autoplay: true }).success).toBe(false);
  });
});
