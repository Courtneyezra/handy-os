import type { BusinessScope } from '@handy-os/db';
import { lockBusinessDays, lockDiary } from './diary-lock';
import { vettedHandymen } from './vetting';

/**
 * Hold every capacity write off until this transaction ends: the business-wide lock (blocked dates, the diary
 * settings, handymen's profiles, vetting, roles that answer offers, and a home's let-room count, which sets a
 * booked visit's length) and then each vetted handyman's diary, taken in one order (the business lock, then
 * the diaries by id, as `transferBooking` takes two). A diary lock can wait, so the clock is read again once
 * the diaries in hand are held, and any handyman it now clears is locked too, until none is new. Returns the
 * last instant read: what is read next, with `capacityOverDays` at that instant, is what will stand at commit.
 */
export async function lockCapacity(scope: BusinessScope, readAt: () => Date): Promise<Date> {
  await lockBusinessDays(scope);
  const held = new Set<string>();
  for (;;) {
    const now = readAt();
    const fresh = (await vettedHandymen(scope, now))
      .map((handyman) => handyman.partyId)
      .filter((partyId) => !held.has(partyId))
      .sort();
    if (!fresh.length) return now;
    for (const partyId of fresh) {
      await lockDiary(scope, partyId);
      held.add(partyId);
    }
  }
}
