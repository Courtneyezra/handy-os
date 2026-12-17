/**
 * What the desk knows when a tenant writes in: that they rent, where, and what has been repaired
 * there before. Read from the record on every pass, so a tenant added or moved out since the last
 * one is seen at once.
 */
import { HOME_PLACE_KINDS, HOME_PLACE_WORDS, itemWords, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { addressLine, liveTenanciesOf, repairsAtHomes, type LiveTenancy } from '@handy-os/identity';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { customerVisibleFacts, recordFact, type CaseFile, type Party, type TenantHome } from './case-file';
import { hasQuotedOrInvoicedJob } from './database-store';
import { lastEventOn } from './enquiry-projection';
import type { ChannelKind, Role } from './identity';
import { recordRepairAtIntake } from './repair-record';

const HOUSEHOLD_ROLES: ReadonlySet<Role> = new Set<Role>([
  'tenant',
  'known_customer',
  'new_person',
  // A landlord can rent a home of their own too (./landlord-home.ts runs after this one).
  'landlord',
]);
const PROVING_CHANNELS: ReadonlySet<ChannelKind> = new Set<ChannelKind>(['whatsapp', 'sms', 'email']);
const PAST_REPAIRS_MAX = 8;
/** A furnished let's inventory can run to hundreds of lines; the desk is told the first of them. */
const INVENTORY_MAX = 30;
/** The `field` of the location fact a tenant's own home gives a conversation. */
export const TENANT_HOME_FIELD = 'tenancy.home';

/**
 * Anyone can type a tenant's number into the web form (answer 176), so a conversation names the home
 * only once the person has written or rung from their own number.
 */
const proven = (file: CaseFile, party: Party) =>
  party.channels.some((c) => PROVING_CHANNELS.has(c.kind) && !!c.lastInboundAt) ||
  file.turns.some((t) => t.channel === 'call' && t.direction === 'inbound');

/**
 * What the home's file holds, read as words. The home file is the landlord's and Ben's to write
 * (@handy-os/orchestration `homeFilesOf` reads it for their pages); the desk reads it here because
 * it already knows this person rents the home, which is what lets it say where the stopcock is.
 * Words erased under a request are left out.
 */
async function homeFileOf(scope: BusinessScope, propertyId: string): Promise<TenantHome['file']> {
  const { homeItems, homePlaces } = schema;
  const places = await scope.tx
    .select()
    .from(homePlaces)
    .where(
      and(
        eq(homePlaces.businessId, scope.businessId),
        eq(homePlaces.propertyId, propertyId),
        isNull(homePlaces.redactedAt),
      ),
    );
  const items = await scope.tx
    .select()
    .from(homeItems)
    .where(
      and(
        eq(homeItems.businessId, scope.businessId),
        eq(homeItems.propertyId, propertyId),
        isNull(homeItems.removedAt),
        isNull(homeItems.redactedAt),
      ),
    )
    .orderBy(asc(homeItems.createdAt), asc(homeItems.id));
  if (!places.length && !items.length) return undefined;
  return {
    places: places
      .toSorted((a, b) => HOME_PLACE_KINDS.indexOf(a.kind) - HOME_PLACE_KINDS.indexOf(b.kind))
      .map((place) => ({ thing: HOME_PLACE_WORDS[place.kind], where: place.location, note: place.note })),
    inventory: items.slice(0, INVENTORY_MAX).map(itemWords),
    inventoryTotal: items.length,
  };
}

async function homeOf(
  scope: BusinessScope,
  tenancy: LiveTenancy,
  partyId: string,
  jobId: string | null,
): Promise<TenantHome> {
  const repairs = (await repairsAtHomes(scope, tenancy.landlordId))
    .filter(
      (repair) =>
        repair.propertyId === tenancy.propertyId &&
        repair.jobId !== jobId &&
        repair.title !== 'New enquiry' &&
        repair.stage !== 'cancelled' &&
        repair.stage !== 'not_serviceable',
    )
    .slice(0, PAST_REPAIRS_MAX);
  const { homeIssues } = schema;
  const sorted = await scope.tx
    .select({ issueId: homeIssues.id, title: homeIssues.title })
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.propertyId, tenancy.propertyId),
        eq(homeIssues.tenantPartyId, partyId),
        eq(homeIssues.kind, 'sorted'),
        eq(homeIssues.status, 'sorted'),
        isNull(homeIssues.redactedAt),
      ),
    )
    .orderBy(desc(homeIssues.createdAt), asc(homeIssues.id))
    .limit(PAST_REPAIRS_MAX);
  const file = await homeFileOf(scope, tenancy.propertyId);
  return {
    propertyId: tenancy.propertyId,
    address: addressLine(tenancy.address, tenancy.postcode),
    postcode: tenancy.postcode,
    ...(sorted.length ? { sorted } : {}),
    repairs: repairs.map((repair) => ({
      title: repair.title,
      reportedAt: repair.reportedAt.toISOString(),
      open: repair.open,
    })),
    ...(file ? { file } : {}),
  };
}

/**
 * The job is about this home until the conversation says otherwise: the home the person rents, or the
 * one they let (./let-home-work.ts).
 */
export async function placeAtHome(
  scope: BusinessScope,
  input: {
    jobId: string;
    partyId: string;
    propertyId: string;
    by: Actor;
    from?: 'let_home';
    verified?: boolean;
  },
): Promise<void> {
  const from = input.from ?? 'tenant_home';
  const { jobs, objectives } = schema;
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  // Not FOR UPDATE: that also refuses the share lock an event naming the job takes on it, and
  // a send settling on the job would close a deadlock.
  const [job] = await scope.tx.select().from(jobs).where(mine).for('no key update');
  if (!job || job.propertyId || job.customerPartyId !== input.partyId) return;
  if (!['enquiry', 'scoping', 'chat_scoping'].includes(job.stage)) return;
  // A job taken off a home can be put back on it, which is a new change and needs its own key.
  const after = await lastEventOn(scope, 'jobs', job.id);
  await scope.tx.update(jobs).set({ propertyId: input.propertyId }).where(mine);
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: input.by,
    subjectId: job.id,
    payload: { scopeVersion: job.scopeVersion },
    idempotencyKey: `job.enquiry_projected:${job.id}:${from}:${input.propertyId}:${after}`,
    jobId: job.id,
  });
  // Placed at a home they let, the work is a repair from here on, whoever holds the home later.
  if (from === 'let_home' && input.verified !== false) await recordRepairAtIntake(scope, job.id, input.by);
  const [objective] = await scope.tx
    .update(objectives)
    .set({ propertyId: input.propertyId })
    .where(
      and(
        eq(objectives.businessId, scope.businessId),
        eq(objectives.id, job.objectiveId),
        isNull(objectives.propertyId),
      ),
    )
    .returning({ id: objectives.id });
  if (objective)
    await appendEvent(scope, {
      type: 'objective.enquiry_projected',
      actor: input.by,
      subjectId: objective.id,
      payload: {},
      idempotencyKey: `objective.enquiry_projected:${objective.id}:${from}:${input.propertyId}:${after}`,
      jobId: job.id,
    });
}

/** Take a job that has no price yet off a home it turned out not to be at. */
export async function leaveHome(
  scope: BusinessScope,
  input: { jobId: string; propertyId: string; by: Actor },
): Promise<void> {
  const { jobs, objectives } = schema;
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  const [job] = await scope.tx.select().from(jobs).where(mine).for('no key update');
  if (!job || job.propertyId !== input.propertyId) return;
  // Keyed to this transition: a job put back on a home and taken off it again leaves it twice.
  const after = await lastEventOn(scope, 'jobs', job.id);
  await scope.tx.update(jobs).set({ propertyId: null }).where(mine);
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: input.by,
    subjectId: job.id,
    payload: { scopeVersion: job.scopeVersion },
    idempotencyKey: `job.enquiry_projected:${job.id}:left:${input.propertyId}:${after}`,
    jobId: job.id,
  });
  const [objective] = await scope.tx
    .update(objectives)
    .set({ propertyId: null })
    .where(
      and(
        eq(objectives.businessId, scope.businessId),
        eq(objectives.id, job.objectiveId),
        eq(objectives.propertyId, input.propertyId),
      ),
    )
    .returning({ id: objectives.id });
  if (objective)
    await appendEvent(scope, {
      type: 'objective.enquiry_projected',
      actor: input.by,
      subjectId: objective.id,
      payload: {},
      idempotencyKey: `objective.enquiry_projected:${objective.id}:left:${input.propertyId}:${after}`,
      jobId: job.id,
    });
}

/**
 * Bring a conversation in step with the person's tenancies: their role, the home or homes they rent,
 * and, where there is one home, where the job is. A person whose tenancy ended is an ordinary
 * customer again. Changes the file in place; true when it did, and the caller saves it.
 */
export async function noteTenantHome(
  scope: BusinessScope,
  held: { file: CaseFile; partyId: string; jobId: string | null },
  input: { by: Actor; now: Date },
): Promise<boolean> {
  const { file, partyId, jobId } = held;
  const party = file.parties.find((p) => p.personId === partyId);
  if (!party || !HOUSEHOLD_ROLES.has(party.role)) return false;
  const tenancies = await liveTenanciesOf(scope, partyId);
  if (!tenancies.length && party.role !== 'tenant' && !file.homes) return false;
  const before = JSON.stringify([party.role, file.homes ?? null]);
  if (tenancies.length) party.role = 'tenant';
  else if (party.role === 'tenant')
    party.role = (await hasQuotedOrInvoicedJob(scope, partyId)) ? 'known_customer' : 'new_person';
  const homes: TenantHome[] = [];
  if (proven(file, party))
    for (const tenancy of tenancies) homes.push(await homeOf(scope, tenancy, partyId, jobId));
  if (homes.length) file.homes = homes;
  else delete file.homes;
  let located = false;
  const [only] = homes;
  if (only && homes.length === 1) {
    if (only.postcode && !customerVisibleFacts(file).some((fact) => fact.key === 'location')) {
      const recorded = recordFact(
        file,
        {
          key: 'location',
          value: only.postcode,
          source: { kind: 'customer_record', customerId: partyId, field: TENANT_HOME_FIELD },
          by: input.by,
        },
        { now: () => input.now },
      );
      located = recorded.ok;
    }
    if (jobId) await placeAtHome(scope, { jobId, partyId, propertyId: only.propertyId, by: input.by });
  }
  return located || before !== JSON.stringify([party.role, file.homes ?? null]);
}

const STOPCOCK_PREFIX = 'Our file for your home has the stopcock at: "';
const STOPCOCK_SUFFIX = '".';

/**
 * The one sentence a water emergency gets after its fixed safety line when the tenant's own home file
 * holds a stopcock, quoting the file's words as they are. A tenant with two homes is told nothing here,
 * for the desk cannot tell which is flooding, and words a fixed line may not carry (a figure, an
 * address, a link, a long passage) leave the sentence out rather than the line. So does a turn that
 * came by a web form, which proves no number and whose reply the SMS gate holds to the fixed wording.
 * Only a sentence built
 * here carries no figure: callers compare against it and never judge its shape.
 */
export function stopcockSentence(homes: readonly TenantHome[] | undefined, channel: string): string | null {
  if (!PROVING_CHANNELS.has(channel as ChannelKind) || homes?.length !== 1) return null;
  const where = homes[0]!.file?.places.find((place) => place.thing === HOME_PLACE_WORDS.stopcock)?.where;
  if (!where || where.length > 120 || /[\d@\n]|https?:|www\./i.test(where) || where.includes('"'))
    return null;
  return `${STOPCOCK_PREFIX}${where}${STOPCOCK_SUFFIX}`;
}

/**
 * The same sentence for a reply sent where no case file is in hand: the tenancies of the person who
 * wrote, as a message from their own number proves them. A web form can name any number, so it proves nothing.
 */
export async function stopcockSentenceFor(
  scope: BusinessScope,
  input: { partyId: string; channel: string },
): Promise<string | null> {
  const tenancies = await liveTenanciesOf(scope, input.partyId);
  const homes: TenantHome[] = [];
  for (const tenancy of tenancies) homes.push(await homeOf(scope, tenancy, input.partyId, null));
  return stopcockSentence(homes, input.channel);
}
