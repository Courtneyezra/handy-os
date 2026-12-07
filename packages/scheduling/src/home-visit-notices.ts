/**
 * The texts about a home visit, each through the one outbound gate: every tenant's written notice of
 * the booked day, the landlord's confirmation of it, a tenant's word that it is off or running late,
 * and the report's link. A visit can be started only once each tenant's notice left a day ahead, so a notice counts
 * only when the provider took it.
 */
import {
  originOf,
  customerInputSequence,
  sendMessage,
  type GateDeps,
  type SendResult,
} from '@handy-os/comms';
import {
  greetingFirstName,
  HOME_VISIT_BOOKED_WORDS,
  HOME_VISIT_LATE_NO_FIT_WORDS,
  HOME_VISIT_LATE_WORDS,
  HOME_VISIT_NOTICE_WORDS,
  HOME_VISIT_OFF_WORDS,
  HOME_VISIT_REPORT_WORDS,
  HOME_WISH_DONE_WORDS,
  HOME_WISH_PLANNED_WORDS,
  systemActor,
  visitReportPath,
  type HomeVisitSlot,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { addressLine } from '@handy-os/identity';
import { and, asc, eq, gte, isNull } from 'drizzle-orm';
import { issueVisitReportLink } from './home-visit-report-link';
import { lockHomeVisit } from './home-visits';
import { arrivalWords, lateWords } from './notices';
import { SLOT_TIMES } from './slot-times';
import { ukDateWords, ukDay } from './uk-time';

const { homeIssues, homeVisits, landlords, parties, properties, tenancies } = schema;

const SENDER = 'system.home_visit';
const BY = systemActor('home_visit');

const filled = (words: string, values: readonly string[]) =>
  words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => values[Number(slot) - 1]!);

/** The hours a visit's half day runs, as a person reads them. */
export const visitHours = (slot: HomeVisitSlot): string =>
  `${SLOT_TIMES[slot].start} and ${SLOT_TIMES[slot].end}`;

/** A home as a text names it: its first line and postcode, short enough for the approved copy's slot. */
const homeName = (address: unknown, postcode: string | null) => addressLine(address, postcode).slice(0, 110);

async function text(
  db: Database,
  context: BusinessContext,
  deps: GateDeps,
  message: { toPartyId: string; words: string; values: string[]; key: string },
): Promise<SendResult> {
  const preparedThrough = await withBusiness(db, context, (scope) =>
    customerInputSequence(scope, message.toPartyId),
  );
  return sendMessage(
    db,
    context,
    {
      sender: SENDER,
      approver: BY,
      toPartyId: message.toPartyId,
      channel: 'sms',
      body: filled(message.words, message.values),
      preparedThrough,
      // One overtaken by the person's own message is tried again after it.
      idempotencyKey: `${message.key}:${preparedThrough}`,
    },
    deps,
  );
}

const first = (name: string | null) => greetingFirstName(name) || 'there';

/** The notices and confirmations still owed for visits booked from today on. */
async function owed(scope: BusinessScope, now: Date) {
  const visits = await scope.tx
    .select({
      visit: homeVisits,
      address: properties.address,
      postcode: properties.postcode,
      landlordPartyId: landlords.partyId,
      landlordName: parties.displayName,
    })
    .from(homeVisits)
    .innerJoin(
      properties,
      and(eq(properties.businessId, homeVisits.businessId), eq(properties.id, homeVisits.propertyId)),
    )
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, homeVisits.businessId), eq(landlords.id, homeVisits.landlordId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)))
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.status, 'booked'),
        gte(homeVisits.day, ukDay(now)),
      ),
    )
    .orderBy(asc(homeVisits.day), asc(homeVisits.id));
  const out = [];
  for (const row of visits) {
    const living = await scope.tx
      .select({
        tenancyId: tenancies.id,
        partyId: tenancies.tenantPartyId,
        givenName: tenancies.givenName,
      })
      .from(tenancies)
      .where(
        and(
          eq(tenancies.businessId, scope.businessId),
          eq(tenancies.propertyId, row.visit.propertyId),
          isNull(tenancies.endedAt),
          isNull(tenancies.redactedAt),
        ),
      )
      .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
    const told = new Set(row.visit.notices.map((notice) => notice.tenancyId));
    out.push({ ...row, untold: living.filter((tenancy) => !told.has(tenancy.tenancyId)) });
  }
  return out;
}

/** Send every notice and confirmation still owed. A refused one is tried again only once things change. */
export async function sendHomeVisitNotices(
  db: Database,
  context: BusinessContext,
  deps: GateDeps,
): Promise<number> {
  const clock = deps.now ?? (() => new Date());
  const waiting = await withBusiness(db, context, (scope) => owed(scope, clock()));
  let sent = 0;
  for (const { visit, untold, ...home } of waiting) {
    const where = homeName(home.address, home.postcode);
    const when = [ukDateWords(visit.day!), visitHours(visit.slot!)];
    const booking = `${visit.id}:${visit.bookingNo}`;
    for (const tenancy of untold) {
      const result = await text(db, context, deps, {
        toPartyId: tenancy.partyId,
        words: HOME_VISIT_NOTICE_WORDS,
        values: [first(tenancy.givenName), where, ...when],
        key: `home_visit_notice:${booking}:${tenancy.tenancyId}`,
      });
      if (result.outcome !== 'sent') continue;
      await withBusiness(db, context, async (scope) => {
        const held = await lockHomeVisit(scope, visit.id);
        // Moved while the text was going: it spoke of the old day.
        if (held.bookingNo !== visit.bookingNo || held.status !== 'booked') return;
        if (held.notices.some((notice) => notice.tenancyId === tenancy.tenancyId)) return;
        await scope.tx
          .update(homeVisits)
          .set({
            notices: [...held.notices, { tenancyId: tenancy.tenancyId, sentAt: clock().toISOString() }],
          })
          .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visit.id)));
        await appendEvent(scope, {
          type: 'home_visit.tenant_told',
          actor: BY,
          subjectId: visit.id,
          payload: { tenancyId: tenancy.tenancyId, bookingNo: visit.bookingNo },
          idempotencyKey: `home_visit.tenant_told:${booking}:${tenancy.tenancyId}`,
          partyId: tenancy.partyId,
        });
      });
      sent++;
    }
    if (visit.landlordToldAt) continue;
    const result = await text(db, context, deps, {
      toPartyId: home.landlordPartyId,
      words: HOME_VISIT_BOOKED_WORDS,
      values: [first(home.landlordName), where, ...when],
      key: `home_visit_booked:${booking}`,
    });
    if (result.outcome !== 'sent') continue;
    await withBusiness(db, context, async (scope) => {
      const held = await lockHomeVisit(scope, visit.id);
      if (held.bookingNo !== visit.bookingNo || held.status !== 'booked' || held.landlordToldAt) return;
      await scope.tx
        .update(homeVisits)
        .set({ landlordToldAt: clock() })
        .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visit.id)));
      await appendEvent(scope, {
        type: 'home_visit.landlord_told',
        actor: BY,
        subjectId: visit.id,
        payload: { bookingNo: visit.bookingNo },
        idempotencyKey: `home_visit.landlord_told:${booking}`,
      });
    });
    sent++;
  }
  return sent;
}

/** Tell one tenant the day they had notice of is off. Throws when it has not left, so it is retried. */
export async function sendHomeVisitCalledOff(
  db: Database,
  context: BusinessContext,
  input: { visitId: string; tenancyId: string; day: string; bookingNo: number },
  deps: GateDeps,
): Promise<'sent' | 'skipped'> {
  const found = await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select({
        partyId: tenancies.tenantPartyId,
        givenName: tenancies.givenName,
        redactedAt: tenancies.redactedAt,
        address: properties.address,
        postcode: properties.postcode,
      })
      .from(tenancies)
      .innerJoin(
        properties,
        and(eq(properties.businessId, tenancies.businessId), eq(properties.id, tenancies.propertyId)),
      )
      .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.id, input.tenancyId)));
    return row ?? null;
  });
  const now = (deps.now ?? (() => new Date()))();
  if (!found || found.redactedAt || input.day < ukDay(now)) return 'skipped';
  const result = await text(db, context, deps, {
    toPartyId: found.partyId,
    words: HOME_VISIT_OFF_WORDS,
    values: [first(found.givenName), homeName(found.address, found.postcode), ukDateWords(input.day)],
    key: `home_visit_off:${input.visitId}:${input.bookingNo}:${input.tenancyId}`,
  });
  if (result.outcome !== 'sent') throw new Error(`the tenant has not been told the visit is off`);
  return 'sent';
}

/**
 * Tell the tenant who asked for a wish that their landlord put it on the next visit, or that it was
 * done. Throws when the text has not left, so it is tried again; skipped when the tenant has left, was
 * erased, or the wish is no longer in the state the text speaks of.
 */
export async function sendHomeWishNotice(
  db: Database,
  context: BusinessContext,
  input: { issueId: string; what: 'planned' | 'done' },
  deps: GateDeps,
): Promise<'sent' | 'skipped'> {
  const found = await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select({ issue: homeIssues, givenName: tenancies.givenName, redactedAt: tenancies.redactedAt })
      .from(homeIssues)
      .innerJoin(
        tenancies,
        and(
          eq(tenancies.businessId, homeIssues.businessId),
          eq(tenancies.propertyId, homeIssues.propertyId),
          eq(tenancies.tenantPartyId, homeIssues.tenantPartyId),
          isNull(tenancies.endedAt),
        ),
      )
      .where(and(eq(homeIssues.businessId, scope.businessId), eq(homeIssues.id, input.issueId)));
    return row ?? null;
  });
  const wanted = input.what === 'planned' ? 'next_visit' : 'done';
  if (!found || found.redactedAt || found.issue.redactedAt || found.issue.status !== wanted) return 'skipped';
  const result = await text(db, context, deps, {
    toPartyId: found.issue.tenantPartyId!,
    words: input.what === 'planned' ? HOME_WISH_PLANNED_WORDS : HOME_WISH_DONE_WORDS,
    values: [first(found.givenName), found.issue.title],
    key: `home_wish_notice:${input.what}:${input.issueId}`,
  });
  if (result.outcome !== 'sent') throw new Error('the tenant has not been told about their request');
  return 'sent';
}

/** Tell one tenant of a visit today how late he is running, and when to expect him if it still fits. */
export function sendHomeVisitLate(
  db: Database,
  context: BusinessContext,
  late: {
    toPartyId: string;
    givenName: string | null;
    handymanName: string;
    slot: HomeVisitSlot;
    lateMinutes: number;
    shiftMinutes: number;
    fits: boolean;
    key: string;
  },
  deps: GateDeps,
): Promise<SendResult> {
  return text(db, context, deps, {
    toPartyId: late.toPartyId,
    words: late.fits ? HOME_VISIT_LATE_WORDS : HOME_VISIT_LATE_NO_FIT_WORDS,
    values: [
      first(late.givenName),
      late.handymanName,
      lateWords(late.lateMinutes),
      arrivalWords(late.slot, late.shiftMinutes),
    ],
    key: late.key,
  });
}

/**
 * Text the landlord a finished visit's report, once. A new link is made for each try, since only its
 * hash is kept. Throws when the text has not left, so it is retried.
 */
export async function sendHomeVisitReport(
  db: Database,
  context: BusinessContext,
  input: { visitId: string; attempt: number },
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<'sent' | 'skipped'> {
  const now = (deps.now ?? (() => new Date()))();
  const prepared = await withBusiness(db, context, async (scope) => {
    const visit = await lockHomeVisit(scope, input.visitId);
    if (visit.status !== 'done' || visit.reportSentAt) return null;
    const [home] = await scope.tx
      .select({
        partyId: landlords.partyId,
        name: parties.displayName,
        erasedAt: parties.erasedAt,
        address: properties.address,
        postcode: properties.postcode,
      })
      .from(landlords)
      .innerJoin(
        parties,
        and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)),
      )
      .innerJoin(
        properties,
        and(eq(properties.businessId, landlords.businessId), eq(properties.id, visit.propertyId)),
      )
      .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.id, visit.landlordId)));
    if (!home || home.erasedAt) return null;
    const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? null;
    if (!origin) throw new Error('no public address is known to link the report from');
    const link = await issueVisitReportLink(scope, { visitId: visit.id, by: BY }, now);
    return { ...home, url: `${origin}${visitReportPath(link.token)}` };
  });
  if (!prepared) return 'skipped';
  const result = await text(db, context, deps, {
    toPartyId: prepared.partyId,
    words: HOME_VISIT_REPORT_WORDS,
    values: [first(prepared.name), homeName(prepared.address, prepared.postcode), prepared.url],
    key: `home_visit_report:${input.visitId}:${input.attempt}`,
  });
  if (result.outcome !== 'sent') throw new Error('the report has not been texted to the landlord');
  await withBusiness(db, context, async (scope) => {
    await scope.tx
      .update(homeVisits)
      .set({ reportSentAt: now })
      .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, input.visitId)));
    await appendEvent(scope, {
      type: 'home_visit.report_sent',
      actor: BY,
      subjectId: input.visitId,
      payload: {},
      idempotencyKey: `home_visit.report_sent:${input.visitId}`,
      partyId: prepared.partyId,
    });
  });
  return 'sent';
}
