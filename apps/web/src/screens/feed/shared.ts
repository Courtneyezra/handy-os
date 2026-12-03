/** What the Feed's posts and the job card both stand on: a time in his words, the buzz, the post put back. */
import type { FeedPostView, FeedView } from '@handy-os/contracts';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';

type FeedPages = InfiniteData<FeedView, string | null>;

/** A time in hours and minutes, never in days: the real time and his total sit side by side. */
export const hoursWords = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest} min` : rest ? `${hours}h ${rest}m` : `${hours}h`;
};

type Part = FeedPostView['parts'][number];

/** A part's name, saying so when it is the either-or option for the part before it. */
export const partName = (part: Part): string =>
  part.insteadOf === undefined ? part.title : `Or: ${part.title}`;

/** The minutes over a post's parts, an either-or option left out: one of the pair is done. */
export const soldMinutes = (parts: readonly Part[], times: readonly (number | null | undefined)[]): number =>
  parts.reduce((sum, part, at) => (part.insteadOf === undefined ? sum + (times[at] ?? 0) : sum), 0);

/** A short buzz where the phone can give one (Android; iOS gives a web page none). */
export const buzz = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // Not allowed here: silence is fine.
  }
};

/** He has asked his phone for less movement. */
export const reducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A gesture the card hints at (a swipe to the next slide, a pull up on the sheet) until he has done it
 * once on this phone; after that the hint never plays again.
 */
export type Gesture = 'swipe' | 'raise';
const LEARNED = (gesture: Gesture) => `handy.feed.learned.${gesture}`;
export const hasLearned = (gesture: Gesture): boolean => {
  try {
    return localStorage.getItem(LEARNED(gesture)) === '1';
  } catch {
    return false;
  }
};
export const markLearned = (gesture: Gesture): void => {
  try {
    localStorage.setItem(LEARNED(gesture), '1');
  } catch {
    // Not allowed here: the hint simply plays again next time.
  }
};

/** Put a post the API just answered with into the Feed already on screen. */
export function usePostUpdate() {
  const queries = useQueryClient();
  return (post: FeedPostView) =>
    queries.setQueryData<FeedPages>(['feed'], (held) =>
      held
        ? {
            ...held,
            pages: held.pages.map((page) => ({
              ...page,
              posts: page.posts.map((old) => (old.id === post.id ? post : old)),
            })),
          }
        : held,
    );
}
