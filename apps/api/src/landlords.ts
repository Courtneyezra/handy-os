/**
 * Ben's commands over his landlords, and the writes behind a landlord's own link. Each is the one
 * path in @handy-os/identity (`./homes`) in a business transaction of its own; the link's text
 * leaves through the one outbound gate after its transaction has committed.
 */
import {
  type AddHomeListRequest,
  type AddHomeRequest,
  type AddLandlordRequest,
  type LandlordBookVisitRequest,
  type LandlordLinkRequest,
  type LandlordNoteRequest,
  type NewTenant,
  partyActor,
  type Actor,
  type HomeListView,
  type LandlordLinkView,
  type PartySource,
  type StagingAllowlist,
} from '@handy-os/contracts';
import { landlordFormUrl, sendLandlordLink, type Providers } from '@handy-os/comms';
import { withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { parseHomeList } from '@handy-os/domain';
import {
  addHome,
  addLandlord,
  addTenant,
  endTenancy,
  issueLandlordLink,
  LandlordRefusedError,
  noteLandlord,
  type Principal,
} from '@handy-os/identity';
import { bookHomeVisit, HomeVisitNotFoundError, homeVisitById, planHomeVisits } from '@handy-os/scheduling';

export interface LandlordDeps {
  /** What the link's text is sent through. Absent, a link is made and reported not sent. */
  providers?: Providers;
  /** The app's origin, when the business has no `app.public_origin` setting. */
  publicSiteOrigin?: string;
  /** Staging: only these test numbers may be given to anyone. */
  stagingAllowlist?: StagingAllowlist;
  now?: () => Date;
}

/** Who is writing to a landlord's record: Ben from the desk, or the landlord through their link. */
export interface LandlordWriter {
  context: BusinessContext;
  by: Actor;
  createdFrom: PartySource;
}

export const deskWriter = (principal: Principal): LandlordWriter => ({
  context: principal,
  by: partyActor(principal.partyId),
  createdFrom: 'staff',
});

const writing = (writer: LandlordWriter, deps: LandlordDeps) => ({
  by: writer.by,
  createdFrom: writer.createdFrom,
  ...(deps.now ? { at: deps.now() } : {}),
  ...(deps.stagingAllowlist ? { allowedPhones: deps.stagingAllowlist.phones } : {}),
});

export async function newLandlord(
  db: Database,
  writer: LandlordWriter,
  request: AddLandlordRequest,
  deps: LandlordDeps,
) {
  const { landlordId } = await withBusiness(db, writer.context, (scope) =>
    addLandlord(scope, {
      ...writing(writer, deps),
      name: request.name,
      phone: request.mobile,
      kind: request.kind,
    }),
  );
  return { landlordId };
}

const asTenants = (tenants: AddHomeRequest['tenants']) =>
  tenants.map((tenant) => ({ name: tenant.name, phone: tenant.mobile }));

/** A home joins with its first visit waiting for a day. */
const addHomeAndVisit = async (
  scope: BusinessScope,
  writer: LandlordWriter,
  deps: LandlordDeps,
  home: Parameters<typeof addHome>[1],
) => {
  const added = await addHome(scope, home);
  await planHomeVisits(scope, writer.by, deps.now?.() ?? new Date());
  return added;
};

export async function newHome(
  db: Database,
  writer: LandlordWriter,
  landlordId: string,
  request: AddHomeRequest,
  deps: LandlordDeps,
) {
  return withBusiness(db, writer.context, (scope) =>
    addHomeAndVisit(scope, writer, deps, {
      ...writing(writer, deps),
      landlordId,
      address: request.address,
      ownerName: request.ownerName,
      tenants: asTenants(request.tenants),
    }),
  );
}

/** Each line is its own transaction: one that is refused leaves the others saved. */
export async function newHomeList(
  db: Database,
  writer: LandlordWriter,
  landlordId: string,
  request: AddHomeListRequest,
  deps: LandlordDeps,
): Promise<HomeListView> {
  const view: HomeListView = { saved: 0, refused: [] };
  for (const line of parseHomeList(request.text)) {
    const { line: number, text } = line;
    if ('problem' in line) {
      view.refused.push({ line: number, text, why: line.problem });
      continue;
    }
    const { postcode, ...address } = line.address;
    try {
      await withBusiness(db, writer.context, (scope) =>
        addHomeAndVisit(scope, writer, deps, {
          ...writing(writer, deps),
          landlordId,
          address: [...Object.values(address), postcode].join(', '),
          ownerName: line.ownerName,
          tenants: line.tenants,
        }),
      );
      view.saved++;
    } catch (error) {
      if (!(error instanceof LandlordRefusedError)) throw error;
      view.refused.push({ line: number, text, why: error.refusal });
    }
  }
  return view;
}

export async function newTenant(
  db: Database,
  writer: LandlordWriter,
  landlordId: string,
  propertyId: string,
  request: NewTenant,
  deps: LandlordDeps,
) {
  await withBusiness(db, writer.context, (scope) =>
    addTenant(scope, {
      ...writing(writer, deps),
      landlordId,
      propertyId,
      name: request.name,
      phone: request.mobile,
    }),
  );
  return { ok: true as const };
}

export async function moveOut(db: Database, principal: Principal, tenancyId: string, deps: LandlordDeps) {
  await withBusiness(db, principal, (scope) =>
    endTenancy(scope, {
      tenancyId,
      by: partyActor(principal.partyId),
      ...(deps.now ? { at: deps.now() } : {}),
    }),
  );
  return { ok: true as const };
}

export async function newNote(
  db: Database,
  principal: Principal,
  landlordId: string,
  request: LandlordNoteRequest,
  deps: LandlordDeps,
) {
  await withBusiness(db, principal, (scope) =>
    noteLandlord(scope, {
      landlordId,
      text: request.text,
      spoke: request.spoke,
      by: partyActor(principal.partyId),
      ...(deps.now ? { at: deps.now() } : {}),
    }),
  );
  return { ok: true as const };
}

/** The landlord picks the day of one of their own homes' visits, from their link. */
export async function bookOwnVisit(
  db: Database,
  writer: LandlordWriter,
  landlordId: string,
  request: LandlordBookVisitRequest,
  deps: LandlordDeps,
) {
  await withBusiness(db, writer.context, async (scope) => {
    const visit = await homeVisitById(scope, request.visitId);
    if (visit?.landlordId !== landlordId) throw new HomeVisitNotFoundError();
    await bookHomeVisit(scope, { ...request, by: writer.by }, deps.now?.() ?? new Date());
  });
  return { ok: true as const };
}

/** There is no web address to build a link from. */
export class NoLandlordFormAddressError extends Error {
  constructor() {
    super('the app has no public address');
    this.name = 'NoLandlordFormAddressError';
  }
}

export async function newLink(
  db: Database,
  principal: Principal,
  landlordId: string,
  request: LandlordLinkRequest,
  deps: LandlordDeps,
): Promise<LandlordLinkView> {
  const made = await withBusiness(db, principal, async (scope) => {
    const link = await issueLandlordLink(scope, {
      landlordId,
      by: partyActor(principal.partyId),
      ...(deps.now ? { now: deps.now() } : {}),
    });
    const url = await landlordFormUrl(scope, link.token, deps.publicSiteOrigin);
    if (!url) throw new NoLandlordFormAddressError();
    return { ...link, url };
  });
  const view = { url: made.url, expiresAt: made.expiresAt.toISOString() };
  if (!request.send) return { ...view, sent: null };
  if (!deps.providers) return { ...view, sent: false };
  const result = await sendLandlordLink(
    db,
    principal,
    { partyId: made.partyId, url: made.url },
    { providers: deps.providers, ...(deps.now ? { now: deps.now } : {}) },
  );
  return { ...view, sent: result.outcome === 'sent' };
}
