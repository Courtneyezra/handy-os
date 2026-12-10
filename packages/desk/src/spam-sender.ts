/**
 * A sender Ben calls spam: the card that asked him closes with nothing sent and their number or email
 * address goes on the known-suppliers list, which the worker reads before anything else reads a
 * message of theirs. Taking it off again is the undo.
 */
import { knownSuppliersOf, setSupplierListed, supplierAddress, supplierListedSince } from '@handy-os/comms';
import type { Actor } from '@handy-os/contracts';
import { jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import { addressesOfParty } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { resolveCommunicationRecovery } from './communication-recovery';
import { openCaseFilesOf } from './database-store';
import type { OpenException } from './exceptions';

/**
 * The address a card may be closed as spam for, or null. Only the stall watch's card for someone the
 * router read as not a customer, who has no job and no open enquiry: ignoring anyone else would leave
 * a customer unheard.
 */
export async function spamSenderOf(scope: BusinessScope, row: OpenException<'held'>): Promise<string | null> {
  const recovery = row.context.recovery;
  if (recovery?.failureKind !== 'customer_waiting' || recovery.failureCode !== 'router_unattached')
    return null;
  if (!recovery.turnId) return null;
  const [from] = await scope.tx
    .select({ address: schema.partyIdentifiers.value, partyId: schema.partyIdentifiers.partyId })
    .from(schema.turns)
    .innerJoin(
      schema.partyIdentifiers,
      and(
        eq(schema.partyIdentifiers.businessId, schema.turns.businessId),
        eq(schema.partyIdentifiers.id, schema.turns.partyIdentifierId),
      ),
    )
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, recovery.turnId)));
  const address = from && supplierAddress(from.address);
  if (!address || (await knownSuppliersOf(scope)).has(address)) return null;
  const [job] = await scope.tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), jobInvolves(from.partyId)))
    .limit(1);
  if (job || (await openCaseFilesOf(scope, from.partyId, true)).length) return null;
  return address;
}

/** Close the card as spam. False when the card no longer offers it, or has already closed. */
export async function closeAsSpam(
  scope: BusinessScope,
  input: { row: OpenException<'held'>; by: Actor; at: Date },
): Promise<boolean> {
  const address = await spamSenderOf(scope, input.row);
  if (!address) return false;
  await setSupplierListed(scope, address, true, input.by, input.at);
  const closed = await resolveCommunicationRecovery(scope, {
    row: input.row,
    by: input.by,
    note: 'Spam: this sender is ignored from here on',
    at: input.at,
  });
  // Thrown, so the transaction takes the listing back with it.
  if (!closed) throw new TypeError('the card closed meanwhile');
  return true;
}

/** Which of a person's addresses are being ignored, and since when; null when none is. */
export async function ignoredSenderOf(
  scope: BusinessScope,
  partyId: string,
): Promise<{ addresses: string[]; since: Date } | null> {
  const listed = await knownSuppliersOf(scope);
  if (!listed.size) return null;
  const addresses: string[] = [];
  let since: Date | null = null;
  for (const { value } of await addressesOfParty(scope, partyId)) {
    const address = supplierAddress(value);
    if (!address || !listed.has(address) || addresses.includes(address)) continue;
    addresses.push(address);
    const from = await supplierListedSince(scope, address);
    if (from && (!since || from < since)) since = from;
  }
  return since && { addresses, since };
}

/** The undo: every address of theirs comes off the list, so the next message is read again. */
export async function stopIgnoringSender(
  scope: BusinessScope,
  input: { partyId: string; by: Actor; at: Date },
): Promise<void> {
  for (const address of (await ignoredSenderOf(scope, input.partyId))?.addresses ?? [])
    await setSupplierListed(scope, address, false, input.by, input.at);
}
