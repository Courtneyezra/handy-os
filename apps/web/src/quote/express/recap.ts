import type { QuotePageView } from '@handy-os/contracts';
import { CUE_LINES, cuesOf } from '@handy-os/domain';
import { dayLabel } from '../format';

/** What the screen before a first-opened quote says, each part read from the quote's own record. */
export interface Recap {
  title: string;
  /** Where the customer's time frame stood, when the record holds one. */
  line: string | null;
  steps: string[];
}

const FRAME_LINE: Record<string, string> = {
  urgent: 'We looked for the soonest days for you.',
  this_week: 'We looked for days this week.',
  next_two_weeks: 'We looked for days in the next two weeks.',
  flexible: 'We looked at days across the diary, whenever suits you.',
};

const PAYER_STEP = {
  confirm_approval: 'Ready to send to whoever approves it',
  confirm_payer: 'Ready to send to whoever pays',
  confirm_both: 'Ready to send to whoever approves and pays',
} as const;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * `dates` are the days the page itself offers (Handy's price brings its own list), so the count
 * agrees with the page that follows. Only things the record shows are said, so a quote with no photos or no payer note simply has fewer
 * steps, and one more for a cue the customer stated. It never says who or what priced the quote, nor that anyone is still looking.
 */
export function recapOf(view: QuotePageView, dates: QuotePageView['dates'] = view.dates): Recap {
  const window = view.window;
  const line = !window
    ? null
    : window.urgency === 'by_date'
      ? window.byDate
        ? `We looked for days by ${dayLabel(window.byDate)}.`
        : 'We looked for days in your time frame.'
      : (FRAME_LINE[window.urgency] ?? null);
  const steps: string[] = [];
  const media = view.customerMedia ?? [];
  if (media.length) {
    const photos = media.filter((item) => item.media === 'photo').length;
    const videos = media.length - photos;
    const what = [
      photos ? count(photos, 'photo', 'photos') : null,
      videos ? count(videos, 'video', 'videos') : null,
    ]
      .filter(Boolean)
      .join(' and ');
    steps.push(`Priced from your ${what}`);
  } else {
    steps.push('Priced from what you told us');
  }
  if (dates.length) steps.push(`Checked ${count(dates.length, 'open day', 'open days')}`);
  const payer = view.quote?.presentation.payerNote ?? 'none';
  if (payer !== 'none') steps.push(PAYER_STEP[payer]);
  // One step for the cue the page leads with, only where the page shows the same fact; none for a
  // customer in the standard version, whose directives carry no cue.
  const lines = view.quote?.lines ?? [];
  const jobs = lines.filter((line) => !line.serviceOption && line.giftListPricePence === undefined).length;
  const relax = view.quote?.dateTiers.find((tier) => tier.tier === 'relax');
  const cue = view.quote
    ? cuesOf(view.quote.presentation, {
        vetting: Boolean(view.proof?.vetting ?? view.trust?.identity),
        invoiceRecords: Boolean(view.proof?.invoice_records),
        proofOfWork: Boolean(view.proof?.proof_of_work),
        oneVisit: jobs >= 2 && dates.length > 0 && dates.every((day) => !day.slots.includes('full_day')),
        materialsListed: lines.some((line) => line.materials?.length),
        lowerPrice: Boolean(relax && relax.discountBps > 0),
      })[0]
    : undefined;
  if (cue) steps.push(CUE_LINES[cue].recap);
  return {
    title: view.customerFirstName ? `${view.customerFirstName}, your quote is ready` : 'Your quote is ready',
    line,
    steps,
  };
}
