/**
 * What the customer's own quote page shows, as the sentences `read_quote` hands the lead (the founder,
 * 26 Nov 2026). The desk had said things the page does not show (Flex and Relax dates on an instant
 * page, "pick any free day"), and could not say what the page does show (its 12-month guarantee, the
 * pay-in-full saving). Each sentence here is written in
 * code from the page's own facts and, where the page has words, in the page's words
 * (apps/web/src/quote/Protection.tsx, express/ExpressPage.tsx, express/Choosing.tsx), so page and desk say the same thing. The reply guard lets each through
 * verbatim, figures and all, as it does the payment sentence; the model never words them itself.
 *
 * Pure: the page's facts in, the sentences out.
 */
import { FLEXIBLE_DAY_NOTICE_HOURS } from '@handy-os/contracts';
import type { QuotePageFacts } from './types';

/** The sentences a reply may say of the page, by what each is about. */
export interface QuotePageSentences {
  /** How the day is settled on this page: the instant price's first day, the page's own dates and options, or the guide. */
  dates: string;
  /** The page's guarantee, in its own words. */
  guarantee: string;
  /** What the page's guarantee says if we ever have to cancel, in its own words. */
  refundIfWeCancel: string;
  /** What the page says of the price being fixed. */
  fixedPrice: string;
  /** What paying in full takes off, where the page offers it. */
  payInFull?: string;
  /** Priority on Handy's price, only while the page offers it: the room ruling 284 asks for. */
  priority?: string;
  /** Today on Handy's price, at Priority's price, only while the page offers a part of it. */
  today?: string;
  /** Let us pick on Handy's price, only while the page offers it. */
  flexible?: string;
}

/** A day as the page writes it: "Wed 14 Oct" (apps/web's express/choice.ts). */
const DAY_WORDS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

/** The earliest start an instant page names ("Tue 27 Oct"), or null where it names none. */
export const pageStartDay = (page: QuotePageFacts): string | null =>
  page.kind === 'instant' && page.firstDay ? DAY_WORDS.format(new Date(`${page.firstDay}T12:00:00Z`)) : null;

/** The parts of today as the page names them (apps/web's format.ts `SLOT_LABELS`). */
const todayParts = (slots: readonly ('am' | 'pm' | 'full_day')[]): string =>
  slots.includes('am') && slots.includes('pm')
    ? 'morning or afternoon'
    : slots.includes('pm')
      ? 'afternoon'
      : 'morning';

const datesOf = (page: QuotePageFacts): string => {
  // The instant page offers its days to pick, so it is the first of them that is named.
  if (page.kind === 'instant') {
    const start = pageStartDay(page);
    if (start) return `Book it on your link and pick your day there: the earliest start is ${start}.`;
    // A page whose only days are Priority's, or today's at its price, books them and says nothing of
    // having no dates (express/choice.ts `noDayOnOffer`, ExpressPage.tsx `noDays`). Exception 12e9e3d0,
    // 9 Dec 2026: the desk said there were none while the page sold Priority on two days.
    if (page.dateOptions.includes('priority'))
      return 'Your link has no day to pick just now, but it has Priority: done within 48 hours, at the higher price shown there.';
    if (page.today?.length)
      return `Your link has no day to pick just now, but it can book today, in the ${todayParts(page.today)}, at the Priority price shown there, while that time is free.`;
    // express/choice.ts words a page with no day: "We have no dates to show online just
    // now. Message us and we will find you one."
    return 'Your link has no dates to show online just now, so we will find you one here.';
  }
  if (page.kind === 'guide')
    return "Your link shows Handy's guide for this job. It is a guide, not a price to book online.";
  const cheaper = [
    ...(page.dateOptions.includes('flex') ? ["Flex (a few days when we're nearby)"] : []),
    ...(page.dateOptions.includes('relax') ? ['Relax (we pick the day and tell you ahead)'] : []),
  ];
  if (!cheaper.length) return 'On your link you pick your day from the dates showing.';
  return `On your link you pick your day, and ${cheaper.join(' and ')} ${cheaper.length > 1 ? 'come' : 'comes'} in cheaper.`;
};

/** The page's sentences. */
export function quotePageSentences(page: QuotePageFacts): QuotePageSentences {
  const months = page.guaranteeMonths;
  const instant = page.kind === 'instant';
  const dates = datesOf(page);
  const priority = instant && page.dateOptions.includes('priority');
  const today = instant && page.today?.length ? page.today : null;
  // Whether the page books at all: a day to pick, Priority or today. Without one it says it has no
  // dates, and nothing else it might sell is named beside that.
  const books = instant && (page.firstDay !== null || priority || today !== null);
  return {
    dates,
    // Protection.tsx: "If the work is not right, tell us and we will review it and put it right at no
    // charge within 12 months of the job."
    guarantee: `Your quote comes with our ${months}-month guarantee: if the work is not right, tell us and we will put it right at no charge within ${months} months of the job.`,
    // Sections.tsx PROMISES.refund_if_we_cancel: "If we ever have to cancel, you get a full refund of your deposit."
    refundIfWeCancel: 'If we ever have to cancel, you get a full refund of your deposit.',
    // ExpressPage.tsx and Protection.tsx: "All-in fixed price", "Fixed price, agreed before we start",
    // "If extra work is needed, you accept a revised quote before it starts".
    fixedPrice:
      "It's a fixed price, agreed before we start. If extra work is needed, you accept a revised quote before it starts.",
    ...(page.payInFullPercent && page.kind !== 'guide'
      ? { payInFull: `Paying in full on your link takes ${page.payInFullPercent}% off.` }
      : {}),
    // Choosing.tsx: "Priority · within 48 hours". With no day to pick, the dates sentence is Priority's
    // own, so an urgent customer is sent the same words.
    ...(priority
      ? {
          priority: page.firstDay
            ? 'Your link also has Priority: done within 48 hours with no day to pick, at the higher price shown there.'
            : dates,
        }
      : {}),
    // ExpressBar.tsx: "Today · afternoon", at Priority's price. Where today is all the page books, the
    // dates sentence is today's own.
    ...(today
      ? {
          today:
            page.firstDay || priority
              ? `Your link can also book today, in the ${todayParts(today)}, at the Priority price shown there, while that time is free.`
              : dates,
        }
      : {}),
    // ExpressBar.tsx: "Let us pick", "We tell you the day at least 48 hours before."
    ...(books && page.dateOptions.includes('relax')
      ? {
          flexible: `Your link also has Let us pick, at the lower price shown there: you cross out any days that do not suit, we tell you the last day it will be done by, and the day itself at least ${FLEXIBLE_DAY_NOTICE_HOURS} hours before.`,
        }
      : {}),
  };
}

/** Every sentence of them, as the reply guard lets them through. */
export const pageSentenceList = (sentences: QuotePageSentences): string[] =>
  Object.values(sentences).filter((s): s is string => typeof s === 'string');
