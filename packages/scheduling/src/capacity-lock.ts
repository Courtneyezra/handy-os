import type { BusinessScope } from '@handy-os/db';
import { lockBusinessDays, lockDiary } from './diary-lock';
import { vettedHandymen } from './vetting';

/**
 * Hold every capacity write off until this transaction ends: the business-wide lock (blocked dates, the diary
 * settings, handymen's profiles, vetting and roles, a home's let-room count that sets a booked visit's length, and an
 * erasure) and then each vetted handyman's diary, taken in one order
 * (the business lock, then the diaries by id, as `transferBooking` takes two) so two takers cannot wait on each
 * other. Vetting is read once the business lock is held, so no diary can join the list afterwards. It returns the instant it chose the diaries at;
 * what is read next, with `capacityOverDays` at that instant, is what will stand at commit.
 */
export async function lockCapacity(scope: BusinessScope, readAt: () => Date): Promise<Date> {
  await lockBusinessDays(scope);
  // The clock is taken once the business lock is held and the diaries are chosen at it, so the read that follows
  // at that same instant can only meet diaries already in this list (a profile approved earlier waited on the lock).
  const now = readAt();
  const partyIds = (await vettedHandymen(scope, now)).map((handyman) => handyman.partyId).sort();
  for (const partyId of partyIds) await lockDiary(scope, partyId);
  return now;
}
