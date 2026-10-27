/**
 * A new handyman's sign-in invitation: one fixed line with his first name and the link that signs
 * him in to the app (`HANDYMAN_INVITATION_TEMPLATE`). Ben chooses text or WhatsApp. By text it is
 * the registered sender's fixed copy; on WhatsApp it is free text while his session is open, and the
 * same copy as the approved template once it has shut (a handyman Ben has just added has never
 * written to the business, so in practice it is the template, and refused until it is approved).
 *
 * It leaves through the one outbound gate. The link is the app's public origin (`app.public_origin`,
 * else the origin the host was given) and the invitation's join path; with neither there is no
 * link to send, and nothing is sent.
 */
import {
  HANDYMAN_INVITATION_TEMPLATE,
  joinPath,
  PROPOSED_TEMPLATES,
  systemActor,
  type HandymanInviteChannel,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { originOf } from './handyman-notice';

export interface HandymanInvitation {
  partyId: string;
  /** The invitation's login row: one send per invitation, however often it is retried. */
  loginId: string;
  /** The invitation link's token (`inviteLogin`). */
  token: string;
  channel: HandymanInviteChannel;
}

export type InvitationSendResult = SendResult | { outcome: 'skipped'; reason: 'no_app_origin' | 'no_party' };

/** The invitation's words: his first name, or "there", and the link. */
export function handymanInvitationWords(firstName: string | null, link: string): string {
  return PROPOSED_TEMPLATES[HANDYMAN_INVITATION_TEMPLATE]!.body.replace(
    '{{1}}',
    firstName || 'there',
  ).replace('{{2}}', link);
}

/**
 * Send a handyman his invitation's link. The read happens first; the send is the gate's own
 * transaction, so this is never nested inside a caller's `withBusiness`. A refusal does not throw:
 * it is the result, and the invitation it was for still stands.
 */
export async function sendHandymanInvitation(
  db: Database,
  context: BusinessContext,
  invitation: HandymanInvitation,
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<InvitationSendResult> {
  type Prepared = { skip: 'no_party' | 'no_app_origin' } | { firstName: string | null; link: string };
  const prepared = await withBusiness(db, context, async (scope): Promise<Prepared> => {
    const [party] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, invitation.partyId)));
    if (!party) return { skip: 'no_party' };
    const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? null;
    if (!origin) return { skip: 'no_app_origin' };
    const firstName = party.name.trim().split(/\s+/)[0] ?? '';
    return {
      firstName: firstName && firstName !== 'Unknown' ? firstName : null,
      link: `${origin}${joinPath(invitation.token)}`,
    };
  });
  if ('skip' in prepared) return { outcome: 'skipped', reason: prepared.skip };
  return sendMessage(
    db,
    context,
    {
      sender: 'system.handyman_invitation',
      approver: systemActor('handyman_invitation'),
      toPartyId: invitation.partyId,
      channel: invitation.channel,
      body: handymanInvitationWords(prepared.firstName, prepared.link),
      ...(invitation.channel === 'whatsapp'
        ? {
            closedWindowTemplate: {
              id: HANDYMAN_INVITATION_TEMPLATE,
              variables: { '1': prepared.firstName ?? '', '2': prepared.link },
            },
          }
        : {}),
      idempotencyKey: `handyman_invitation:${invitation.loginId}`,
    },
    deps,
  );
}
