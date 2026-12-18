import type { StaffView } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { listStaff } from '@handy-os/identity';

/** Who holds a staff role, and where each person's sign-in stands. */
export async function staffView(scope: BusinessScope, now: Date): Promise<StaffView> {
  const members = await listStaff(scope, now);
  return {
    members: members.map((m) => ({
      partyId: m.partyId,
      name: m.name,
      contact: m.contact,
      roles: m.roles,
      invitedAs: m.invitedAs,
      invitationId: m.invitationId,
      login: m.login,
      inviteExpiresAt: m.inviteExpiresAt?.toISOString() ?? null,
    })),
  };
}
