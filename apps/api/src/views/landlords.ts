/**
 * Ben's landlords, and what a landlord's own link shows. Open repairs, the first finished one and
 * when Ben last spoke to them are read from the record each time; nothing here is kept twice.
 */
import type {
  DeskHomeVisits,
  LandlordFormView,
  LandlordRow,
  LandlordsView,
  LandlordView,
  OpenVisit,
} from '@handy-os/contracts';
import { tenantWelcomeReady } from '@handy-os/comms';
import { schema, type BusinessScope } from '@handy-os/db';
import { byNextCall, nextLandlordCall, type LandlordCall } from '@handy-os/domain';
import {
  addressLine,
  homesOf,
  landlordById,
  loginStates,
  phonesOfParties,
  repairsAtHomes,
  type HomeRepair,
} from '@handy-os/identity';
import { homeFilesOf, papersOfLandlord, type ObjectStore } from '@handy-os/orchestration';
import { photoSigner } from '../object-url';
import { unansweredLandlordSince } from '@handy-os/quoting';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { deskHomeVisits, landlordOpenVisit } from './home-visits';

const { bridgeCalls, businesses, jobCompletions, landlordNotes, landlords, parties, tenancies } = schema;

type Landlord = NonNullable<Awaited<ReturnType<typeof landlordById>>>;

async function namesOf(scope: BusinessScope, partyIds: readonly string[]): Promise<Map<string, string>> {
  if (!partyIds.length) return new Map();
  const rows = await scope.tx
    .select({ id: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, [...new Set(partyIds)])));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** When Ben last spoke to them: a note saying so, or a call through the business number that finished. */
async function lastSpokeTo(scope: BusinessScope, landlord: Landlord): Promise<Date | null> {
  const [note] = await scope.tx
    .select({ at: landlordNotes.notedAt })
    .from(landlordNotes)
    .where(
      and(
        eq(landlordNotes.businessId, scope.businessId),
        eq(landlordNotes.landlordId, landlord.id),
        eq(landlordNotes.spoke, true),
      ),
    )
    .orderBy(desc(landlordNotes.notedAt))
    .limit(1);
  const [call] = await scope.tx
    .select({ at: bridgeCalls.occurredAt })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.customerPartyId, landlord.partyId),
        eq(bridgeCalls.status, 'completed'),
      ),
    )
    .orderBy(desc(bridgeCalls.occurredAt))
    .limit(1);
  const times = [note?.at, call?.at].filter((at): at is Date => !!at);
  return times.length ? new Date(Math.max(...times.map((at) => at.getTime()))) : null;
}

async function firstRepairDone(scope: BusinessScope, repairs: readonly HomeRepair[]): Promise<Date | null> {
  const finished = repairs.filter((repair) => repair.stage === 'done' || repair.stage === 'closed');
  if (!finished.length) return null;
  const [first] = await scope.tx
    .select({ at: jobCompletions.completedAt })
    .from(jobCompletions)
    .where(
      and(
        eq(jobCompletions.businessId, scope.businessId),
        inArray(
          jobCompletions.jobId,
          finished.map((repair) => repair.jobId),
        ),
      ),
    )
    .orderBy(asc(jobCompletions.completedAt))
    .limit(1);
  return first?.at ?? null;
}

async function summary(scope: BusinessScope, landlord: Landlord, name: string, now: Date) {
  const homes = await homesOf(scope, landlord.partyId);
  const repairs = await repairsAtHomes(scope, landlord.id);
  const lastSpokeAt = await lastSpokeTo(scope, landlord);
  const call: LandlordCall = nextLandlordCall({
    joinedAt: landlord.createdAt,
    firstRepairDoneAt: await firstRepairDone(scope, repairs),
    lastSpokeAt,
    unansweredSince: await unansweredLandlordSince(scope, landlord.partyId, now),
  });
  const row: LandlordRow = {
    landlordId: landlord.id,
    name,
    kind: landlord.kind,
    homes: homes.length,
    openRepairs: repairs.filter((repair) => repair.open).length,
    lastSpokeAt: lastSpokeAt?.toISOString() ?? null,
    ring: { why: call.why, dueAt: call.dueAt.toISOString(), due: call.dueAt <= now },
  };
  return { row, call, homes, repairs };
}

export async function deskLandlords(scope: BusinessScope, now: Date): Promise<LandlordsView> {
  const held = (
    await scope.tx
      .select({ landlord: landlords })
      .from(landlords)
      .innerJoin(
        parties,
        and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)),
      )
      .where(and(eq(landlords.businessId, scope.businessId), isNull(parties.erasedAt)))
      .orderBy(asc(landlords.createdAt), asc(landlords.id))
  ).map((row) => row.landlord);
  const names = await namesOf(
    scope,
    held.map((landlord) => landlord.partyId),
  );
  const rows = [];
  for (const landlord of held) rows.push(await summary(scope, landlord, names.get(landlord.partyId)!, now));
  return { landlords: rows.sort((a, b) => byNextCall(a.call, b.call)).map((each) => each.row) };
}

async function tenanciesOf(scope: BusinessScope, landlordId: string) {
  return scope.tx
    .select()
    .from(tenancies)
    .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.landlordId, landlordId)))
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
}

export async function deskLandlord(
  scope: BusinessScope,
  landlordId: string,
  now: Date,
  store: ObjectStore,
  requestUrl: string,
): Promise<LandlordView | null> {
  const landlord = await landlordById(scope, landlordId);
  if (!landlord) return null;
  const lived = await tenanciesOf(scope, landlord.id);
  const names = await namesOf(scope, [landlord.partyId]);
  const { row, homes, repairs } = await summary(scope, landlord, names.get(landlord.partyId)!, now);
  const owners = await namesOf(
    scope,
    homes.flatMap((home) =>
      home.ownerPartyId && home.ownerPartyId !== landlord.partyId ? [home.ownerPartyId] : [],
    ),
  );
  const phones = await phonesOfParties(scope, [landlord.partyId, ...lived.map((t) => t.tenantPartyId)]);
  const addresses = new Map(homes.map((home) => [home.propertyId, addressLine(home.address, home.postcode)]));
  const notes = await scope.tx
    .select()
    .from(landlordNotes)
    .where(
      and(
        eq(landlordNotes.businessId, scope.businessId),
        eq(landlordNotes.landlordId, landlord.id),
        isNull(landlordNotes.redactedAt),
      ),
    )
    .orderBy(desc(landlordNotes.notedAt), desc(landlordNotes.id));
  const login = (await loginStates(scope, [landlord.partyId], now)).get(landlord.partyId);
  const papers = await papersOfLandlord(scope, landlord.id);
  const visits = new Map<string, DeskHomeVisits>();
  for (const home of homes)
    visits.set(home.propertyId, await deskHomeVisits(scope, landlord.id, home.propertyId, now));
  const files = await homeFilesOf(
    scope,
    homes.map((home) => home.propertyId),
    photoSigner(store, requestUrl),
  );
  return {
    ...row,
    mobile: phones.get(landlord.partyId) ?? null,
    joinedAt: landlord.createdAt.toISOString(),
    linkExpiresAt:
      landlord.linkExpiresAt && landlord.linkExpiresAt > now ? landlord.linkExpiresAt.toISOString() : null,
    welcomeReady: await tenantWelcomeReady(scope),
    signIn: { state: login?.state ?? 'none', expiresAt: login?.expiresAt?.toISOString() ?? null },
    homes: homes.map((home) => {
      const here = lived.filter((tenancy) => tenancy.propertyId === home.propertyId);
      return {
        propertyId: home.propertyId,
        address: addresses.get(home.propertyId)!,
        visits: visits.get(home.propertyId)!,
        file: files.get(home.propertyId)!,
        papers: papers
          .filter((paper) => paper.propertyId === home.propertyId)
          .map(({ paperId, kind, dueOn }) => ({ paperId, kind, dueOn })),
        ownerName: (home.ownerPartyId && owners.get(home.ownerPartyId)) || null,
        tenants: here
          .filter((tenancy) => !tenancy.endedAt)
          .map((tenancy) => ({
            tenancyId: tenancy.id,
            name: tenancy.givenName,
            mobile: phones.get(tenancy.tenantPartyId) ?? null,
            welcomedAt: tenancy.welcomedAt?.toISOString() ?? null,
          })),
        movedOut: here.flatMap((tenancy) =>
          tenancy.endedAt
            ? [{ tenancyId: tenancy.id, name: tenancy.givenName, endedAt: tenancy.endedAt.toISOString() }]
            : [],
        ),
      };
    }),
    repairs: repairs.map((repair) => ({
      jobId: repair.jobId,
      title: repair.title,
      address: addresses.get(repair.propertyId)!,
      stage: repair.stage,
      open: repair.open,
      reportedAt: repair.reportedAt.toISOString(),
    })),
    notes: notes.map((note) => ({
      noteId: note.id,
      text: note.body,
      spoke: note.spoke,
      at: note.notedAt.toISOString(),
    })),
  };
}

/** What the landlord's own link shows: their homes and who they or Ben said lives there. */
export async function landlordForm(
  scope: BusinessScope,
  landlord: Landlord,
  now: Date,
): Promise<LandlordFormView> {
  const homes = await homesOf(scope, landlord.partyId);
  const living = (await tenanciesOf(scope, landlord.id)).filter((tenancy) => !tenancy.endedAt);
  const names = await namesOf(scope, [
    landlord.partyId,
    ...homes.flatMap((home) => (home.ownerPartyId ? [home.ownerPartyId] : [])),
  ]);
  const phones = await phonesOfParties(
    scope,
    living.map((tenancy) => tenancy.tenantPartyId),
  );
  const [business] = await scope.tx
    .select({ name: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  const visits = new Map<string, OpenVisit | null>();
  for (const home of homes)
    visits.set(home.propertyId, await landlordOpenVisit(scope, landlord.id, home.propertyId, now));
  return {
    name: names.get(landlord.partyId)!,
    business: business!.name,
    kind: landlord.kind,
    homes: homes.map((home) => ({
      propertyId: home.propertyId,
      visit: visits.get(home.propertyId) ?? null,
      address: addressLine(home.address, home.postcode),
      ownerName:
        home.ownerPartyId && home.ownerPartyId !== landlord.partyId
          ? (names.get(home.ownerPartyId) ?? null)
          : null,
      tenants: living
        .filter((tenancy) => tenancy.propertyId === home.propertyId)
        .map((tenancy) => ({
          name: tenancy.givenName,
          mobileEnding: phones.get(tenancy.tenantPartyId)?.slice(-3) ?? null,
        })),
    })),
  };
}
