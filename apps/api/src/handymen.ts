/**
 * Ben's commands over his handymen: add one, change his details, send his sign-in invitation, and
 * stop or restart his work. Each is the services' own paths composed, in one business transaction:
 * the party and his addresses (@handy-os/identity), the handyman's role (`assignRole`), his matching
 * profile (`setContractorProfile`), his rates (`setHandymanRateCard`), and his invitation
 * (`inviteLogin`). The invitation's message leaves through the one outbound gate after the
 * transaction has committed (`sendHandymanInvitation`), so a refused or failed send leaves the
 * invitation standing for Ben to send again.
 *
 * Stopping his work takes the handyman's role and his logins away: he cannot be offered work or sign
 * in, the one resolver gives his diary no capacity, and his masked number reaches the desk (#174's
 * leaver rule, `handymanOnLine`). His live jobs stay his until Ben gives them to someone else.
 */
import {
  POSTCODE_DISTRICT_POINTS,
  partyActor,
  type Actor,
  type AddHandymanRequest,
  type HandymanDetails,
  type HandymanPhotoUploadRequest,
  type HandymanInvitationView,
  type HandymanInviteChannel,
  type HandymanPictureSlot,
  type HandymanRefusal,
  type Role,
  type StagingAllowlist,
} from '@handy-os/contracts';
import { sendHandymanInvitation, type InvitationSendResult } from '@handy-os/comms';
import type { Providers } from '@handy-os/comms';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  addIdentifier,
  assignRole,
  confirmPartyName,
  createParty,
  findPartyByAddress,
  inviteLogin,
  loadPrincipal,
  lockStaff,
  parseEmail,
  parsePhone,
  replaceIdentifier,
  revokeLoginsOf,
  revokeRole,
  type Principal,
} from '@handy-os/identity';
import {
  confirmProfilePhoto,
  prepareProfilePhoto,
  setContractorProfile,
  type ObjectStore,
} from '@handy-os/orchestration';
import { setHandymanRateCard } from '@handy-os/quoting';
import { randomUUID } from 'node:crypto';
import { and, count, eq, isNull, notInArray } from 'drizzle-orm';

const HANDYMAN: Role = 'contractor';

/** A handyman's details were not saved, for one of `HANDYMAN_REFUSALS`. */
export class HandymanRefusedError extends Error {
  constructor(readonly refusal: HandymanRefusal) {
    super(`the handyman was not saved: ${refusal}`);
    this.name = 'HandymanRefusedError';
  }
}

/** The business holds no handyman by that id (none holds or held the role). */
export class HandymanNotFoundError extends Error {
  constructor() {
    super('no such handyman');
    this.name = 'HandymanNotFoundError';
  }
}

/** His work is stopped: restart it before inviting him. */
export class HandymanStoppedError extends Error {
  constructor() {
    super('his work is stopped');
    this.name = 'HandymanStoppedError';
  }
}

export interface HandymenDeps {
  /** What the invitation is sent through. Absent, an invitation is made and reported not sent. */
  providers?: Providers;
  /** The app's origin, when the business has no `app.public_origin` setting. */
  publicSiteOrigin?: string;
  /** Staging: only these test addresses may be given to anyone. */
  stagingAllowlist?: StagingAllowlist;
  now?: () => Date;
}

/** A UK postcode, or its district alone: "NG5 1AB" or "NG5". */
const POSTCODE = /^([A-Z]{1,2}[0-9][0-9A-Z]?)\s*([0-9][A-Z]{2})?$/;

interface Checked {
  name: string;
  phone: string;
  email: string | null;
  skills: string[];
  basePostcode: string;
  base: { latitude: number; longitude: number };
  radiusMiles: number;
  rates: HandymanDetails['rates'];
  /** Absent keeps his introduction; null clears it. */
  intro?: string | null;
}

/** The details as they are kept, or the refusal: one phone spelling, a canonical email, a placed base. */
function check(
  details: HandymanDetails,
  allow: StagingAllowlist | undefined,
  saved?: { basePostcode: string | null; baseLatitude: number | null; baseLongitude: number | null },
): Checked {
  const phone = parsePhone(details.mobile);
  if (!phone) throw new HandymanRefusedError('mobile_invalid');
  const typed = details.email?.trim() || null;
  const email = typed ? parseEmail(typed) : null;
  if (typed && !email) throw new HandymanRefusedError('email_invalid');
  if (allow && (!allow.phones.includes(phone) || (email !== null && !allow.emails.includes(email))))
    throw new HandymanRefusedError('not_allowed_in_staging');
  const postcode = POSTCODE.exec(details.basePostcode.trim().toUpperCase());
  if (!postcode) throw new HandymanRefusedError('base_unplaced');
  const [, district, inward] = postcode;
  const basePostcode = inward ? `${district} ${inward}` : district!;
  const savedPoint =
    saved?.basePostcode === basePostcode && saved.baseLatitude !== null && saved.baseLongitude !== null
      ? { latitude: saved.baseLatitude, longitude: saved.baseLongitude }
      : null;
  const base = details.basePoint ?? savedPoint ?? POSTCODE_DISTRICT_POINTS[district!] ?? null;
  if (!base) throw new HandymanRefusedError('base_unplaced');
  return {
    name: details.name.trim(),
    phone,
    email,
    skills: [...new Set(details.skills)],
    basePostcode,
    base: { latitude: base.latitude, longitude: base.longitude },
    radiusMiles: details.radiusMiles,
    rates: details.rates,
    ...(details.intro !== undefined ? { intro: details.intro?.trim() || null } : {}),
  };
}

/** Refuse an address another party of the business holds. */
async function ownAddresses(scope: BusinessScope, checked: Checked, partyId: string | null): Promise<void> {
  const phoneHolder = await findPartyByAddress(scope, { kind: 'phone_e164', value: checked.phone });
  if (phoneHolder && phoneHolder.partyId !== partyId) throw new HandymanRefusedError('mobile_taken');
  if (checked.email) {
    const emailHolder = await findPartyByAddress(scope, { kind: 'email', value: checked.email });
    if (emailHolder && emailHolder.partyId !== partyId) throw new HandymanRefusedError('email_taken');
  }
}

/** Whether the party holds, or once held, the handyman's role here; and whether he holds it now. */
async function handymanStanding(scope: BusinessScope, partyId: string): Promise<'active' | 'stopped' | null> {
  const rows = await scope.tx
    .select({ revokedAt: schema.roleAssignments.revokedAt })
    .from(schema.roleAssignments)
    .where(
      and(
        eq(schema.roleAssignments.businessId, scope.businessId),
        eq(schema.roleAssignments.partyId, partyId),
        eq(schema.roleAssignments.role, HANDYMAN),
      ),
    );
  if (!rows.length) return null;
  return rows.some((row) => row.revokedAt === null) ? 'active' : 'stopped';
}

async function writeProfile(
  scope: BusinessScope,
  partyId: string,
  checked: Checked,
  by: Actor,
): Promise<void> {
  const [held] = await scope.tx
    .select({
      accreditations: schema.contractorProfiles.accreditations,
      rating: schema.contractorProfiles.rating,
    })
    .from(schema.contractorProfiles)
    .where(
      and(
        eq(schema.contractorProfiles.businessId, scope.businessId),
        eq(schema.contractorProfiles.partyId, partyId),
      ),
    );
  await setContractorProfile(scope, {
    partyId,
    skills: checked.skills,
    // What Ben does not edit here stays as it was: accreditations and the business's rating.
    accreditations: held?.accreditations ?? [],
    rating: held?.rating ?? null,
    base: checked.base,
    basePostcode: checked.basePostcode,
    radiusMiles: checked.radiusMiles,
    ...(checked.intro !== undefined ? { intro: checked.intro } : {}),
    by,
  });
  if (checked.rates) await setHandymanRateCard(scope, { partyId, ...checked.rates, by });
}

interface MadeInvitation {
  partyId: string;
  loginId: string;
  token: string;
  expiresAt: Date;
  channel: HandymanInviteChannel;
}

/** Withdraw the invitations he has not accepted and make a new one. Inside the caller's transaction. */
async function freshInvitation(
  scope: BusinessScope,
  partyId: string,
  channel: HandymanInviteChannel,
  by: Principal,
  now: Date,
): Promise<MadeInvitation> {
  const actor = partyActor(by.partyId);
  await revokeLoginsOf(scope, { partyId, by: actor, linked: false, purpose: 'ordinary' }, now);
  const { loginId, token, expiresAt } = await inviteLogin(
    scope,
    { partyId, provider: 'clerk', by: actor },
    now,
  );
  return { partyId, loginId, token, expiresAt, channel };
}

const reasonOf = (result: InvitationSendResult): string | null =>
  result.outcome === 'sent'
    ? null
    : result.outcome === 'skipped' || result.outcome === 'refused'
      ? result.reason
      : result.outcome;

/** Send a made invitation, after its transaction has committed. */
async function deliver(
  db: Database,
  principal: Principal,
  made: MadeInvitation,
  deps: HandymenDeps,
): Promise<HandymanInvitationView> {
  const view = { partyId: made.partyId, channel: made.channel, expiresAt: made.expiresAt.toISOString() };
  if (!deps.providers) return { ...view, sent: false, reason: 'providers_unconfigured' };
  const result = await sendHandymanInvitation(db, principal, made, {
    providers: deps.providers,
    ...(deps.publicSiteOrigin ? { publicSiteOrigin: deps.publicSiteOrigin } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  return { ...view, sent: result.outcome === 'sent', reason: reasonOf(result) };
}

/** A new handyman: his party and addresses, the handyman's role, his profile and his rates. */
async function createHandyman(scope: BusinessScope, checked: Checked, by: Actor): Promise<string> {
  await ownAddresses(scope, checked, null);
  const partyId = await createParty(scope, { displayName: checked.name, createdFrom: 'staff', by });
  await addIdentifier(scope, {
    partyId,
    address: { kind: 'phone_e164', value: checked.phone },
    source: 'staff',
    by,
  });
  if (checked.email)
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'email', value: checked.email },
      source: 'staff',
      by,
    });
  await assignRole(scope, { partyId, role: HANDYMAN, by });
  await writeProfile(scope, partyId, checked, by);
  return partyId;
}

/**
 * The operator program adds a handyman as Ben's desk does, inside its own transaction, and is handed
 * his invitation's token to print as a link: nothing is sent to him. He is offered no work until he
 * sets his working days.
 */
export async function addHandymanForOperator(
  scope: BusinessScope,
  details: HandymanDetails,
  by: Actor,
  options: { stagingAllowlist?: StagingAllowlist; now?: Date } = {},
): Promise<{ partyId: string; token: string; expiresAt: Date }> {
  const now = options.now ?? new Date();
  const partyId = await createHandyman(scope, check(details, options.stagingAllowlist), by);
  const { token, expiresAt } = await inviteLogin(scope, { partyId, provider: 'clerk', by }, now);
  return { partyId, token, expiresAt };
}

/** Ben adds a handyman: his party and addresses, the handyman's role, his profile, his rates, and his invitation if asked. */
export async function addHandyman(
  db: Database,
  principal: Principal,
  request: AddHandymanRequest,
  deps: HandymenDeps,
): Promise<{ partyId: string; invitation: HandymanInvitationView | null }> {
  const checked = check(request, deps.stagingAllowlist);
  const now = deps.now?.() ?? new Date();
  const by = partyActor(principal.partyId);
  const made = await withBusiness(db, principal, async (scope) => {
    const partyId = await createHandyman(scope, checked, by);
    return {
      partyId,
      invitation: request.invite
        ? await freshInvitation(scope, partyId, request.invite, principal, now)
        : null,
    };
  });
  return {
    partyId: made.partyId,
    invitation: made.invitation ? await deliver(db, principal, made.invitation, deps) : null,
  };
}

/**
 * Ben changes a handyman's details. His mobile and email are replaced, never added beside the old
 * ones; an email once held is changed, not removed (an empty one keeps it). Rates once set are
 * changed, not removed (null keeps them).
 */
export async function editHandyman(
  db: Database,
  principal: Principal,
  partyId: string,
  details: HandymanDetails,
  deps: HandymenDeps,
): Promise<{ partyId: string; invitation: null }> {
  const by = partyActor(principal.partyId);
  await withBusiness(db, principal, async (scope) => {
    if (!(await handymanStanding(scope, partyId))) throw new HandymanNotFoundError();
    const [saved] = await scope.tx
      .select({
        basePostcode: schema.contractorProfiles.basePostcode,
        baseLatitude: schema.contractorProfiles.baseLatitude,
        baseLongitude: schema.contractorProfiles.baseLongitude,
      })
      .from(schema.contractorProfiles)
      .where(
        and(
          eq(schema.contractorProfiles.businessId, scope.businessId),
          eq(schema.contractorProfiles.partyId, partyId),
        ),
      );
    const checked = check(details, deps.stagingAllowlist, saved);
    await ownAddresses(scope, checked, partyId);
    await confirmPartyName(scope, {
      partyId,
      name: checked.name,
      by,
      idempotencyKey: `party.name_confirmed:${partyId}:${randomUUID()}`,
    });
    const phone = await replaceIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: checked.phone },
      source: 'staff',
      by,
    });
    const email = checked.email
      ? await replaceIdentifier(scope, {
          partyId,
          address: { kind: 'email', value: checked.email },
          source: 'staff',
          by,
        })
      : null;
    if (phone.changed || email?.changed)
      await revokeLoginsOf(
        scope,
        { partyId, by, linked: false, purpose: 'ordinary' },
        deps.now?.() ?? new Date(),
      );
    await writeProfile(scope, partyId, checked, by);
  });
  return { partyId, invitation: null };
}

/** Ben sends a handyman a new invitation, withdrawing any he has not accepted. */
export async function inviteHandyman(
  db: Database,
  principal: Principal,
  partyId: string,
  channel: HandymanInviteChannel,
  deps: HandymenDeps,
): Promise<HandymanInvitationView> {
  const now = deps.now?.() ?? new Date();
  const made = await withBusiness(db, principal, async (scope) => {
    const standing = await handymanStanding(scope, partyId);
    if (!standing) throw new HandymanNotFoundError();
    if (standing === 'stopped') throw new HandymanStoppedError();
    return freshInvitation(scope, partyId, channel, principal, now);
  });
  return deliver(db, principal, made, deps);
}

/** The jobs still with him: his live lead on a job not yet finished. */
async function liveJobsOf(scope: BusinessScope, partyId: string): Promise<number> {
  const { assignments, jobs } = schema;
  const [row] = await scope.tx
    .select({ n: count() })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
        isNull(jobs.closedAt),
        notInArray(jobs.stage, ['done', 'closed', 'cancelled', 'not_serviceable']),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Ben stops a handyman's work, or restarts it. Stopping revokes the handyman's role and, unless he
 * also holds another role here (he is staff too), every login of his. Restarting gives the role back;
 * he signs in again only with a new invitation.
 */
export async function setHandymanActive(
  db: Database,
  principal: Principal,
  partyId: string,
  active: boolean,
  deps: HandymenDeps,
): Promise<{ partyId: string; active: boolean; liveJobs: number }> {
  const now = deps.now?.() ?? new Date();
  const by = partyActor(principal.partyId);
  return withBusiness(db, principal, async (scope) => {
    // Whether he is still someone's last way in is read and acted on under the staff lock.
    await lockStaff(scope);
    if (!(await handymanStanding(scope, partyId))) throw new HandymanNotFoundError();
    if (active) await assignRole(scope, { partyId, role: HANDYMAN, by });
    else {
      await revokeRole(scope, { partyId, role: HANDYMAN, by });
      const left = await loadPrincipal(scope, partyId);
      if (!left?.roles.length)
        await revokeLoginsOf(scope, { partyId, by, linked: true, purpose: 'keep-staff-invitations' }, now);
    }
    return { partyId, active, liveJobs: await liveJobsOf(scope, partyId) };
  });
}

/**
 * Ben asks to upload a handyman's quote-page photo: a signed URL bound to the declared type, size and
 * sha256. The bytes go there, never through the API.
 */
export async function askHandymanPhoto(
  db: Database,
  principal: Principal,
  partyId: string,
  request: HandymanPhotoUploadRequest,
  store: ObjectStore,
): Promise<{ documentId: string; uploadUrl: string; headers: Record<string, string> }> {
  return withBusiness(db, principal, async (scope) => {
    if (!(await handymanStanding(scope, partyId))) throw new HandymanNotFoundError();
    // The slot is named again when the bytes are confirmed; the upload itself is the same for every slot.
    const prepared = await prepareProfilePhoto(
      scope,
      {
        partyId,
        contentType: request.contentType,
        byteLength: request.byteLength,
        sha256: request.sha256,
        by: partyActor(principal.partyId),
      },
      store,
    );
    return { documentId: prepared.documentId, uploadUrl: prepared.url, headers: prepared.headers };
  });
}

/** The picture's bytes are in the store: check them and make it his quote-page photo, or the scene named. */
export async function storeHandymanPhoto(
  db: Database,
  principal: Principal,
  partyId: string,
  documentId: string,
  store: ObjectStore,
  now: Date,
  slot: HandymanPictureSlot = 'photo',
): Promise<{ photoUrl: string | null }> {
  return withBusiness(db, principal, async (scope) => {
    if (!(await handymanStanding(scope, partyId))) throw new HandymanNotFoundError();
    return confirmProfilePhoto(
      scope,
      { partyId, documentId, slot, by: partyActor(principal.partyId) },
      store,
      now,
    );
  });
}
