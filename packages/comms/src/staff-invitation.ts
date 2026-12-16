/**
 * A staff member's sign-in invitation: one fixed line with their first name and the link that signs
 * them in and gives them their role. It goes by text to a phone, else by email, so it needs no
 * approved WhatsApp template, through the one outbound gate. With no app address there is no link,
 * and nothing is sent. The link is the invitation; sending it again is a new invitation.
 */
import { greetingFirstName, joinPath, STAFF_INVITATION_WORDS, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { addressesOfParty } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { sendMessage, type GateDeps } from './gate';
import { originOf } from './handyman-notice';

export async function sendStaffInvitation(
  db: Database,
  context: BusinessContext,
  invitation: {
    partyId: string;
    loginId: string;
    token: string;
    /** The one address it names; absent for someone who already signs in, who gets their first phone, else email. */
    to?: { kind: 'email' | 'phone_e164'; value: string } | null;
  },
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<boolean> {
  const prepared = await withBusiness(db, context, async (scope) => {
    const [party] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, invitation.partyId)));
    const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? null;
    if (!party || !origin) return null;
    const addresses = await addressesOfParty(scope, invitation.partyId);
    const chosen =
      invitation.to ??
      addresses.find((a) => a.kind === 'phone_e164') ??
      addresses.find((a) => a.kind === 'email') ??
      null;
    if (!chosen || !addresses.some((a) => a.kind === chosen.kind && a.value === chosen.value)) return null;
    const channel = chosen.kind === 'email' ? ('email' as const) : ('sms' as const);
    const slots = [greetingFirstName(party.name) ?? 'there', `${origin}${joinPath(invitation.token)}`];
    return {
      channel,
      toAddress: chosen.value,
      body: STAFF_INVITATION_WORDS.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!),
    };
  });
  if (!prepared) return false;
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.staff_invitation',
      approver: systemActor('staff_invitation'),
      toPartyId: invitation.partyId,
      ...prepared,
      ...(prepared.channel === 'email' ? { subject: 'Your invitation to Handy Services' } : {}),
      idempotencyKey: `staff_invitation:${invitation.loginId}`,
    },
    deps,
  );
  return result.outcome === 'sent';
}
