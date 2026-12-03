const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Monday first, as a working week is said. */
const fromMonday = (dayOfWeek: number) => (dayOfWeek + 6) % 7;

export interface UsualDay {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

/** A standing week on one line, runs of days with the same hours said together. */
export function usualDaysWords(days: readonly UsualDay[]): string {
  const runs: { first: number; last: number; hours: string }[] = [];
  for (const day of [...days].sort((a, b) => fromMonday(a.dayOfWeek) - fromMonday(b.dayOfWeek))) {
    const hours = `${day.startTime} to ${day.endTime}`;
    const run = runs.at(-1);
    if (run && run.hours === hours && fromMonday(run.last) + 1 === fromMonday(day.dayOfWeek))
      run.last = day.dayOfWeek;
    else runs.push({ first: day.dayOfWeek, last: day.dayOfWeek, hours });
  }
  return runs
    .map(({ first, last, hours }) => {
      const length = fromMonday(last) - fromMonday(first);
      const names =
        length === 0
          ? WEEKDAY_NAMES[first]
          : `${WEEKDAY_NAMES[first]}${length === 1 ? ' and ' : ' to '}${WEEKDAY_NAMES[last]}`;
      return `${names} ${hours}`;
    })
    .join('; ');
}
