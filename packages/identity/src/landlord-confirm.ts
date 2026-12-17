/**
 * A landlord confirms their number by sending a code on WhatsApp. The join form starts it and gives
 * the browser a token; the message from the landlord's own number with the live code binds that token
 * to a fresh private link. Typing somebody's number into the form gives the typist nothing unless
 * that number's holder sends the typist's code.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { LANDLORD_JOIN_MINUTES, partyActor, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gt, gte, isNull, ne, or } from 'drizzle-orm';
import { parsePhone } from './addresses';
import { issueLandlordLink, LandlordRefusedError } from './homes';
import { recordMarketingConsent } from './consent';
import { hashLinkToken, newInvitationToken } from './logins';
import { findPartyByAddress } from './parties';
import { can } from './permissions';
import { loadPrincipal } from './roles';

const { consents, landlords, partyIdentifiers } = schema;

/** A number a handyman or staff member holds is theirs: the offer form makes no landlord of it. */
export async function refuseTeamNumber(scope: BusinessScope, typed: string): Promise<void> {
  const phone = parsePhone(typed);
  const held = phone ? await findPartyByAddress(scope, { kind: 'phone_e164', value: phone }) : null;
  if (!held) return;
  const principal = await loadPrincipal(scope, held.partyId);
  if (principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond')))
    throw new LandlordRefusedError('held_by_team');
}

const ofBusiness = (scope: BusinessScope, landlordId: string) =>
  and(eq(landlords.businessId, scope.businessId), eq(landlords.id, landlordId));

/** A new code and browser token. The code before them no longer confirms. */
export async function startLandlordConfirmation(
  scope: BusinessScope,
  input: {
    landlordId: string;
    by: Actor;
    now: Date;
    /** The identifier the form's typed number resolved to, when its marketing box was ticked. */
    marketingConsentIdentifierId?: string;
  },
): Promise<{ token: string; code: string }> {
  const token = newInvitationToken(scope.businessId);
  const code = String(randomInt(10_000)).padStart(4, '0');
  const [row] = await scope.tx
    .update(landlords)
    .set({
      confirmCode: code,
      confirmHash: hashLinkToken(token),
      confirmExpiresAt: new Date(input.now.getTime() + LANDLORD_JOIN_MINUTES * 60_000),
      // The latest submission's box decides: a form sent again unticked takes the earlier tick back.
      marketingConsentIdentifierId: input.marketingConsentIdentifierId ?? null,
      marketingConsentAskedAt: input.marketingConsentIdentifierId ? input.now : null,
    })
    .where(ofBusiness(scope, input.landlordId))
    .returning({ id: landlords.id, partyId: landlords.partyId });
  if (!row) throw new TypeError(`landlord ${input.landlordId} is not held by this business`);
  await appendEvent(scope, {
    type: 'landlord.confirmation_started',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `landlord.confirmation_started:${randomUUID()}`,
    partyId: row.partyId,
  });
  return { token, code };
}

/** Where a browser's token stands. `confirmed` only while it still opens the page. */
export async function landlordConfirmationState(
  scope: BusinessScope,
  token: string,
  now: Date,
): Promise<'waiting' | 'confirmed' | 'expired'> {
  const hash = hashLinkToken(token);
  const [confirmed] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        eq(landlords.browserHash, hash),
        eq(landlords.browserLinkHash, landlords.linkTokenHash),
        gt(landlords.linkExpiresAt, now),
      ),
    );
  if (confirmed) return 'confirmed';
  const [waiting] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        eq(landlords.confirmHash, hash),
        gt(landlords.confirmExpiresAt, now),
      ),
    );
  return waiting ? 'waiting' : 'expired';
}

/** The landlord a browser's token is waiting for, its code live or not; null once replaced. */
export async function landlordAwaiting(scope: BusinessScope, token: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.confirmHash, hashLinkToken(token))));
  return row?.id ?? null;
}

/**
 * Confirm the landlord who is this party with the code their number sent: a fresh private link, which
 * the waiting browser's token now opens too. Null where no live code of theirs is that one. The code
 * stays live until `closeLandlordConfirmation`, so a run cut off before the reply can make another.
 */
export async function confirmLandlordCode(
  scope: BusinessScope,
  input: { partyId: string; code: string; by: Actor; now: Date; identifierId?: string },
): Promise<{ landlordId: string; token: string; partyId: string } | null> {
  const [row] = await scope.tx
    .select({
      id: landlords.id,
      hash: landlords.confirmHash,
      askedFor: landlords.marketingConsentIdentifierId,
      askedAt: landlords.marketingConsentAskedAt,
    })
    .from(landlords)
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        eq(landlords.partyId, input.partyId),
        eq(landlords.confirmCode, input.code),
        gt(landlords.confirmExpiresAt, input.now),
      ),
    )
    .for('update');
  if (!row?.hash) return null;
  const link = await issueLandlordLink(scope, { landlordId: row.id, by: input.by, now: input.now });
  const linkHash = hashLinkToken(link.token);
  await scope.tx
    .update(landlords)
    .set({
      browserHash: row.hash,
      browserLinkHash: linkHash,
      marketingConsentIdentifierId: null,
      marketingConsentAskedAt: null,
    })
    .where(ofBusiness(scope, row.id));
  // The box ticked on the form counts now that the number it was typed with has answered: consent on
  // that very identifier, never on another the person holds, and not after a STOP sent since.
  if (
    row.askedFor &&
    row.askedAt &&
    row.askedFor === input.identifierId &&
    !(await stopped(scope, input.partyId, row.askedAt))
  )
    await recordMarketingConsent(scope, {
      identifierId: input.identifierId,
      partyId: input.partyId,
      channel: 'form',
      by: partyActor(input.partyId),
    });
  await appendEvent(scope, {
    type: 'landlord.number_confirmed',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `landlord.number_confirmed:${linkHash}`,
    partyId: link.partyId,
  });
  return { landlordId: row.id, token: link.token, partyId: link.partyId };
}

export async function closeLandlordConfirmation(
  scope: BusinessScope,
  input: { landlordId: string; by: Actor },
): Promise<void> {
  const [row] = await scope.tx
    .update(landlords)
    .set({ confirmCode: null, confirmHash: null, confirmExpiresAt: null })
    .where(ofBusiness(scope, input.landlordId))
    .returning({ id: landlords.id });
  if (!row) return;
  await appendEvent(scope, {
    type: 'landlord.confirmation_closed',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `landlord.confirmation_closed:${randomUUID()}`,
  });
}

/**
 * Whether the party holds a marketing or all-messages STOP: one still live, which an earlier STOP
 * repeated since the form keeps at its old time, or one sent at or after the form, lifted since or not.
 */
async function stopped(scope: BusinessScope, partyId: string, since: Date): Promise<boolean> {
  const [stop] = await scope.tx
    .select({ id: consents.id })
    .from(consents)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, consents.businessId),
        eq(partyIdentifiers.id, consents.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, partyId),
        eq(consents.kind, 'opt_out'),
        ne(consents.scope, 'call'),
        or(isNull(consents.liftedAt), gte(consents.recordedAt, since)),
      ),
    )
    .limit(1);
  return Boolean(stop);
}
