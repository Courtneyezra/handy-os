/**
 * How full each date is, for the price card (HAO-1822 part 7). The booking engine reads it once,
 * from the resolver: for each date of a quote's window, the confirmed booked minutes over the open
 * minutes of the handymen who could take this job (`eligibleHandymen`). Holds are left out, as the
 * commercial demand reading leaves them, so a lapsing hold never moves a price. It writes nothing,
 * and prices nothing: the price card turns the figure into a movement through the price writer.
 */
import { type BusinessScope } from '@handy-os/db';
import { dayFullnessBps } from '@handy-os/domain';
import { capacityOverDays, MAX_CAPACITY_DAYS } from '@handy-os/scheduling';
import { eligibleHandymen, type PicksHandyman } from './places';

export interface DateFullness {
  day: string;
  /** Booked over open minutes of the eligible handymen that day, in basis points; null where none has open time. */
  fullnessBps: number | null;
  /** How many eligible handymen had open time that day. */
  handymen: number;
}

const dayOf = (iso: string): number => Date.parse(`${iso}T12:00:00Z`);

/**
 * The fullness of each of `days` ('YYYY-MM-DD', UK dates). A run wider than the resolver reads at
 * once is answered in pieces; a day nobody could take has no figure.
 */
export async function dateFullness(
  scope: BusinessScope,
  jobId: string,
  days: readonly string[],
  now: Date,
  handymen?: readonly PicksHandyman[],
): Promise<Map<string, DateFullness>> {
  const wanted = [...new Set(days)].sort();
  const answers = new Map<string, DateFullness>();
  if (!wanted.length) return answers;
  const who = handymen ?? (await eligibleHandymen(scope, jobId, now));
  const perDay = new Map<string, Array<{ availableMinutes: number; bookedMinutes: number }>>();
  for (const handyman of who) {
    let from = wanted[0]!;
    while (from <= wanted[wanted.length - 1]!) {
      const last = wanted[wanted.length - 1]!;
      const span = Math.min(MAX_CAPACITY_DAYS, Math.round((dayOf(last) - dayOf(from)) / 86_400_000) + 1);
      for (const capacity of await capacityOverDays(
        scope,
        { contractorPartyId: handyman.partyId, from, days: span, bookedOnly: true },
        now,
      )) {
        if (!wanted.includes(capacity.day) || !capacity.availableMinutes) continue;
        const list = perDay.get(capacity.day) ?? [];
        list.push({
          availableMinutes: capacity.availableMinutes,
          bookedMinutes: capacity.bookedMinutes ?? 0,
        });
        perDay.set(capacity.day, list);
      }
      from = new Date(dayOf(from) + span * 86_400_000).toISOString().slice(0, 10);
    }
  }
  for (const day of wanted) {
    const list = perDay.get(day) ?? [];
    answers.set(day, { day, fullnessBps: dayFullnessBps(list), handymen: list.length });
  }
  return answers;
}
