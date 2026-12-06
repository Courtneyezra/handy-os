/**
 * The days a tenant said they are in. A repair at a rented home is booked on one of them or not at
 * all, so a day or a part of a day they did not give is never offered. The one exception is an
 * emergency within a landlord plan's emergency limit, booked with the first handyman free.
 */
export interface GivenDay {
  day: string;
  /** Null: any part of that day. */
  slot: 'am' | 'pm' | null;
}

export function keptToGivenDays<Slot extends string>(
  dates: ReadonlyArray<{ day: string; slots: readonly Slot[] }>,
  given: readonly GivenDay[],
): Array<{ day: string; slots: Slot[] }> {
  return dates.flatMap(({ day, slots }) => {
    const parts = given.filter((entry) => entry.day === day).map((entry) => entry.slot);
    // A whole-day visit needs both halves, so half a day never offers it.
    const whole = parts.includes(null) || (parts.includes('am') && parts.includes('pm'));
    const kept = slots.filter((slot) => whole || (parts as Array<string | null>).includes(slot));
    return kept.length ? [{ day, slots: kept }] : [];
  });
}
