/** What the Feed and the job card both stand on: the two kinds of card, the buzz, the post put back. */
import type { FeedPostView, FeedView } from '@handy-os/contracts';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';

type FeedPages = InfiniteData<FeedView, string | null>;

/**
 * Why a job is on his Feed: a payment has just booked it to him, it is paid for and his to claim, it
 * is paid for with no day yet and his to take by picking one, or it is a flexible job whose customer he
 * can ask about an earlier time.
 */
export type FeedCardKind = 'hand_back' | 'claim' | 'pick' | 'gap';

export const CARD_LABELS: Record<FeedCardKind, string> = {
  hand_back: 'Booked for you',
  claim: 'Up for grabs',
  pick: 'Pick your day',
  gap: 'Earlier time free',
};

export type FlexibleDay = NonNullable<NonNullable<FeedPostView['picks']>['flexible']>['days'][number];

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const LONG = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long' });
const SHORT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
const UK_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: 'numeric',
  minute: '2-digit',
  hourCycle: 'h12',
});
/** "1pm" or "1:30pm", by the UK clock. */
export const ukClock = (instant: string) =>
  UK_CLOCK.format(new Date(instant)).replace(/\s/g, '').replace(':00', '');
/** "Tuesday". */
export const weekdayName = (day: string) => LONG.format(at(day));
/** "Tue 8". */
export const chipDay = (day: string) => `${SHORT.format(at(day))} ${at(day).getUTCDate()}`;
/** The line a day near his other work carries: "Close to your Tuesday job". */
export const nearWords = (day: FlexibleDay): string | null =>
  day.near ? `Close to your ${weekdayName(day.day)} job` : null;

type Part = FeedPostView['parts'][number];

/** A part's name, saying so when it is the either-or option for the part before it. */
export const partName = (part: Part): string =>
  part.insteadOf === undefined ? part.title : `Or: ${part.title}`;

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
