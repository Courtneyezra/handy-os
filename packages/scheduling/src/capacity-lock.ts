import type { BusinessScope } from '@handy-os/db';
import { lockBusinessDays, lockDiary } from './diary-lock';
import { possibleHandymen } from './vetting';

/**
 * Hold every capacity write off until this transaction ends: the business-wide lock (blocked dates, the diary
 * settings, handymen's profiles, vetting, roles that answer offers, and a home's let-room count, which sets a
 * booked visit's length) and then the diary of every handyman who is or can become vetted, in id order in one
 * pass (as `transferBooking` takes two). The set is fixed by the business lock, so it holds every diary the
 * final read can admit whatever the clock does, and the clock is read only once all are held. Returns that
 * instant: what is read next, with `capacityOverDays` at that instant, is what will stand at commit. Writers
 * that only free room need no fence.
 */
export async function lockCapacity(scope: BusinessScope, readAt: () => Date): Promise<Date> {
  await lockBusinessDays(scope);
  for (const partyId of await possibleHandymen(scope)) await lockDiary(scope, partyId);
  return readAt();
}
