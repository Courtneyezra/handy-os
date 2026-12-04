// @vitest-environment jsdom
/**
 * The reels row: which gallery items become reels (and leave the gallery's tiles), no clip fetched
 * until its card is near the screen, playing only once it can play and while mostly on screen, one
 * reel heard at a time, a card moving with its short preview clip until its sound is asked for, and
 * nothing playing on its own when reduced motion is asked for.
 */
import '@testing-library/jest-dom/vitest';
import type { QuotePageView } from '@handy-os/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REEL_LOAD_MARGIN, REEL_PLAY_SHARE, reelItems, Reels } from './Reels';
import { WorkGallery } from './Sections';

type Item = NonNullable<QuotePageView['workGallery']>[number];
const BASE = 'https://api.handy.invalid/api/quotes/tok/view';
const reel = (n: number, poster = true): Item => ({
  url: `${BASE}/work/clip-${n}`,
  media: 'video',
  caption: `Clip ${n}`,
  real: true,
  ...(poster ? { posterUrl: `${BASE}/images/clip-${n}/${String(n).repeat(64)}.webp` } : {}),
});
const GALLERY: Item[] = [
  reel(1),
  { url: `${BASE}/work/photo-real`, media: 'photo', caption: 'A fitted shelf', real: true },
  { url: `${BASE}/work/video-example`, media: 'video', caption: 'An example clip' },
  reel(2, false),
  { url: `${BASE}/work/photo-example`, media: 'photo', caption: 'An example photo' },
  reel(3),
];
const view = (workGallery: Item[] | undefined) =>
  ({ ...(workGallery ? { workGallery } : {}) }) as unknown as QuotePageView;

/** The IntersectionObserver jsdom lacks, driven by hand: one list per kind of observer. */
interface Watch {
  options: IntersectionObserverInit | undefined;
  callback: IntersectionObserverCallback;
  targets: Element[];
  live: boolean;
}
let watches: Watch[] = [];
class FakeObserver {
  private readonly watch: Watch;
  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.watch = { options, callback, targets: [], live: true };
    watches.push(this.watch);
  }
  observe(target: Element) {
    this.watch.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    this.watch.live = false;
  }
  takeRecords() {
    return [];
  }
}
/** Report a card's clip as within the load margin, or as this share of it on screen. */
function report(video: HTMLVideoElement, kind: 'near' | 'seen', share: number) {
  for (const watch of watches) {
    const isNear = watch.options?.rootMargin === REEL_LOAD_MARGIN;
    if (!watch.live || !watch.targets.includes(video) || isNear !== (kind === 'near')) continue;
    act(() =>
      watch.callback(
        [
          {
            target: video,
            isIntersecting: share > 0,
            intersectionRatio: share,
          } as unknown as IntersectionObserverEntry,
        ],
        watch as unknown as IntersectionObserver,
      ),
    );
  }
}

let played: HTMLVideoElement[] = [];
let paused: HTMLVideoElement[] = [];
let loaded: HTMLVideoElement[] = [];
let reducedMotion = false;

beforeEach(() => {
  watches = [];
  played = [];
  paused = [];
  loaded = [];
  reducedMotion = false;
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && reducedMotion,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this as HTMLVideoElement);
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    paused.push(this as HTMLVideoElement);
    this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    loaded.push(this as HTMLVideoElement);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const videos = () => screen.getAllByTestId('reel').map((card) => card.querySelector('video')!);
const canPlay = (video: HTMLVideoElement) => act(() => void video.dispatchEvent(new Event('canplay')));

describe('which items are reels', () => {
  it('takes the videos marked as the business’s own work, in the gallery’s order', () => {
    expect(reelItems(view(GALLERY)).map((item) => item.caption)).toEqual(['Clip 1', 'Clip 2', 'Clip 3']);
    expect(reelItems(view(undefined))).toEqual([]);
  });

  it('shows them as portrait cards with captions, and no longer as gallery tiles', () => {
    render(
      <>
        <Reels view={view(GALLERY)} />
        <WorkGallery view={view(GALLERY)} />
      </>,
    );
    const row = screen.getByRole('list', { name: 'Clips of our work' });
    const cards = within(row).getAllByTestId('reel');
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveClass('aspect-[9/16]');
    expect(within(cards[0]!).getByText('Clip 1')).toBeInTheDocument();
    expect(within(cards[0]!).getByText('Our work')).toBeInTheDocument();
    // A card paints its poster before the clip loads; one with no poster is a dark card.
    expect(videos()[0]).toHaveAttribute('poster', reel(1).posterUrl);
    expect(videos()[1]).not.toHaveAttribute('poster');
    expect(cards[1]).toHaveClass('bg-slate-900');

    // The gallery keeps the photos and the example clip, and none of the reels.
    const gallery = screen.getByRole('heading', { name: 'The kind of work we do' }).parentElement!;
    expect(within(gallery).queryByText('Clip 1')).toBeNull();
    expect(within(gallery).getByText('A fitted shelf')).toBeInTheDocument();
    expect(within(gallery).getByText('An example clip')).toBeInTheDocument();
  });

  it('is hidden while there are none', () => {
    const { container } = render(<Reels view={view(GALLERY.filter((item) => !item.real))} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('loading and playing', () => {
  it('fetches nothing until a card is near the screen, then sets its address and loads it', () => {
    render(<Reels view={view([reel(1), reel(2)])} />);
    const [first, second] = videos();
    for (const video of [first!, second!]) {
      expect(video).not.toHaveAttribute('src');
      expect(video).toHaveAttribute('preload', 'none');
      // Muted on the element itself, as iOS needs before it plays a clip on its own.
      expect(video.muted).toBe(true);
    }
    expect(loaded).toEqual([]);

    report(first!, 'near', 0.01);
    expect(first).toHaveAttribute('src', reel(1).url);
    expect(loaded).toEqual([first]);
    expect(second).not.toHaveAttribute('src');
    // It is not asked to load twice.
    report(first!, 'near', 1);
    expect(loaded).toEqual([first]);
  });

  it('plays once it can play and mostly on screen, and pauses when scrolled away', () => {
    render(<Reels view={view([reel(1)])} />);
    const [video] = videos();
    report(video!, 'near', 0.01);
    // On screen, but the clip cannot play yet: nothing is started straight after loading.
    report(video!, 'seen', 1);
    expect(played).toEqual([]);
    canPlay(video!);
    expect(played).toEqual([video]);

    // Scrolled so that only a little is showing: paused.
    report(video!, 'seen', REEL_PLAY_SHARE / 2);
    expect(paused).toContain(video);
    // Back on screen: playing again.
    report(video!, 'seen', 1);
    expect(played).toEqual([video, video]);
  });

  it('does not play a clip that can play but is off screen', () => {
    render(<Reels view={view([reel(1)])} />);
    const [video] = videos();
    report(video!, 'near', 0.01);
    canPlay(video!);
    expect(played).toEqual([]);
  });
});

describe('sound', () => {
  it('is heard from one reel at a time: unmuting one mutes every other', () => {
    render(<Reels view={view([reel(1), reel(2), reel(3)])} />);
    const [first, second, third] = videos();
    const speaker = (caption: string) => screen.getByRole('button', { name: new RegExp(`${caption}$`) });

    fireEvent.click(speaker('Clip 1'));
    expect([first!.muted, second!.muted, third!.muted]).toEqual([false, true, true]);
    expect(speaker('Clip 1')).toHaveAttribute('aria-pressed', 'true');
    expect(speaker('Clip 1')).toHaveAccessibleName('Mute Clip 1');

    fireEvent.click(speaker('Clip 3'));
    expect([first!.muted, second!.muted, third!.muted]).toEqual([true, true, false]);
    expect(speaker('Clip 1')).toHaveAttribute('aria-pressed', 'false');

    // Muting the one heard leaves them all silent.
    fireEvent.click(speaker('Clip 3'));
    expect([first!.muted, second!.muted, third!.muted]).toEqual([true, true, true]);
  });
});

// The approved preview: every video thumbnail moves from a short silent clip.
describe('the preview clip', () => {
  const previewed: Item = { ...reel(1), previewUrl: `${BASE}/work/clip-1/preview` };

  it('moves the card, and gives way to the whole clip, with sound, when the speaker is tapped', () => {
    render(<Reels view={view([previewed])} />);
    const [video] = videos();
    report(video!, 'near', 0.01);
    expect(video).toHaveAttribute('src', previewed.previewUrl);
    report(video!, 'seen', 1);
    canPlay(video!);
    expect(played).toEqual([video]);

    fireEvent.click(screen.getByRole('button', { name: 'Turn on sound for Clip 1' }));
    expect(video).toHaveAttribute('src', previewed.url);
    expect(video!.muted).toBe(false);
    // Started inside the tap, as iOS needs for sound.
    expect(played).toEqual([video, video]);

    // Muting keeps the whole clip: nothing is fetched again.
    fireEvent.click(screen.getByRole('button', { name: 'Mute Clip 1' }));
    expect(video).toHaveAttribute('src', previewed.url);
    expect(loaded).toEqual([video, video]);
  });

  it('is passed over with reduced motion: the customer’s tap plays the whole clip', () => {
    reducedMotion = true;
    render(<Reels view={view([previewed])} />);
    const [video] = videos();
    fireEvent.click(screen.getByRole('button', { name: 'Play video: Clip 1' }));
    expect(video).toHaveAttribute('src', previewed.url);
  });
});

describe('with reduced motion', () => {
  it('plays nothing on its own: the poster shows with a play button', () => {
    reducedMotion = true;
    render(<Reels view={view([reel(1)])} />);
    const [video] = videos();
    expect(video).toHaveAttribute('poster', reel(1).posterUrl);
    report(video!, 'near', 0.01);
    report(video!, 'seen', 1);
    canPlay(video!);
    expect(played).toEqual([]);

    // The customer's tap plays it.
    fireEvent.click(screen.getByRole('button', { name: 'Play video: Clip 1' }));
    expect(played).toEqual([video]);
    // And a second tap pauses it.
    fireEvent.click(screen.getByRole('button', { name: 'Pause video: Clip 1' }));
    expect(paused).toContain(video);
  });

  it('loads a clip on the tap when it was never near the screen, and plays it once it can', () => {
    reducedMotion = true;
    render(<Reels view={view([reel(1)])} />);
    const [video] = videos();
    fireEvent.click(screen.getByRole('button', { name: 'Play video: Clip 1' }));
    expect(loaded).toEqual([video]);
    expect(played).toEqual([]);
    canPlay(video!);
    expect(played).toEqual([video]);
  });
});
