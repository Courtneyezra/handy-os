/**
 * The days a job nobody holds yet can be booked on by one handyman, and when a handyman is barred from
 * claiming. Customer picks (./picks) offers and holds by these, and a team day (./team-days) is weighed
 * against them: two handymen share a day only where these offer none in the customer's time frame.
 */
import { type DiarySlot } from '@handy-os/contracts';
import { type BusinessScope } from '@handy-os/db';
import { bookedStart, keptToTenantDays, loadJobBooking, quoteDiary } from '@handy-os/scheduling';
import { handBackBarEnds, packerSettings } from './allocation';
import { eligibleHandymen } from './places';

/** The order a day's parts are listed in: the morning (or the whole day), the afternoon, the evening. */
export const SLOT_ORDER: Record<DiarySlot, number> = { am: 0, full_day: 0, pm: 1, evening: 2 };

/**
 * When his claiming bar ends, or null when he is free to claim. While the packer is on and a late
 * hand-back puts him last in line instead (`allocation.late_handback`), he is not barred: he is
 * bookable, and `packedOrder` puts him last.
 */
export async function barredUntil(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  /** The caller's own read of the packer's settings (null while it is off), so one decision reads them once. */
  known?: Awaited<ReturnType<typeof packerSettings>>,
): Promise<Date | null> {
  const packer = known === undefined ? await packerSettings(scope) : known;
  if (packer?.lateHandback === 'last_in_line') return null;
  return handBackBarEnds(scope, partyId, now);
}

/**
 * The diary of a job nobody holds yet: every eligible handyman's open days for work of these minutes,
 * merged, soonest first, in the shape one handyman's diary has (`quoteDiary`, through the one
 * resolver). The price page's dates and date tiers, and an instant booking, read this. The day the
 * job itself holds is read past, so a customer's own day stays on offer to her; a day that starts
 * while a handyman is barred from claiming is not his to offer. `evenings` adds the evening to the
 * days of a quote that promises it; any other read is daytime only. One handyman's days only: a team
 * day's are `teamDiaryDates` (./team-days), which only Pick a Day adds.
 */
export async function picksDiary(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  /** An emergency on a landlord's plan: every day a diary has, whatever days the tenant gave. */
  anyDay = false,
  evenings = false,
): Promise<{ dates: Array<{ day: string; slots: DiarySlot[] }>; nextWorkingDay: string | null }> {
  const byDay = new Map<string, Set<DiarySlot>>();
  let nextWorkingDay: string | null = null;
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? own.id : undefined;
  for (const handyman of await eligibleHandymen(scope, jobId, now)) {
    const diary = await quoteDiary(scope, handyman.partyId, Math.max(minutes, 1), now, ignored, evenings);
    if (diary.nextWorkingDay && (!nextWorkingDay || diary.nextWorkingDay < nextWorkingDay))
      nextWorkingDay = diary.nextWorkingDay;
    const bar = await barredUntil(scope, handyman.partyId, now);
    for (const { day, slots } of diary.dates) {
      const open = (slots as DiarySlot[]).filter((slot) => !bar || bar <= bookedStart(day, slot));
      if (!open.length) continue;
      const held = byDay.get(day) ?? new Set<DiarySlot>();
      for (const slot of open) held.add(slot);
      byDay.set(day, held);
    }
  }
  const diary = {
    dates: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, slots]) => ({ day, slots: [...slots].sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]) })),
    nextWorkingDay,
  };
  return anyDay ? diary : keptToTenantDays(scope, jobId, diary);
}
