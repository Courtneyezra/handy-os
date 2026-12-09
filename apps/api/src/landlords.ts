/**
 * Ben's commands over his landlords, and the writes behind a landlord's own link. Each is the one
 * path in @handy-os/identity (`./homes`) in a business transaction of its own; the link's text
 * leaves through the one outbound gate after its transaction has committed.
 */
import {
  type AddHomeListRequest,
  type AddHomeRequest,
  type AddItemRequest,
  type SetPlaceRequest,
  type AddLandlordRequest,
  type AddPaperRequest,
  type LandlordBookVisitRequest,
  type LandlordLinkRequest,
  type LandlordNoteRequest,
  type NewTenant,
  partyActor,
  type Actor,
  type HomeListView,
  type LandlordInviteView,
  type LandlordLinkView,
  type PartySource,
  type PreparedItemPhotoView,
  type PrepareItemPhotoRequest,
  type PreparedPaperView,
  type PreparePaperRequest,
  type StagingAllowlist,
} from '@handy-os/contracts';
import { landlordFormUrl, sendLandlordInvitation, sendLandlordLink, type Providers } from '@handy-os/comms';
import { withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { parseHomeList } from '@handy-os/domain';
import {
  addHome,
  addLandlord,
  addTenant,
  endTenancy,
  inviteLogin,
  issueLandlordLink,
  landlordById,
  LandlordNotFoundError,
  LandlordRefusedError,
  loginStates,
  noteLandlord,
  revokeLoginsOf,
  type Principal,
} from '@handy-os/identity';
import {
  addHomeItem,
  addPaper,
  prepareItemPhoto,
  preparePaper,
  removeHomeItem,
  setHomePlace,
  type ObjectStore,
} from '@handy-os/orchestration';
import {
  bookHomeVisit,
  HomeVisitNotFoundError,
  homeVisitById,
  homeVisitPaidFor,
  HomeVisitRefused,
  planHomeVisits,
} from '@handy-os/scheduling';

export interface LandlordDeps {
  /** What the link's text is sent through. Absent, a link is made and reported not sent. */
  providers?: Providers;
  /** The app's origin, when the business has no `app.public_origin` setting. */
  publicSiteOrigin?: string;
  /** Staging: only these test numbers may be given to anyone. */
  stagingAllowlist?: StagingAllowlist;
  /** The landlord agreement in force, where it is not the one in `@handy-os/contracts`: tests only. */
  agreement?: { version: number; approvedOn: string | null };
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

/** A home on a paid plan joins with its first visit waiting for a day. */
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
    if (visit.status === 'planned' && !(await homeVisitPaidFor(scope, visit)))
      throw new HomeVisitRefused('not_open');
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

/**
 * Ben invites a landlord to sign in to their own page. Unlike their form link, a sign-in lasts: it is
 * claimed once, and an invitation not yet accepted is withdrawn when a new one is made.
 */
export async function inviteLandlord(
  db: Database,
  principal: Principal,
  landlordId: string,
  deps: LandlordDeps,
): Promise<LandlordInviteView> {
  const now = deps.now?.() ?? new Date();
  const made = await withBusiness(db, principal, async (scope) => {
    const landlord = await landlordById(scope, landlordId);
    if (!landlord) throw new LandlordNotFoundError();
    const state = (await loginStates(scope, [landlord.partyId], now)).get(landlord.partyId);
    if (state?.state === 'signed_in') throw new LandlordRefusedError('already_signed_in');
    // With no address there is no link to send, so no invitation is made.
    if (!(await landlordFormUrl(scope, '', deps.publicSiteOrigin))) throw new NoLandlordFormAddressError();
    const by = partyActor(principal.partyId);
    await revokeLoginsOf(scope, { partyId: landlord.partyId, by, linked: false }, now);
    const invitation = await inviteLogin(scope, { partyId: landlord.partyId, provider: 'clerk', by }, now);
    return { ...invitation, partyId: landlord.partyId };
  });
  const sent = deps.providers
    ? await sendLandlordInvitation(db, principal, made, {
        providers: deps.providers,
        ...(deps.publicSiteOrigin ? { publicSiteOrigin: deps.publicSiteOrigin } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      })
    : false;
  return { sent, expiresAt: made.expiresAt.toISOString() };
}

export async function askPaper(
  db: Database,
  principal: Principal,
  landlordId: string,
  propertyId: string,
  request: PreparePaperRequest,
  store: ObjectStore,
  planOnly = false,
): Promise<PreparedPaperView> {
  const { documentId, url, headers } = await withBusiness(db, principal, (scope) =>
    preparePaper(
      scope,
      { ...request, landlordId, propertyId, by: partyActor(principal.partyId), planOnly },
      store,
    ),
  );
  return { documentId, url, headers };
}

export async function filePaper(
  db: Database,
  principal: Principal,
  landlordId: string,
  propertyId: string,
  request: AddPaperRequest,
  store: ObjectStore,
  deps: LandlordDeps,
  planOnly = false,
) {
  await withBusiness(db, principal, (scope) =>
    addPaper(
      scope,
      { ...request, landlordId, propertyId, by: partyActor(principal.partyId), planOnly },
      store,
      deps.now?.() ?? new Date(),
    ),
  );
  return { ok: true as const };
}

export async function askItemPhoto(
  db: Database,
  principal: Principal,
  landlordId: string,
  propertyId: string,
  request: PrepareItemPhotoRequest,
  store: ObjectStore,
): Promise<PreparedItemPhotoView> {
  const { documentId, url, headers } = await withBusiness(db, principal, (scope) =>
    prepareItemPhoto(scope, { ...request, landlordId, propertyId, by: partyActor(principal.partyId) }, store),
  );
  return { documentId, url, headers };
}

/** Ben's or the landlord's write to a home's file: `landlordId` is whose home it must be. */
export async function writeHomeFile(
  db: Database,
  principal: Principal,
  landlordId: string,
  propertyId: string,
  change:
    | { kind: 'place'; request: SetPlaceRequest }
    | { kind: 'add'; request: AddItemRequest }
    | { kind: 'remove'; itemId: string },
  deps: LandlordDeps,
  store: ObjectStore,
) {
  const by = partyActor(principal.partyId);
  const now = deps.now?.() ?? new Date();
  await withBusiness(db, principal, async (scope) => {
    if (change.kind === 'place')
      await setHomePlace(scope, { ...change.request, landlordId, propertyId, by }, now);
    else if (change.kind === 'add')
      await addHomeItem(scope, { ...change.request, landlordId, propertyId, by }, now, store);
    else await removeHomeItem(scope, { landlordId, propertyId, itemId: change.itemId, by }, now);
  });
  return { ok: true as const };
}
