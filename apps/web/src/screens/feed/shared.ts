/** What the Feed and the job card both stand on: the two kinds of card, the buzz, the post put back. */
import type { FeedPostView, FeedView } from '@handy-os/contracts';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';

type FeedPages = InfiniteData<FeedView, string | null>;

/**
 * Why a job is on his Feed: a payment has just booked it to him, it is paid for and his to claim, or it
 * is paid for with no day yet and his to take by picking one.
 */
export type FeedCardKind = 'hand_back' | 'claim' | 'pick';

export const CARD_LABELS: Record<FeedCardKind, string> = {
  hand_back: 'Booked for you',
  claim: 'Up for grabs',
  pick: 'Pick your day',
};

export type FlexibleDay = NonNullable<NonNullable<FeedPostView['picks']>['flexible']>['days'][number];

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const LONG = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long' });
const SHORT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
/** "Tuesday". */
export const weekdayName = (day: string) => LONG.format(at(day));
/** "Tue 8". */
export const chipDay = (day: string) => `${SHORT.format(at(day))} ${at(day).getUTCDate()}`;
/** The line a day near his other work carries: "Close to your Tuesday job". */
export const nearWords = (day: FlexibleDay): string | null =>
  day.jobsThatDay > 0 ? `Close to your ${weekdayName(day.day)} job` : null;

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
