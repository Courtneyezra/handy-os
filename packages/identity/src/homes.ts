/**
 * Landlords, their homes and their tenants. A home is a property that names its landlord: as its
 * manager, or as its owner where nobody manages it for them. Who lives there is a tenancy, which
 * ends when they move out and is never removed. The landlord's and tenant's roles follow these rows.
 */
import { randomUUID } from 'node:crypto';
import {
  knownName,
  POSTCODE_DISTRICT_POINTS,
  isInventedPhone,
  type Actor,
  type JobStage,
  type LandlordKind,
  type LandlordRefusal,
  type PartySource,
} from '@handy-os/contracts';
import { parsePostcode, parseTypedAddress } from '@handy-os/domain';
import { appendEvent, contactOfJob, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { parsePhone } from './addresses';
import { businessOfInvitationToken, hashLinkToken, newInvitationToken } from './logins';
import { createParty, findPartyByAddress, partyForTypedPhone, phonesOfParties } from './parties';
import { lockProperties, serviceDedupeKey } from './property-key';
import type { Principal } from './permissions';
import { assignRole, loadPrincipal, revokeRole } from './roles';

const { landlords, landlordNotes, tenancies, properties, parties, jobs, objectives, quotes, quoteVersions } =
  schema;
const { conversations, turns, events } = schema;

/** How long a landlord's private link opens for. */
export const LANDLORD_LINK_DAYS = 30;

export class LandlordRefusedError extends Error {
  constructor(readonly refusal: LandlordRefusal) {
    super(`not saved: ${refusal}`);
    this.name = 'LandlordRefusedError';
  }
}

export class LandlordNotFoundError extends Error {
  constructor() {
    super('no such landlord, home or tenancy');
    this.name = 'LandlordNotFoundError';
  }
}

/** Who is writing, and where a person they type was heard of. */
interface Writing {
  by: Actor;
  createdFrom: PartySource;
  /** When it is written; now when absent. */
  at?: Date;
  /** Staging: the only numbers that may be given to anyone. */
  allowedPhones?: readonly string[];
}

function typedPhone(raw: string, allowed: readonly string[] | undefined): string {
  const phone = parsePhone(raw);
  if (!phone) throw new LandlordRefusedError('phone_invalid');
  if (allowed && !allowed.includes(phone) && !isInventedPhone(phone))
    throw new LandlordRefusedError('not_allowed_in_staging');
  return phone;
}

function typedName(raw: string): string {
  const name = knownName(raw);
  if (!name) throw new LandlordRefusedError('name_missing');
  return name;
}

export async function landlordById(scope: BusinessScope, landlordId: string) {
  const [row] = await scope.tx
    .select()
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.id, landlordId)));
  return row ?? null;
}

async function requireLandlord(scope: BusinessScope, landlordId: string) {
  const row = await landlordById(scope, landlordId);
  if (!row) throw new LandlordNotFoundError();
  return row;
}

export async function addLandlord(
  scope: BusinessScope,
  input: Writing & { name: string; phone: string; kind: LandlordKind },
): Promise<{ landlordId: string; partyId: string }> {
  const name = typedName(input.name);
  const phone = typedPhone(input.phone, input.allowedPhones);
  const { partyId } = await partyForTypedPhone(scope, { ...input, name, phone });
  const landlordId = randomUUID();
  const [added] = await scope.tx
    .insert(landlords)
    .values({
      id: landlordId,
      businessId: scope.businessId,
      partyId,
      kind: input.kind,
      addedBy: input.by,
      ...(input.at ? { createdAt: input.at } : {}),
    })
    .onConflictDoNothing({ target: [landlords.businessId, landlords.partyId] })
    .returning({ id: landlords.id });
  if (!added) throw new LandlordRefusedError('already_a_landlord');
  await appendEvent(scope, {
    type: 'landlord.added',
    actor: input.by,
    subjectId: landlordId,
    payload: { partyId, kind: input.kind },
    idempotencyKey: `landlord.added:${landlordId}`,
    partyId,
  });
  await assignRole(scope, { partyId, role: 'landlord', by: input.by });
  return { landlordId, partyId };
}

/**
 * The landlord who has this number, or a new one. A number that is a landlord already never makes a
 * second person: the same landlord comes back, so a public form gives away nothing by its answer.
 */
export async function landlordForPhone(
  scope: BusinessScope,
  input: Writing & { name: string; phone: string; kind: LandlordKind },
): Promise<{ landlordId: string; partyId: string; created: boolean }> {
  const name = typedName(input.name);
  const phone = typedPhone(input.phone, input.allowedPhones);
  const { partyId } = await partyForTypedPhone(scope, { ...input, name, phone });
  const [held] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, partyId)));
  if (held) return { landlordId: held.id, partyId, created: false };
  return { ...(await addLandlord(scope, input)), created: true };
}

/** Keep where a landlord's form was first sent from. The first tag stands. */
export async function keepLandlordTag(
  scope: BusinessScope,
  input: { landlordId: string; tag: string; by: Actor; at: Date },
): Promise<void> {
  const [kept] = await scope.tx
    .update(landlords)
    .set({ fromTag: input.tag })
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        eq(landlords.id, input.landlordId),
        isNull(landlords.fromTag),
      ),
    )
    .returning({ id: landlords.id });
  if (!kept) return;
  await appendEvent(scope, {
    type: 'landlord.tag_kept',
    actor: input.by,
    subjectId: input.landlordId,
    payload: {},
    idempotencyKey: `landlord.tag_kept:${input.landlordId}`,
    occurredAt: input.at,
  });
}

/** The properties that are this landlord's homes, as a condition. */
const homeOf = (partyId: string) =>
  or(
    eq(properties.managingPartyId, partyId),
    and(isNull(properties.managingPartyId), eq(properties.ownerPartyId, partyId)),
  );

export async function homesOf(scope: BusinessScope, landlordPartyId: string) {
  return scope.tx
    .select({
      propertyId: properties.id,
      address: properties.address,
      postcode: properties.postcode,
      ownerPartyId: properties.ownerPartyId,
      letRooms: properties.letRooms,
    })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), homeOf(landlordPartyId)))
    .orderBy(asc(properties.createdAt), asc(properties.id));
}

/**
 * The landlord's homes that are let now: someone other than them lives there on a tenancy of theirs.
 * A home they live in themselves is not one, whatever else is on it.
 */
export async function letHomesOf(scope: BusinessScope, landlordPartyId: string) {
  const homes = await homesOf(scope, landlordPartyId);
  if (!homes.length) return [];
  const lived = await scope.tx
    .select({ propertyId: tenancies.propertyId, tenantPartyId: tenancies.tenantPartyId })
    .from(tenancies)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, tenancies.businessId), eq(landlords.id, tenancies.landlordId)),
    )
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(landlords.partyId, landlordPartyId),
        isNull(tenancies.endedAt),
      ),
    );
  return homes.filter((home) => {
    const there = lived.filter((tenancy) => tenancy.propertyId === home.propertyId);
    return there.length > 0 && there.every((tenancy) => tenancy.tenantPartyId !== landlordPartyId);
  });
}

/**
 * The tenant a landlord's own job at a let home can be left to: of those living there now on their
 * tenancy, the first to move in who has a phone to be sent the day on. Null when there is none.
 */
export async function accessTenantOf(
  scope: BusinessScope,
  job: { customerPartyId: string; propertyId: string | null },
): Promise<string | null> {
  if (!job.propertyId) return null;
  if (!(await letHomesOf(scope, job.customerPartyId)).some((home) => home.propertyId === job.propertyId))
    return null;
  const lived = await scope.tx
    .select({ tenantPartyId: tenancies.tenantPartyId })
    .from(tenancies)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, tenancies.businessId), eq(landlords.id, tenancies.landlordId)),
    )
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(tenancies.propertyId, job.propertyId),
        eq(landlords.partyId, job.customerPartyId),
        isNull(tenancies.endedAt),
      ),
    )
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
  const phones = await phonesOfParties(
    scope,
    lived.map((tenancy) => tenancy.tenantPartyId),
  );
  return lived.find((tenancy) => phones.has(tenancy.tenantPartyId))?.tenantPartyId ?? null;
}

/**
 * Make sure the day picker has a tenant to be sent to at the home of a landlord's own job: one already
 * on record is kept and the details given are not used; with none, the name and number given are
 * recorded as living there. True when a tenancy was recorded. With none on record and no details
 * given, or a number that cannot be used, `LandlordRefusedError` (`phone_invalid`).
 */
export async function recordTenantAtJobHome(
  scope: BusinessScope,
  input: { jobId: string; name?: string; phone?: string } & Writing,
): Promise<boolean> {
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      propertyId: jobs.propertyId,
      landlordId: landlords.id,
    })
    .from(jobs)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, jobs.businessId), eq(landlords.partyId, jobs.customerPartyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job?.propertyId) throw new LandlordNotFoundError();
  if (await accessTenantOf(scope, job)) return false;
  if (!input.name || !input.phone) throw new LandlordRefusedError('phone_invalid');
  const { added } = await addTenant(scope, {
    ...input,
    name: input.name,
    phone: input.phone,
    landlordId: job.landlordId,
    propertyId: job.propertyId,
  });
  return added;
}

/**
 * Note the tenant on a landlord's own job at a let home once it is booked: from here the day and the
 * arrival are told to the tenant, while the landlord stays the one who pays. False for a job that is
 * not at a home they let, or has a tenant already.
 */
export async function noteAccessTenant(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at?: Date },
): Promise<boolean> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  // Not FOR UPDATE, which refuses the share lock an event naming the job takes.
  const [job] = await scope.tx.select().from(jobs).where(mine).for('no key update');
  if (!job || job.closedAt || job.tenantPartyId || !job.propertyId) return false;
  const tenantPartyId = await accessTenantOf(scope, job);
  if (!tenantPartyId) return false;
  await scope.tx.update(jobs).set({ tenantPartyId }).where(mine);
  await appendEvent(scope, {
    type: 'job.tenant_noted',
    actor: input.by,
    subjectId: job.id,
    payload: { tenantPartyId, propertyId: job.propertyId },
    idempotencyKey: `job.tenant_noted:${job.id}:${tenantPartyId}`,
    jobId: job.id,
    ...(input.at ? { occurredAt: input.at } : {}),
  });
  return true;
}

/**
 * The landlord record the desk may speak from, or null. A public form makes a landlord record for
 * any number typed into it, so a record alone proves nothing: it counts once they confirmed the
 * number on WhatsApp, where Ben or one of us added them, or once a home is on it (only they, from
 * their own link, or one of us can put one there).
 */
export async function knownLandlordOf(
  scope: BusinessScope,
  partyId: string,
): Promise<{ landlordId: string } | null> {
  const [row] = await scope.tx
    .select({ id: landlords.id, addedBy: landlords.addedBy, confirmed: landlords.browserHash })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, partyId)));
  if (!row) return null;
  const known =
    row.addedBy.startsWith('party:') || !!row.confirmed || !!(await homesOf(scope, partyId)).length;
  return known ? { landlordId: row.id } : null;
}

/** A home's address on one line, as it is shown. */
export function addressLine(address: unknown, postcode: string | null): string {
  const parts = (address ?? {}) as Record<string, unknown>;
  return [parts.line1, parts.line2, parts.town, postcode]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(', ');
}

/** The owner a manager names for a home: one of the owners of their other homes, or a new one. */
async function ownerNamed(
  scope: BusinessScope,
  managerPartyId: string,
  name: string,
  writing: Writing,
): Promise<string> {
  const held = await scope.tx
    .select({ partyId: parties.id, name: parties.displayName })
    .from(properties)
    .innerJoin(
      parties,
      and(eq(parties.businessId, properties.businessId), eq(parties.id, properties.ownerPartyId)),
    )
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.managingPartyId, managerPartyId)));
  const same = held.find((owner) => owner.name.toLowerCase() === name.toLowerCase());
  return (
    same?.partyId ??
    (await createParty(scope, { displayName: name, createdFrom: writing.createdFrom, by: writing.by }))
  );
}

/**
 * Record a home as this landlord's, with whoever lives in it. The same address again is the same
 * home, and a tenant already in it is not added twice. A home a Handy enquiry already made is
 * claimed, never copied; one another landlord holds is refused.
 */
export async function addHome(
  scope: BusinessScope,
  input: Writing & {
    landlordId: string;
    address: string;
    ownerName?: string | null;
    tenants: readonly { name: string; phone: string }[];
  },
): Promise<{ propertyId: string }> {
  const landlord = await requireLandlord(scope, input.landlordId);
  const typed = parseTypedAddress(input.address);
  if (!typed) throw new LandlordRefusedError('address_unread');
  const { postcode, ...address } = typed;
  const manages = landlord.kind === 'manager';
  const ownerName = manages ? knownName(input.ownerName) : null;
  await lockProperties(scope);
  const dedupeKey = serviceDedupeKey(postcode, address);
  const [existing] = await scope.tx
    .select()
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.dedupeKey, dedupeKey)))
    .for('update');
  const mine =
    existing &&
    (existing.managingPartyId === landlord.partyId ||
      (!existing.managingPartyId && existing.ownerPartyId === landlord.partyId));
  if (existing && !mine && (existing.managingPartyId || existing.ownerPartyId))
    throw new LandlordRefusedError('home_held_by_another');

  const ownerPartyId = !manages
    ? landlord.partyId
    : ownerName
      ? await ownerNamed(scope, landlord.partyId, ownerName, input)
      : (existing?.ownerPartyId ?? null);
  const managingPartyId = manages ? landlord.partyId : null;
  let propertyId = existing?.id;
  if (!propertyId) {
    propertyId = randomUUID();
    const point = POSTCODE_DISTRICT_POINTS[parsePostcode(postcode)!.district];
    await scope.tx.insert(properties).values({
      id: propertyId,
      businessId: scope.businessId,
      dedupeKey,
      postcode,
      address,
      ...(point ? { ...point, locationSource: 'district' as const } : {}),
      ownerPartyId,
      managingPartyId,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: input.by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `property.created:${propertyId}`,
    });
  } else if (existing!.ownerPartyId !== ownerPartyId || existing!.managingPartyId !== managingPartyId) {
    await scope.tx
      .update(properties)
      .set({ ownerPartyId, managingPartyId })
      .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
    await appendEvent(scope, {
      type: 'property.landlord_recorded',
      actor: input.by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `property.landlord_recorded:${propertyId}:${randomUUID()}`,
    });
  }
  for (const tenant of input.tenants) await addTenant(scope, { ...input, ...tenant, propertyId });
  return { propertyId };
}

/** Somebody now lives in one of the landlord's homes. A known number is that person, never a second one. */
export async function addTenant(
  scope: BusinessScope,
  input: Writing & { landlordId: string; propertyId: string; name: string; phone: string },
): Promise<{ tenancyId: string; added: boolean }> {
  const landlord = await requireLandlord(scope, input.landlordId);
  const name = typedName(input.name);
  const phone = typedPhone(input.phone, input.allowedPhones);
  const [home] = await scope.tx
    .select({ id: properties.id })
    .from(properties)
    .where(
      and(
        eq(properties.businessId, scope.businessId),
        eq(properties.id, input.propertyId),
        homeOf(landlord.partyId),
      ),
    )
    .for('update');
  if (!home) throw new LandlordNotFoundError();
  const holder = await findPartyByAddress(scope, { kind: 'phone_e164', value: phone });
  if (holder?.partyId === landlord.partyId) throw new LandlordRefusedError('tenant_is_the_landlord');
  const { partyId } = await partyForTypedPhone(scope, { ...input, name, phone });
  const [living] = await scope.tx
    .select({ id: tenancies.id })
    .from(tenancies)
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(tenancies.propertyId, input.propertyId),
        eq(tenancies.tenantPartyId, partyId),
        isNull(tenancies.endedAt),
      ),
    );
  if (living) return { tenancyId: living.id, added: false };
  const tenancyId = randomUUID();
  await scope.tx.insert(tenancies).values({
    id: tenancyId,
    businessId: scope.businessId,
    landlordId: landlord.id,
    propertyId: input.propertyId,
    tenantPartyId: partyId,
    givenName: name,
    addedBy: input.by,
    ...(input.at ? { startedAt: input.at } : {}),
  });
  await appendEvent(scope, {
    type: 'tenancy.started',
    actor: input.by,
    subjectId: tenancyId,
    payload: { landlordId: landlord.id, propertyId: input.propertyId, tenantPartyId: partyId },
    idempotencyKey: `tenancy.started:${tenancyId}`,
    partyId,
  });
  await assignRole(scope, { partyId, role: 'tenant', by: input.by });
  return { tenancyId, added: true };
}

/** A tenant moves out. Once they live in none of anyone's homes they are an ordinary customer again. */
export async function endTenancy(
  scope: BusinessScope,
  input: { tenancyId: string; by: Actor; at?: Date },
): Promise<{ ended: boolean }> {
  const mine = and(eq(tenancies.businessId, scope.businessId), eq(tenancies.id, input.tenancyId));
  const [tenancy] = await scope.tx.select().from(tenancies).where(mine).for('update');
  if (!tenancy) throw new LandlordNotFoundError();
  if (tenancy.endedAt) return { ended: false };
  await scope.tx
    .update(tenancies)
    .set({ endedAt: input.at ?? new Date(), endedBy: input.by })
    .where(mine);
  await appendEvent(scope, {
    type: 'tenancy.ended',
    actor: input.by,
    subjectId: tenancy.id,
    payload: { propertyId: tenancy.propertyId, tenantPartyId: tenancy.tenantPartyId },
    idempotencyKey: `tenancy.ended:${tenancy.id}`,
    partyId: tenancy.tenantPartyId,
  });
  if (!(await liveTenanciesOf(scope, tenancy.tenantPartyId)).length)
    await revokeRole(scope, { partyId: tenancy.tenantPartyId, role: 'tenant', by: input.by });
  return { ended: true };
}

export interface LiveTenancy {
  tenancyId: string;
  propertyId: string;
  landlordId: string;
  landlordPartyId: string;
  address: unknown;
  postcode: string | null;
}

/** The homes a person lives in now, the newest first; none for anyone who is not a tenant. */
export async function liveTenanciesOf(scope: BusinessScope, partyId: string): Promise<LiveTenancy[]> {
  return scope.tx
    .select({
      tenancyId: tenancies.id,
      propertyId: tenancies.propertyId,
      landlordId: tenancies.landlordId,
      landlordPartyId: landlords.partyId,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(tenancies)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, tenancies.businessId), eq(landlords.id, tenancies.landlordId)),
    )
    .innerJoin(
      properties,
      and(eq(properties.businessId, tenancies.businessId), eq(properties.id, tenancies.propertyId)),
    )
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(tenancies.tenantPartyId, partyId),
        isNull(tenancies.endedAt),
      ),
    )
    .orderBy(desc(tenancies.startedAt), desc(tenancies.id));
}

/** The channels on which a message proves who sent it: anyone can type a number into the web form. */
const PROVING_CHANNELS = ['whatsapp', 'sms', 'email', 'call'] as const;

async function hasWrittenOrRung(scope: BusinessScope, partyId: string): Promise<boolean> {
  const [turn] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(conversations.partyId, partyId),
        eq(turns.direction, 'inbound'),
        inArray(turns.channel, [...PROVING_CHANNELS]),
      ),
    )
    .limit(1);
  return !!turn;
}

/** The stages a tenant's repair is in until the landlord's payment books it. */
const UNPAID_STAGES: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];

/**
 * Whether a tenant's repair is still at a home its tenant rents from the landlord who would pay: a
 * job can move to another home as the tenant's words are read, and a tenancy can end. True of every
 * other job, and of one already paid for.
 */
export async function repairLandlordStands(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
      propertyId: jobs.propertyId,
      stage: jobs.stage,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.tenantPartyId || !UNPAID_STAGES.includes(job.stage)) return true;
  return (await liveTenanciesOf(scope, job.tenantPartyId)).some(
    (tenancy) => tenancy.propertyId === job.propertyId && tenancy.landlordPartyId === job.customerPartyId,
  );
}

/**
 * The home of a landlord's or property manager's own job: no tenant reported it, its customer is
 * kept as a landlord or manager, and it is at a home they keep. It stays theirs once their tenant is
 * noted on it for the visit. Null for any other job, including theirs at a home not on their record. Their price link is the landlord's page, where they pick
 * the day or, at a let home, leave it to their tenant: no tenant gives days for it.
 */
export async function landlordOwnJobOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ home: string } | null> {
  const [job] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(jobs)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, jobs.businessId), eq(landlords.partyId, jobs.customerPartyId)),
    )
    .innerJoin(
      properties,
      and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.id, jobId),
        or(
          isNull(jobs.tenantPartyId),
          exists(
            scope.tx
              .select({ id: events.id })
              .from(events)
              .where(
                and(
                  eq(events.businessId, jobs.businessId),
                  eq(events.subjectId, jobs.id),
                  eq(events.type, 'job.tenant_noted'),
                ),
              ),
          ),
        ),
        or(
          eq(properties.managingPartyId, jobs.customerPartyId),
          and(isNull(properties.managingPartyId), eq(properties.ownerPartyId, jobs.customerPartyId)),
        ),
      ),
    );
  return job ? { home: addressLine(job.address, job.postcode) } : null;
}

/**
 * Make a tenant's repair the landlord's to pay for, before it is priced: the landlord becomes the
 * job's customer and the tenant is kept as the person to talk to. Only a job at a home the person
 * rents now, from someone who has written or rung from their own number, and only while no price has
 * gone to anyone. A repair already handed over moves to the new landlord on the same terms. Anything
 * else stays as it is, and Ben checks it before a price goes (`tenant_home`). True when this call
 * handed it over.
 */
export async function handRepairToLandlord(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at?: Date },
): Promise<boolean> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  // Not FOR UPDATE, which refuses the share lock an event naming the job takes: AI approval reaches
  // here holding the job, while a send settling on it may be waiting on a row the caller holds.
  const [job] = await scope.tx.select().from(jobs).where(mine).for('no key update');
  if (!job || job.closedAt || !job.propertyId) return false;
  const tenantPartyId = contactOfJob(job);
  const tenancy = (await liveTenanciesOf(scope, tenantPartyId)).find((t) => t.propertyId === job.propertyId);
  if (!tenancy || [tenantPartyId, job.customerPartyId].includes(tenancy.landlordPartyId)) return false;
  if (job.tenantPartyId && (await repairLandlordStands(scope, job.id))) return false;
  const [landlord] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, tenancy.landlordPartyId)));
  if (!landlord || landlord.erasedAt) return false;
  const [priced] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, job.id),
        isNotNull(quoteVersions.approvedAt),
      ),
    )
    .limit(1);
  if (priced || !(await hasWrittenOrRung(scope, tenantPartyId))) return false;
  await scope.tx.update(jobs).set({ customerPartyId: tenancy.landlordPartyId, tenantPartyId }).where(mine);
  await appendEvent(scope, {
    type: 'job.handed_to_landlord',
    actor: input.by,
    subjectId: job.id,
    payload: { landlordPartyId: tenancy.landlordPartyId, tenantPartyId, propertyId: job.propertyId },
    // A repair can go back to a tenancy it left, so each hand-over is its own event.
    idempotencyKey: `job.handed_to_landlord:${job.id}:${tenancy.tenancyId}:${(input.at ?? new Date()).toISOString()}`,
    jobId: job.id,
    ...(input.at ? { occurredAt: input.at } : {}),
  });
  return true;
}

/**
 * An unpriced repair handed to a landlord whose home was then corrected to a full address the tenant
 * does not rent is their own work: the requester is its customer again (rule K9). A priced or paid
 * job keeps its payer; one whose home is unnamed is `homeUnproven`'s.
 */
export async function returnRepairToRequester(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
): Promise<boolean> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  const [job] = await scope.tx.select().from(jobs).where(mine).for('no key update');
  if (!job || job.closedAt || !job.tenantPartyId || !job.propertyId || !UNPAID_STAGES.includes(job.stage))
    return false;
  if ((await liveTenanciesOf(scope, job.tenantPartyId)).some((t) => t.propertyId === job.propertyId))
    return false;
  const [home] = await scope.tx
    .select({ address: properties.address })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, job.propertyId)));
  if (!home || !Object.keys(home.address as object).length) return false;
  // Only a different confirmed home is a correction: a tenancy that has ended at the same home leaves
  // the repair with its landlord, and delivery's own refusal for a former tenant stands.
  const [handover] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, job.id),
        eq(events.type, 'job.handed_to_landlord'),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  if (!handover || (handover.payload as { propertyId?: string }).propertyId === job.propertyId) return false;
  const [priced] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, job.id),
        isNotNull(quoteVersions.approvedAt),
      ),
    )
    .limit(1);
  if (priced) return false;
  await scope.tx.update(jobs).set({ customerPartyId: job.tenantPartyId, tenantPartyId: null }).where(mine);
  await appendEvent(scope, {
    type: 'job.returned_to_requester',
    actor: input.by,
    subjectId: job.id,
    payload: {
      requesterPartyId: job.tenantPartyId,
      formerPayerPartyId: job.customerPartyId,
      propertyId: job.propertyId,
    },
    // A repair can be handed over and corrected back more than once, so each return is its own event.
    idempotencyKey: `job.returned_to_requester:${job.id}:${job.propertyId}:${job.customerPartyId}:${new Date().toISOString()}`,
    jobId: job.id,
  });
  return true;
}

/**
 * Whether the job's payer cannot yet be told: its customer rents more than one home and the job sits at
 * none of them, on an address that is only a postcode so far. A full address elsewhere is proven (the
 * customer commissioning work of their own), and a handed-over repair has its payer.
 */
export async function homeUnproven(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt) return false;
  // A handed-over repair is the tenant's home still: a correction to an unnamed one asks again.
  const rented = await liveTenanciesOf(scope, contactOfJob(job));
  if (rented.length < 2 || rented.some((tenancy) => tenancy.propertyId === job.propertyId)) return false;
  const [home] = job.propertyId
    ? await scope.tx
        .select({ address: properties.address })
        .from(properties)
        .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, job.propertyId)))
    : [];
  return !home || !Object.keys(home.address as object).length;
}

/** `homeUnproven` for a job marked as tree work: a price waits until they have named the home. */
export async function treeHomeUnproven(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ scope: jobs.scope })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return (
    (job?.scope as Record<string, unknown> | undefined)?.['treeWork'] === true && homeUnproven(scope, jobId)
  );
}

export interface HomeRepair {
  jobId: string;
  propertyId: string;
  title: string;
  stage: JobStage;
  open: boolean;
  reportedAt: Date;
}

const ENDED: readonly JobStage[] = ['done', 'closed', 'cancelled', 'not_serviceable'];

/**
 * The repairs on record at a landlord's homes: jobs there asked for by that landlord, the home's
 * owner, or somebody who has lived in it as their tenant. A job somebody else once had at the same
 * address, before it was this landlord's, is not theirs to see.
 */
export async function repairsAtHomes(scope: BusinessScope, landlordId: string): Promise<HomeRepair[]> {
  const landlord = await requireLandlord(scope, landlordId);
  const homes = await homesOf(scope, landlord.partyId);
  if (!homes.length) return [];
  const lived = await scope.tx
    .select({ propertyId: tenancies.propertyId, partyId: tenancies.tenantPartyId })
    .from(tenancies)
    .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.landlordId, landlordId)));
  const theirs = new Set([
    ...lived.map((t) => `${t.propertyId}:${t.partyId}`),
    ...homes.flatMap((home) =>
      [landlord.partyId, home.ownerPartyId].map((party) => `${home.propertyId}:${party}`),
    ),
  ]);
  const rows = await scope.tx
    .select({
      jobId: jobs.id,
      propertyId: jobs.propertyId,
      customerPartyId: jobs.customerPartyId,
      title: objectives.title,
      stage: jobs.stage,
      reportedAt: jobs.createdAt,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(
          jobs.propertyId,
          homes.map((home) => home.propertyId),
        ),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  return rows
    .filter((row) => theirs.has(`${row.propertyId}:${row.customerPartyId}`))
    .map(({ customerPartyId: _, ...row }) => ({
      ...row,
      propertyId: row.propertyId!,
      open: !ENDED.includes(row.stage),
    }));
}

export async function noteLandlord(
  scope: BusinessScope,
  input: { landlordId: string; text: string; spoke: boolean; by: Actor; at?: Date },
): Promise<string> {
  const landlord = await requireLandlord(scope, input.landlordId);
  const noteId = randomUUID();
  await scope.tx.insert(landlordNotes).values({
    id: noteId,
    businessId: scope.businessId,
    landlordId: landlord.id,
    body: input.text,
    spoke: input.spoke,
    notedBy: input.by,
    ...(input.at ? { notedAt: input.at } : {}),
  });
  await appendEvent(scope, {
    type: 'landlord.noted',
    actor: input.by,
    subjectId: noteId,
    payload: { landlordId: landlord.id, spoke: input.spoke },
    idempotencyKey: `landlord.noted:${noteId}`,
    partyId: landlord.partyId,
  });
  return noteId;
}

/** A new private link for the landlord. The one before it stops opening. */
export async function issueLandlordLink(
  scope: BusinessScope,
  input: { landlordId: string; by: Actor; now?: Date },
): Promise<{ token: string; expiresAt: Date; partyId: string }> {
  const landlord = await requireLandlord(scope, input.landlordId);
  const token = newInvitationToken(scope.businessId);
  const expiresAt = new Date((input.now ?? new Date()).getTime() + LANDLORD_LINK_DAYS * 86_400_000);
  const linkTokenHash = hashLinkToken(token);
  await scope.tx
    .update(landlords)
    .set({ linkTokenHash, linkExpiresAt: expiresAt })
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.id, landlord.id)));
  await appendEvent(scope, {
    type: 'landlord.link_issued',
    actor: input.by,
    subjectId: landlord.id,
    payload: {},
    idempotencyKey: `landlord.link_issued:${linkTokenHash}`,
    partyId: landlord.partyId,
  });
  return { token, expiresAt, partyId: landlord.partyId };
}

/** The landlord's live link stops opening. Nothing is recorded when they have none. */
export async function revokeLandlordLink(
  scope: BusinessScope,
  input: { landlordId: string; by: Actor },
): Promise<void> {
  const [row] = await scope.tx
    .update(landlords)
    .set({ linkTokenHash: null, linkExpiresAt: null })
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        eq(landlords.id, input.landlordId),
        isNotNull(landlords.linkTokenHash),
      ),
    )
    .returning({ id: landlords.id });
  if (!row) return;
  await appendEvent(scope, {
    type: 'landlord.link_revoked',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `landlord.link_revoked:${row.id}:${randomUUID()}`,
  });
}

/** The business a link says it belongs to, or null when it is not a link's token. Proves nothing by itself. */
export const businessOfLandlordLink = businessOfInvitationToken;

/**
 * A fresh link, unless one was made within `minAgeMs`: then null, and the one before still opens.
 * The landlord's row is held while it is read, so two askers get one link between them.
 */
export async function issueLandlordLinkUnlessRecent(
  scope: BusinessScope,
  input: { landlordId: string; by: Actor; now: Date; minAgeMs: number },
) {
  const [row] = await scope.tx
    .select({ expiresAt: landlords.linkExpiresAt })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.id, input.landlordId)))
    .for('update');
  const issuedAt = row?.expiresAt ? row.expiresAt.getTime() - LANDLORD_LINK_DAYS * 86_400_000 : null;
  if (issuedAt !== null && input.now.getTime() - issuedAt < input.minAgeMs) return null;
  return issueLandlordLink(scope, input);
}

/** The landlord who has this number, or null. Reads only: it makes nobody. */
export async function landlordWithPhone(scope: BusinessScope, phone: string) {
  const value = parsePhone(phone);
  const held = value ? await findPartyByAddress(scope, { kind: 'phone_e164', value }) : null;
  if (!held) return null;
  const [row] = await scope.tx
    .select({ landlordId: landlords.id, partyId: landlords.partyId })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, held.partyId)));
  return row ?? null;
}

/**
 * Who a live link signs in: its landlord, with the landlord role's rights and no other role they may
 * hold. Null for a link replaced, run out or never made, and for one whose landlord no longer holds
 * the role.
 */
export async function landlordLinkPrincipal(
  scope: BusinessScope,
  token: string,
  now: Date,
): Promise<{ principal: Principal; expiresAt: Date } | null> {
  const landlord = await landlordOfLink(scope, token, now);
  if (!landlord) return null;
  const held = await loadPrincipal(scope, landlord.partyId);
  const roles = held?.roles.filter((role) => role === 'landlord') ?? [];
  return held && roles.length ? { principal: { ...held, roles }, expiresAt: landlord.linkExpiresAt! } : null;
}

/** The landlord a live link opens for, or null for one replaced, run out or never made. */
export async function landlordOfLink(scope: BusinessScope, token: string, now: Date = new Date()) {
  const [row] = await scope.tx
    .select()
    .from(landlords)
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        or(
          eq(landlords.linkTokenHash, hashLinkToken(token)),
          // A browser confirmed on WhatsApp, for as long as the link it was confirmed with.
          and(
            eq(landlords.browserHash, hashLinkToken(token)),
            eq(landlords.browserLinkHash, landlords.linkTokenHash),
          ),
        ),
      ),
    );
  return row?.linkExpiresAt && row.linkExpiresAt > now ? row : null;
}
