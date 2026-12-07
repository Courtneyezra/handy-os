/**
 * A landlord's sign-in invitation: one fixed line with their first name and the link that signs them
 * in to their homes page. It goes by text, or by email where they have no number, so it needs no
 * approved WhatsApp template. It leaves through the one outbound gate; with no app address there is
 * no link to send, and nothing is sent.
 */
import { greetingFirstName, joinPath, LANDLORD_INVITATION_WORDS, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { addressesOfParty } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { sendMessage, type GateDeps } from './gate';
import { originOf } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';

export async function sendLandlordInvitation(
  db: Database,
  context: BusinessContext,
  invitation: { partyId: string; loginId: string; token: string },
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<boolean> {
  const prepared = await withBusiness(db, context, async (scope) => {
    const [party] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, invitation.partyId)));
    const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? null;
    if (!party || !origin) return null;
    const hasPhone = (await addressesOfParty(scope, invitation.partyId)).some((a) => a.kind === 'phone_e164');
    const slots = [greetingFirstName(party.name) ?? 'there', `${origin}${joinPath(invitation.token)}`];
    return {
      preparedThrough: await customerInputSequence(scope, invitation.partyId),
      channel: hasPhone ? ('sms' as const) : ('email' as const),
      body: LANDLORD_INVITATION_WORDS.replace(
        /\{\{(\d+)\}\}/g,
        (_, slot: string) => slots[Number(slot) - 1]!,
      ),
    };
  });
  if (!prepared) return false;
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.landlord_invitation',
      approver: systemActor('landlord_invitation'),
      toPartyId: invitation.partyId,
      ...prepared,
      ...(prepared.channel === 'email' ? { subject: 'Your homes page' } : {}),
      idempotencyKey: `landlord_invitation:${invitation.loginId}`,
    },
    deps,
  );
  return result.outcome === 'sent';
}
