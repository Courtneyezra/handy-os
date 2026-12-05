/** How a home visit's days and halves read, on every surface that shows one. */
import type { HandymanVisitView, VisitCheck, VisitDay } from '@handy-os/contracts';

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });

export const visitDayWords = (day: string): string => DAY.format(noon(day)).replace(',', '');
export const dateWords = (day: string): string => DATE.format(noon(day));
export const monthWords = (day: string): string => MONTH.format(noon(day));

export const HOME_VISIT_ON_DAY =
  'A home visit is booked on that day. Move the visit, or hand it back, before you shut the day.';

/** One colour for each answer, so the checklist and the landlord's report never disagree. */
export const STATE_TONE: Readonly<Record<NonNullable<VisitCheck['state']>, 'g' | 'a' | 's'>> = {
  good: 'g',
  fixed: 'g',
  needs_work: 'a',
  not_here: 's',
};

export const SLOT_WORDS: Readonly<Record<HandymanVisitView['slot'], string>> = {
  am: 'morning',
  pm: 'afternoon',
};

export const whenWords = ({ day, slot }: VisitDay): string => `${visitDayWords(day)}, ${SLOT_WORDS[slot]}`;

/** One check's answer, as the people who did not do the visit read it. */
export function reportStateWords({
  kind,
  state,
}: Pick<VisitCheck, 'kind'> & { state: NonNullable<VisitCheck['state']> }): string {
  if (state === 'fixed') return 'Fixed on the visit';
  if (state === 'needs_work') return 'Needs work';
  if (state === 'not_here') return 'None here';
  if (kind === 'smoke_alarm' || kind === 'co_alarm') return 'Working';
  return kind === 'damp' ? 'No signs' : 'Good';
}
