/**
 * His week at a glance, at the top of Work: what this week's work is worth to him, and which of its
 * weekdays are booked. Each day is the same card as on his calendar: the morning is the top half, the
 * afternoon the bottom, filled where work is booked. Money is his pay only: what is paid, what is
 * owed, and what booked work will pay. A job counts in the week its first booked day falls in, a
 * home visit in the week of its day. It opens My pay.
 */
import type { AssignedJobCard, HandymanVisitCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Link } from 'wouter';

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F'] as const;
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** Which halves of a day have work booked on them. */
interface Halves {
  am: boolean;
  pm: boolean;
}

/** The seven ISO days, Monday first, of the week this UK day is in. */
export function weekDays(today: string): string[] {
  const noon = new Date(`${today}T12:00:00Z`);
  const fromMonday = (noon.getUTCDay() + 6) % 7;
  return DAY_NAMES.map((_, index) => {
    const day = new Date(noon);
    day.setUTCDate(noon.getUTCDate() - fromMonday + index);
    return day.toISOString().slice(0, 10);
  });
}

export interface Visit {
  days: string[];
  slot?: AssignedJobCard['bookingSlot'];
}

/** The times he is at a job: its booking, then any later visit for extra work. */
export function visitsOf(job: AssignedJobCard): Visit[] {
  const booked = job.bookingDays?.length ? job.bookingDays : job.bookingDay ? [job.bookingDay] : [];
  return [...(booked.length ? [{ days: booked, slot: job.bookingSlot }] : []), ...(job.extraVisits ?? [])];
}

export interface WeekGlance {
  /** Monday to Friday. */
  days: ({ day: string } & Halves)[];
  paidPence: number;
  owedPence: number;
  bookedPence: number;
}

/** What the week holds: each day's fill, and his pay on the jobs that start in it. */
export function weekGlance(
  today: string,
  booked: readonly AssignedJobCard[],
  done: readonly AssignedJobCard[],
  checks: readonly HandymanVisitCard[] = [],
): WeekGlance {
  const week = weekDays(today);
  const days = week.slice(0, DAY_LETTERS.length).map((day) => {
    const here = [
      ...[...booked, ...done].flatMap(visitsOf),
      ...checks.map((check) => ({ days: [check.day], slot: check.slot })),
    ].filter((visit) => visit.days.includes(day));
    // A morning or an afternoon visit takes its half; a full day, or a visit with no slot, takes both.
    // An evening visit takes neither half.
    const takes = (slot: 'am' | 'pm') =>
      here.some(
        (visit) =>
          visit.slot === slot || (visit.slot !== 'am' && visit.slot !== 'pm' && visit.slot !== 'evening'),
      );
    return { day, am: takes('am'), pm: takes('pm') };
  });
  let paidPence = 0;
  let owedPence = 0;
  let bookedPence = 0;
  for (const job of [...booked, ...done]) {
    const first = visitsOf(job)[0]?.days[0];
    if (!first || !week.includes(first) || !job.pay) continue;
    paidPence += job.pay.paidPence;
    owedPence += job.pay.owedPence;
    if (booked.includes(job) && job.pay.paidPence + job.pay.owedPence === 0)
      bookedPence += job.pay.approvedPayPence ?? 0;
  }
  for (const check of checks) {
    if (!week.includes(check.day)) continue;
    paidPence += check.paidPence;
    owedPence += check.owedPence;
    if (!check.finished) bookedPence += check.payPence;
  }
  return { days, paidPence, owedPence, bookedPence };
}

export function WeekStrip({
  today,
  booked,
  done,
  checks = [],
}: {
  today: string;
  booked: readonly AssignedJobCard[];
  done: readonly AssignedJobCard[];
  /** His home visits, which fill their half and pay like any booking. */
  checks?: readonly HandymanVisitCard[];
}) {
  const glance = weekGlance(today, booked, done, checks);
  const total = glance.paidPence + glance.owedPence + glance.bookedPence;
  const parts = [
    glance.paidPence ? `Paid ${formatPence(glance.paidPence)}` : null,
    glance.owedPence ? `Owed ${formatPence(glance.owedPence)}` : null,
    glance.bookedPence ? `Booked ${formatPence(glance.bookedPence)}` : null,
  ].filter(Boolean);
  return (
    <Link href="/statements" className="hs-week" aria-label={`This week ${formatPence(total)}. My pay`}>
      <span className="hs-week-money">
        <small>This week</small>
        <b>{formatPence(total)}</b>
        {parts.length > 0 && <span>{parts.join(' · ')}</span>}
      </span>
      <ol className="hs-week-days" aria-label="Your week">
        {glance.days.map(({ day, am, pm }, index) => (
          <li
            key={day}
            className={`${am ? 't-booked' : ''}${pm ? ' b-booked' : ''}${day === today ? ' today' : ''}`}
            aria-label={`${DAY_NAMES[index]}: ${
              am && pm ? 'booked' : am ? 'morning booked' : pm ? 'afternoon booked' : 'free'
            }`}
          >
            <i />
            <span aria-hidden="true">{DAY_LETTERS[index]}</span>
          </li>
        ))}
      </ol>
    </Link>
  );
}
