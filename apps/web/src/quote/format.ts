import type { DiarySlot, QuotePageView } from '@handy-os/contracts';

/** An amount as a customer reads it: £204, or £197.88 when it is not a whole pound. */
export function pounds(amountPence: number): string {
  const whole = Math.floor(amountPence / 100).toLocaleString('en-GB');
  const rest = amountPence % 100;
  return rest ? `£${whole}.${String(rest).padStart(2, '0')}` : `£${whole}`;
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

/** A calendar day as a customer reads it: "Wed 7 Oct". The day is a date, not a moment, so no zone moves it. */
export const dayLabel = (day: string): string => DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');

/**
 * The part of a day a tap books: a daytime one where the day has it, since the evening costs extra and
 * is chosen on purpose.
 */
export const firstSlot = (slots: readonly DiarySlot[]): DiarySlot =>
  slots.find((slot) => slot !== 'evening') ?? slots[0]!;

export const SLOT_LABELS: Record<DiarySlot, { name: string; hours: string }> = {
  am: { name: 'Morning', hours: '9am to 1pm' },
  pm: { name: 'Afternoon', hours: '2pm to 6pm' },
  full_day: { name: 'All day', hours: 'from 9am' },
  evening: { name: 'Evening', hours: '6pm to 9pm' },
};

/** A booking as words: "Wed 7 Oct, morning", or its first and last day when it takes several. */
export function bookingLabel(days: readonly string[], slot: DiarySlot): string {
  const [first, last] = [days[0], days.at(-1)];
  if (!first || !last) return '';
  if (days.length > 1) return `${dayLabel(first)} to ${dayLabel(last)} (${days.length} days)`;
  return `${dayLabel(first)}, ${SLOT_LABELS[slot].name.toLowerCase()}`;
}

/** How long is left until a moment: "47h 59m", then "12:05" inside the last hour. Never negative. */
export function countdownLabel(until: string, now: Date): string {
  const seconds = Math.max(0, Math.floor((new Date(until).getTime() - now.getTime()) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours >= 1) return `${hours}h ${minutes}m`;
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

const CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: '2-digit',
  minute: '2-digit',
});
/** The time of day in the UK: "11:20". */
export const clockLabel = (iso: string): string => CLOCK.format(new Date(iso));

/** A working time as a customer reads it: "about 3 hours", "about 45 minutes". */
export function durationLabel(minutes: number): string {
  if (minutes < 60) return `about ${minutes} minutes`;
  const hours = Math.round((minutes / 60) * 2) / 2;
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** A WhatsApp link to a number in E.164, with the customer's words filled in when she is asking something. */
export function whatsappLink(e164: string, text?: string): string {
  const base = `https://wa.me/${e164.replace(/\D/g, '')}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

/** Today's calendar day in the UK, as `YYYY-MM-DD`. A date the tracker compares with the booking. */
export function ukDayOf(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * What the business's cover is: its insured line as it set it, else the first limit of its current
 * policy as it wrote it ("£2M public liability"). Null when the business has set neither. The
 * insured line is also printed on invoices, so the page cannot count on it being set.
 */
export function coverLabel(trust: QuotePageView['trust']): string | null {
  return trust?.insured ?? trust?.insurance?.limits[0] ?? null;
}
