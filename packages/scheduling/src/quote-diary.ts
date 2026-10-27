import type { BusinessScope } from '@handy-os/db';
import { openDays } from './capacity';
import { capacityOverDays } from './resolver';
import { addDays, ukDay } from './uk-time';

export const QUOTE_DATES_AHEAD = 28;

export async function quoteDiary(
  scope: BusinessScope,
  contractorPartyId: string,
  minutes: number,
  now: Date,
  ignoreBookingId?: string,
) {
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId,
      from: addDays(ukDay(now), 1),
      days: QUOTE_DATES_AHEAD,
      ...(ignoreBookingId ? { ignoreBookingId } : {}),
    },
    now,
  );
  return {
    dates: openDays(capacities, minutes),
    nextWorkingDay: capacities.find((day) => day.window !== undefined)?.day ?? null,
  };
}
