import { daytimeHours, EVENING_HOURS } from './evening';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Monday first, as a working week is said. */
const fromMonday = (dayOfWeek: number) => (dayOfWeek + 6) % 7;

export interface UsualDay {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /** False on a weekday that works its evening alone. */
  isActive?: boolean;
  evening?: boolean;
}

/** Runs of consecutive days with the same hours, said together: "Mon to Fri 08:00 to 17:00". */
function runsOf(days: readonly Pick<UsualDay, 'dayOfWeek' | 'startTime' | 'endTime'>[]): string[] {
  const runs: { first: number; last: number; hours: string }[] = [];
  for (const day of [...days].sort((a, b) => fromMonday(a.dayOfWeek) - fromMonday(b.dayOfWeek))) {
    const hours = `${day.startTime} to ${day.endTime}`;
    const run = runs.at(-1);
    if (run && run.hours === hours && fromMonday(run.last) + 1 === fromMonday(day.dayOfWeek))
      run.last = day.dayOfWeek;
    else runs.push({ first: day.dayOfWeek, last: day.dayOfWeek, hours });
  }
  return runs.map(({ first, last, hours }) => {
    const length = fromMonday(last) - fromMonday(first);
    const names =
      length === 0
        ? WEEKDAY_NAMES[first]
        : `${WEEKDAY_NAMES[first]}${length === 1 ? ' and ' : ' to '}${WEEKDAY_NAMES[last]}`;
    return `${names} ${hours}`;
  });
}

/** A standing week on one line: its daytime runs, then its evenings. */
export function usualDaysWords(days: readonly UsualDay[]): string {
  const daytime = days.flatMap((day) => {
    const hours = day.isActive === false ? null : daytimeHours(day, Boolean(day.evening));
    return hours ? [hours] : [];
  });
  const evenings = runsOf(days.filter((day) => day.evening).map((day) => ({ ...day, ...EVENING_HOURS })));
  return [...runsOf(daytime), ...(evenings.length ? [`evenings ${evenings.join('; ')}`] : [])].join('; ');
}
