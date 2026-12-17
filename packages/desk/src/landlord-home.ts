/**
 * What the desk knows when a landlord writes in: that they are one, and what their record holds. Read
 * again on every message, so a booking made or a paper filed since the last one is seen at once.
 *
 * The record itself is read by the caller (@handy-os/orchestration `landlordSummary`): the plan and
 * the diary live in packages this one cannot import.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { knownLandlordOf } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import type { CaseFile, LandlordSummary } from './case-file';
import { hasQuotedOrInvoicedJob } from './database-store';
import type { Role } from './identity';

/** Someone who works for or supplies the business is never answered as its landlord. */
export const NOT_LANDLORDS: ReadonlySet<Role> = new Set<Role>(['internal', 'contractor', 'supplier']);

/**
 * Whether this message came from an address that proves it is the landlord's. A WhatsApp or a text
 * comes from their number. A web form can name any number or address (answer 176), and the address
 * a form typed in stays on the record, so an email counts only from an address a form did not give.
 */
export async function provesLandlord(scope: BusinessScope, turnId: string): Promise<boolean> {
  const { partyIdentifiers, turns } = schema;
  const [from] = await scope.tx
    .select({ channel: turns.channel, source: partyIdentifiers.source })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!from) return false;
  if (from.channel === 'whatsapp' || from.channel === 'sms') return true;
  return from.channel === 'email' && from.source !== 'web_form';
}

/**
 * Bring a conversation in step with the landlord record of the person writing: their role, and the
 * summary the reply is written from. A message that does not prove who they are carries no summary,
 * and nor does a conversation about a piece of work: what the record lets a reply say is not true of
 * that job.
 * Changes the file in place; true when it did, and the caller saves it.
 */
export async function noteLandlordHomes(
  scope: BusinessScope,
  held: { file: CaseFile; partyId: string },
  input: { turnId: string; read: () => Promise<LandlordSummary> },
): Promise<boolean> {
  const { file, partyId } = held;
  const party = file.parties.find((p) => p.personId === partyId);
  if (!party || NOT_LANDLORDS.has(party.role)) return false;
  const landlord = await knownLandlordOf(scope, partyId);
  if (!landlord && party.role !== 'landlord' && !file.landlord) return false;
  const before = JSON.stringify([party.role, file.landlord ?? null]);
  if (landlord) party.role = 'landlord';
  else if (party.role === 'landlord')
    party.role = (await hasQuotedOrInvoicedJob(scope, partyId)) ? 'known_customer' : 'new_person';
  if (landlord && file.landlordAccount && (await provesLandlord(scope, input.turnId)))
    file.landlord = await input.read();
  else delete file.landlord;
  return before !== JSON.stringify([party.role, file.landlord ?? null]);
}
