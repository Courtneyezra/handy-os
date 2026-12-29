import type { BusinessScope } from '@handy-os/db';
import { lockBusinessDays, lockDiary } from './diary-lock';
import { vettedHandymen } from './vetting';

/**
 * Hold every capacity write off until this transaction ends: the business's blocked dates and each
 * vetted handyman's diary, taken in one order (the days, then the diaries by id, as `transferBooking`
 * takes two) so two takers cannot wait on each other. What is read afterwards, with `capacityOverDays`,
 * is what will stand at commit.
 */
export async function lockCapacity(scope: BusinessScope, now: Date): Promise<void> {
  await lockBusinessDays(scope);
  const partyIds = (await vettedHandymen(scope, now)).map((handyman) => handyman.partyId).sort();
  for (const partyId of partyIds) await lockDiary(scope, partyId);
}
