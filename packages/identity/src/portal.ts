/**
 * A homeowner's account in Handy Home, kept from the booked page of a job they paid for. It is the
 * landlords' private link again: a 30-day token swapped for the landlord session's cookie, no
 * password. Its holder acts with the customer role only, so the landlord's routes stay closed to it.
 *
 * A landlord, a tenant's repair or a job nobody has paid for is never kept this way: those pages
 * have their own doors.
 */
import { randomUUID } from 'node:crypto';
import type { Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { findPartyByAddress } from './parties';
import { parsePhone } from './addresses';
import { LANDLORD_LINK_DAYS } from './homes';
import { hashLinkToken, newInvitationToken } from './logins';
import type { Principal } from './permissions';
import { assignRole, loadPrincipal, revokeRole } from './roles';

const { jobs, landlords, parties, portalAccounts } = schema;

/** The same 30 days as the landlords' link. */
export const PORTAL_LINK_DAYS = LANDLORD_LINK_DAYS;

const UNPAID = ['enquiry', 'scoping', 'chat_scoping', 'quoted', 'cancelled', 'not_serviceable'] as const;

export type PortalRefusal = 'not_found' | 'not_a_homeowner' | 'not_paid';

export class PortalRefusedError extends Error {
  constructor(readonly refusal: PortalRefusal) {
    super(`not kept: ${refusal}`);
    this.name = 'PortalRefusedError';
  }
}

export type PortalAccount = typeof portalAccounts.$inferSelect;

const own = (scope: BusinessScope) => eq(portalAccounts.businessId, scope.businessId);

export async function portalAccountOfParty(
  scope: BusinessScope,
  partyId: string,
): Promise<PortalAccount | null> {
  const [row] = await scope.tx
    .select()
    .from(portalAccounts)
    .where(and(own(scope), eq(portalAccounts.partyId, partyId)));
  return row ?? null;
}

/**
 * The job's customer keeps it in Handy Home. Their first time makes the account, gives them the
 * customer role and issues the link; asking again while the account is open changes nothing and
 * returns no link. A closed account opens again with a fresh one. With `issueLink: false` the account is
 * recorded and no credential is made, so nothing starts the by-number cool-down where there is nobody to send to.
 */
export async function keepJobInPortal(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; now?: Date; issueLink?: boolean },
): Promise<{
  partyId: string;
  accountId: string;
  /** True only for the tap that opened the account (or reopened a closed one), not for a link made again. */
  joined: boolean;
  link: { token: string; expiresAt: Date; issuedHash: string } | null;
}> {
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
      stage: jobs.stage,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) throw new PortalRefusedError('not_found');
  if ((UNPAID as readonly string[]).includes(job.stage)) throw new PortalRefusedError('not_paid');
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, job.customerPartyId)));
  // A tenant's repair is the landlord's to keep; so is anything a landlord pays for.
  if (landlord || job.tenantPartyId) throw new PortalRefusedError('not_a_homeowner');

  const partyId = job.customerPartyId;
  // Erasure locks the same row, so an erased customer cannot be enrolled again through the job they paid for.
  const [person] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)))
    .for('update');
  if (!person || person.erasedAt) throw new PortalRefusedError('not_found');
  const [held] = await scope.tx
    .select()
    .from(portalAccounts)
    .where(and(own(scope), eq(portalAccounts.partyId, partyId)))
    .for('update');
  if (held && !held.leftAt) {
    // A tap while the link still opens changes nothing; with none that opens (a text that never went,
    // or a link run out) it makes the next one, without recording a second join.
    const at = input.now ?? new Date();
    if (held.linkTokenHash && held.linkExpiresAt && held.linkExpiresAt > at)
      return { partyId, accountId: held.id, joined: false, link: null };
    if (input.issueLink === false) return { partyId, accountId: held.id, joined: false, link: null };
    const again = await issuePortalLink(scope, { accountId: held.id, by: input.by, now: at });
    return {
      partyId,
      accountId: held.id,
      joined: false,
      link: { token: again.token, expiresAt: again.expiresAt, issuedHash: hashLinkToken(again.token) },
    };
  }

  let accountId = held?.id;
  if (held) {
    await scope.tx
      .update(portalAccounts)
      .set({ leftAt: null, jobId: input.jobId })
      .where(and(own(scope), eq(portalAccounts.id, held.id)));
  } else {
    // Two first taps at once make one account: the second finds the first's row and changes nothing.
    const [made] = await scope.tx
      .insert(portalAccounts)
      .values({
        id: randomUUID(),
        businessId: scope.businessId,
        partyId,
        jobId: input.jobId,
        ...(input.now ? { createdAt: input.now } : {}),
      })
      .onConflictDoNothing({ target: [portalAccounts.businessId, portalAccounts.partyId] })
      .returning({ id: portalAccounts.id });
    if (!made) {
      const other = await portalAccountOfParty(scope, partyId);
      return { partyId, accountId: other!.id, joined: false, link: null };
    }
    accountId = made.id;
  }
  await appendEvent(scope, {
    type: 'portal.joined',
    actor: input.by,
    subjectId: accountId!,
    payload: { partyId, jobId: input.jobId },
    idempotencyKey: `portal.joined:${accountId}:${held ? randomUUID() : 'first'}`,
    jobId: input.jobId,
    partyId,
  });
  await assignRole(scope, { partyId, role: 'customer', by: input.by });
  if (input.issueLink === false) return { partyId, accountId: accountId!, joined: true, link: null };
  const link = await issuePortalLink(scope, {
    accountId: accountId!,
    by: input.by,
    ...(input.now ? { now: input.now } : {}),
  });
  return {
    partyId,
    accountId: accountId!,
    joined: true,
    link: { token: link.token, expiresAt: link.expiresAt, issuedHash: hashLinkToken(link.token) },
  };
}

/** A new private link for the account. The one before it stops opening. */
export async function issuePortalLink(
  scope: BusinessScope,
  input: { accountId: string; by: Actor; now?: Date },
): Promise<{ token: string; expiresAt: Date; partyId: string }> {
  const [account] = await scope.tx
    .select()
    .from(portalAccounts)
    .where(and(own(scope), eq(portalAccounts.id, input.accountId)));
  if (!account || account.leftAt) throw new PortalRefusedError('not_found');
  const token = newInvitationToken(scope.businessId);
  const expiresAt = new Date((input.now ?? new Date()).getTime() + PORTAL_LINK_DAYS * 86_400_000);
  const linkTokenHash = hashLinkToken(token);
  await scope.tx
    .update(portalAccounts)
    .set({ linkTokenHash, linkExpiresAt: expiresAt, linkIssuedAt: input.now ?? new Date() })
    .where(and(own(scope), eq(portalAccounts.id, account.id)));
  await appendEvent(scope, {
    type: 'portal.link_issued',
    actor: input.by,
    subjectId: account.id,
    payload: {},
    idempotencyKey: `portal.link_issued:${linkTokenHash}`,
    partyId: account.partyId,
  });
  return { token, expiresAt, partyId: account.partyId };
}

/**
 * A fresh link unless one was made within `minAgeMs`: then null, and the one before still opens.
 * The account's row is held while it is read, so two askers get one link between them.
 */
export async function issuePortalLinkUnlessRecent(
  scope: BusinessScope,
  input: { accountId: string; by: Actor; now: Date; minAgeMs: number },
) {
  const [row] = await scope.tx
    .select({
      expiresAt: portalAccounts.linkExpiresAt,
      hash: portalAccounts.linkTokenHash,
      issuedAt: portalAccounts.linkIssuedAt,
    })
    .from(portalAccounts)
    .where(and(own(scope), eq(portalAccounts.id, input.accountId)))
    .for('update');
  // The last attempt, not the link held: a link put back after a failed send still counts as asked for.
  if (row?.issuedAt && input.now.getTime() - row.issuedAt.getTime() < input.minAgeMs) return null;
  const made = await issuePortalLink(scope, input);
  const replaced: PortalLinkHeld = {
    hash: row?.hash ?? null,
    expiresAt: row?.expiresAt ?? null,
    issuedHash: hashLinkToken(made.token),
  };
  return { ...made, replaced };
}

/** The link an asked-for one replaced, and the hash of the new one, for putting it back. */
export interface PortalLinkHeld {
  hash: string | null;
  expiresAt: Date | null;
  issuedHash: string;
}

/** The open account that has this number, or null. Reads only: it makes nobody. */
export async function portalAccountWithPhone(scope: BusinessScope, phone: string) {
  const value = parsePhone(phone);
  const held = value ? await findPartyByAddress(scope, { kind: 'phone_e164', value }) : null;
  if (!held) return null;
  const account = await portalAccountOfParty(scope, held.partyId);
  return account && !account.leftAt ? { accountId: account.id, partyId: account.partyId } : null;
}

/** The account a live link opens for, or null for one replaced, run out, closed or never made. */
export async function portalOfLink(scope: BusinessScope, token: string, now: Date = new Date()) {
  const [row] = await scope.tx
    .select()
    .from(portalAccounts)
    .where(
      and(own(scope), eq(portalAccounts.linkTokenHash, hashLinkToken(token)), isNull(portalAccounts.leftAt)),
    );
  return row?.linkExpiresAt && row.linkExpiresAt > now ? row : null;
}

/**
 * Who a live link signs in: the homeowner, with the customer role's rights and no other role they may
 * hold. Null for a link that no longer opens and for an account whose customer role is gone.
 */
export async function portalLinkPrincipal(
  scope: BusinessScope,
  token: string,
  now: Date,
): Promise<{ principal: Principal; expiresAt: Date } | null> {
  const account = await portalOfLink(scope, token, now);
  if (!account) return null;
  const [person] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, account.partyId)));
  if (!person || person.erasedAt) return null;
  const held = await loadPrincipal(scope, account.partyId);
  return held?.roles.includes('customer')
    ? { principal: { ...held, roles: ['customer'] }, expiresAt: account.linkExpiresAt! }
    : null;
}

/**
 * Puts back the link an asked-for one replaced, when the new one could not be delivered, so a working
 * link is never lost to a failed text. Only while the new link is still the live one.
 */
export async function restorePortalLink(
  scope: BusinessScope,
  input: { accountId: string; replaced: PortalLinkHeld; by: Actor },
): Promise<void> {
  const [row] = await scope.tx
    .update(portalAccounts)
    .set({ linkTokenHash: input.replaced.hash, linkExpiresAt: input.replaced.expiresAt })
    .where(
      and(
        own(scope),
        eq(portalAccounts.id, input.accountId),
        isNull(portalAccounts.leftAt),
        eq(portalAccounts.linkTokenHash, input.replaced.issuedHash),
      ),
    )
    .returning({ id: portalAccounts.id });
  if (!row) return;
  await appendEvent(scope, {
    type: 'portal.link_restored',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `portal.link_restored:${input.replaced.issuedHash}`,
  });
}

/**
 * The homeowner closes their account: no link opens and the customer role is withdrawn. Their jobs,
 * their home's record and each job's own link stay as they were; asking again does nothing.
 */
export async function leavePortal(
  scope: BusinessScope,
  input: { partyId: string; by: Actor; now?: Date },
): Promise<boolean> {
  const [row] = await scope.tx
    .update(portalAccounts)
    .set({ leftAt: input.now ?? new Date(), linkTokenHash: null, linkExpiresAt: null })
    .where(and(own(scope), eq(portalAccounts.partyId, input.partyId), isNull(portalAccounts.leftAt)))
    .returning({ id: portalAccounts.id });
  if (!row) return false;
  await appendEvent(scope, {
    type: 'portal.left',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `portal.left:${row.id}:${randomUUID()}`,
    partyId: input.partyId,
  });
  await revokeRole(scope, { partyId: input.partyId, role: 'customer', by: input.by });
  return true;
}

/**
 * What the booked page offers a paid job's customer: to keep it (`offer`), or that it is kept
 * (`kept`). Null for a landlord's job, a tenant's repair, and a job nobody has paid for.
 */
export async function portalStandingOfJob(
  scope: BusinessScope,
  jobId: string,
  now: Date = new Date(),
): Promise<'offer' | 'kept' | null> {
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId, tenantPartyId: jobs.tenantPartyId, stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.tenantPartyId || (UNPAID as readonly string[]).includes(job.stage)) return null;
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, job.customerPartyId)));
  if (landlord) return null;
  const [person] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.customerPartyId)));
  if (!person || person.erasedAt) return null;
  const account = await portalAccountOfParty(scope, job.customerPartyId);
  // Kept only while a link opens: an account whose text never went is offered the tap again.
  const live = !!account?.linkTokenHash && !!account.linkExpiresAt && account.linkExpiresAt > now;
  return account && !account.leftAt && live ? 'kept' : 'offer';
}
