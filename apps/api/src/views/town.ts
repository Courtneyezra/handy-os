/**
 * The desk's town read (Handy Street, phase 1): `GET /v1/desk/town`.
 *
 * It decides nothing. It reads each job that could be on the board today as its rows stand, the
 * handymen as van numbers, today's events for those jobs, and today's numbers. The picture, who has
 * earned a house and what is at risk, is worked out from this by the pure reducer in
 * @handy-os/domain, on the screen.
 *
 * With `since`, it reads only the events recorded after that cursor and the standing of the jobs
 * they touched. The rows are the truth and the events say what moved: a job the cursor read names is
 * read again whole, so the screen never has to work a standing out from an event's payload.
 *
 * What leaves here about a place or a person is a postcode district, a street's name with no number,
 * and a van number. Never a customer's name, a door or a full postcode, and never a handyman's name.
 *
 * The limits the reducer tests for "at risk" are the business's own, carried as moments: an offer's
 * expiry (set from `matching.offer_timeout_minutes` when it was made), the booked start of a visit,
 * the balance's due date (set by @handy-os/money when it was presented), and the desk's speed-to-lead
 * flag (`call.speed_to_lead_minutes`, read by `speedToLead`).
 */
import {
  isUuid,
  ROLES,
  roleGrants,
  TOWN_EVENT_TYPES,
  type DeskTownView,
  type TownEvent,
  type TownHandyman,
  type TownJob,
} from '@handy-os/contracts';
import { sendStatusesByKey } from '@handy-os/comms';
import { loadCurrentQuoteVersions, quoteLinksWereSent } from '@handy-os/quoting';
import { alias } from 'drizzle-orm/pg-core';
import { schema, type BusinessScope } from '@handy-os/db';
import { eventPayloadIds, readServiceArea } from '@handy-os/desk';
import { postcodeDistrict, streetNameOf } from '@handy-os/domain';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { addCalendarDays, londonDate, zonedInstant } from './london';
import { speedToLead } from './speed-to-lead';

const {
  assignments,
  bookings,
  contractorProfiles,
  conversations,
  events,
  exceptions,
  invoices,
  jobs,
  offers,
  parties,
  payments,
  properties,
  quotePriceLocks,
  roleAssignments,
  turns,
} = schema;

/** The most events one answer carries. A cursor further behind than this is answered with the whole town. */
export const TOWN_EVENTS_LIMIT = 2_000;

/** The stages a handyman is out on a job in, whatever the day. */
const WORKING_STAGES = ['in_progress', 'verifying'] as const;
/** The stages a job has left the board for good in. */
const OFF_THE_BOARD = ['cancelled', 'not_serviceable'] as const;

const isoDay = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** The UK day `now` is in, and its midnight. */
function londonDay(now: Date): { day: string; dayStart: Date } {
  const today = londonDate(now);
  return {
    day: isoDay(today.year, today.month, today.day),
    dayStart: zonedInstant(today.year, today.month, today.day, 0, 0),
  };
}

/** The start of the UK day after a date: the moment a balance due on it becomes overdue. */
function dayAfter(date: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const next = addCalendarDays(year, month, day, 1);
  return zonedInstant(next.year, next.month, next.day, 0, 0);
}

const cursorOf = (since: string | null | undefined): number | null =>
  since && /^\d{1,15}$/.test(since) ? Number(since) : null;

interface EventRow extends TownEvent {
  seq: number;
}

const quoteSendRecord = alias(events, 'town_quote_send');
const townEventFilter = (scope: BusinessScope) =>
  and(
    inArray(events.type, [...TOWN_EVENT_TYPES]),
    or(
      notInArray(events.type, ['turn.sent', 'turn.delivered']),
      exists(
        scope.tx
          .select({ id: quoteSendRecord.id })
          .from(quoteSendRecord)
          .where(
            and(
              eq(quoteSendRecord.businessId, events.businessId),
              eq(quoteSendRecord.subjectId, events.subjectId),
              eq(quoteSendRecord.type, 'turn.recorded'),
              sql`${quoteSendRecord.idempotencyKey} in (
          'turn.recorded:send:quote.link:' || (${quoteSendRecord.payload}->>'quoteVersionId'),
          'turn.recorded:send:quote.link:' || (${quoteSendRecord.payload}->>'quoteVersionId') || ':template',
          'turn.recorded:send:quote.link:' || (${quoteSendRecord.payload}->>'quoteVersionId') || ':email')`,
            ),
          ),
      ),
    ),
  );

async function townTurnJobs(scope: BusinessScope, dayStart: Date): Promise<Map<string, string>> {
  const rows = await scope.tx
    .selectDistinct({ turnId: turns.id, jobId: turns.jobId })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, ['turn.sent', 'turn.delivered']),
        townEventFilter(scope),
        gte(events.occurredAt, dayStart),
        eq(turns.direction, 'outbound'),
        isNotNull(turns.jobId),
      ),
    );
  return new Map(rows.flatMap((row) => (row.jobId ? [[row.turnId, row.jobId] as const] : [])));
}

const withTurnJob = (jobId: string | null, turnId: string | null, turnJobs: ReadonlyMap<string, string>) =>
  jobId ?? (turnId ? (turnJobs.get(turnId) ?? null) : null);

/** Today's town events, oldest first, each with the job it is about: the newest ones when there are too many. */
async function readEvents(
  scope: BusinessScope,
  dayStart: Date,
  turnJobs: ReadonlyMap<string, string>,
): Promise<{ rows: EventRow[]; clipped: boolean }> {
  const found = await scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      type: events.type,
      actor: events.actor,
      subject: events.subjectTable,
      subjectId: events.subjectId,
      jobId: events.jobId,
      at: events.occurredAt,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        townEventFilter(scope),
        // By type and time, which the record is indexed on. The cursor is applied to what comes back.
        gte(events.occurredAt, dayStart),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(TOWN_EVENTS_LIMIT + 1);
  const clipped = found.length > TOWN_EVENTS_LIMIT;
  const rows = found
    .slice(0, TOWN_EVENTS_LIMIT)
    .reverse()
    .flatMap((row): EventRow[] => {
      const named = (row.payload as { jobId?: unknown } | null)?.jobId;
      const jobId = withTurnJob(
        row.jobId ?? (row.subject === 'jobs' ? row.subjectId : typeof named === 'string' ? named : null),
        row.type === 'turn.sent' || row.type === 'turn.delivered' ? row.subjectId : null,
        turnJobs,
      );
      if (!jobId || !isUuid(jobId)) return [];
      return [
        {
          id: row.id,
          seq: row.seq,
          jobId,
          type: row.type,
          actor: row.actor,
          subject: row.subject,
          subjectId: row.subjectId,
          at: row.at.toISOString(),
          payload: eventPayloadIds(row.payload),
        },
      ];
    });
  return { rows, clipped };
}

interface TownEvidence {
  lastTownEventAt: string | null;
  finishedAt: string | null;
  paymentReceivedAt: string | null;
}

async function townTouches(
  scope: BusinessScope,
  dayStart: Date,
  turnJobs: ReadonlyMap<string, string>,
): Promise<Map<string, TownEvidence>> {
  const jobId = sql<string>`coalesce(${events.jobId}::text, case when ${events.subjectTable} = 'jobs' then ${events.subjectId}::text else ${events.payload}->>'jobId' end)`;
  const turnId = sql<
    string | null
  >`case when ${events.type} in ('turn.sent', 'turn.delivered') then ${events.subjectId}::text end`;
  const rows = await scope.tx
    .select({
      jobId,
      turnId,
      lastTownEventAt: sql<string>`max(${events.occurredAt})::text`,
      finishedAt: sql<
        string | null
      >`max(${events.occurredAt}) filter (where ${events.type} = 'job.completed' or (${events.type} = 'job.progress_reported' and ${events.payload}->>'step' = 'complete'))::text`,
      paymentReceivedAt: sql<
        string | null
      >`max(${events.occurredAt}) filter (where ${events.type} = 'payment.received')::text`,
    })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), townEventFilter(scope), gte(events.occurredAt, dayStart)),
    )
    .groupBy(jobId, turnId);
  const touches = new Map<string, TownEvidence>();
  for (const row of rows) {
    const id = withTurnJob(row.jobId, row.turnId, turnJobs);
    if (!id || !isUuid(id)) continue;
    const evidence = touches.get(id) ?? { lastTownEventAt: null, finishedAt: null, paymentReceivedAt: null };
    for (const key of ['lastTownEventAt', 'finishedAt', 'paymentReceivedAt'] as const) {
      const value = row[key];
      const at = value ? new Date(value).toISOString() : null;
      if (at && (!evidence[key] || at > evidence[key])) evidence[key] = at;
    }
    touches.set(id, evidence);
  }
  return touches;
}

/** The jobs that could be on the board today, apart from the ones today's events name. */
async function boardCandidates(
  scope: BusinessScope,
  day: string,
  now: Date,
  waiting: ReadonlySet<string>,
): Promise<Set<string>> {
  const ids = new Set<string>();
  const add = (rows: readonly { jobId: string | null }[]) => {
    for (const row of rows) if (row.jobId) ids.add(row.jobId);
  };
  add(
    await scope.tx
      .select({ jobId: exceptions.jobId })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          isNull(exceptions.resolvedAt),
          isNotNull(exceptions.jobId),
        ),
      ),
  );
  add(
    await scope.tx
      .select({ jobId: offers.jobId })
      .from(offers)
      .where(and(eq(offers.businessId, scope.businessId), isNull(offers.response))),
  );
  add(
    await scope.tx
      .select({ jobId: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.stage, [...WORKING_STAGES]))),
  );
  add(
    await scope.tx
      .select({ jobId: bookings.jobId })
      .from(bookings)
      .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
      .where(
        and(
          eq(bookings.businessId, scope.businessId),
          eq(bookings.status, 'confirmed'),
          isNull(bookings.changeOfBookingId),
          or(
            sql`${day} = any(${bookings.days})`,
            and(
              lt(bookings.startsAt, now),
              inArray(jobs.stage, ['scheduled', 'in_progress']),
              isNull(jobs.progressStep),
            ),
          ),
        ),
      ),
  );
  add(
    await scope.tx
      .select({ jobId: invoices.jobId })
      .from(invoices)
      .where(
        and(
          eq(invoices.businessId, scope.businessId),
          eq(invoices.status, 'open'),
          isNotNull(invoices.balancePresentedAt),
        ),
      ),
  );
  for (const jobId of waiting) ids.add(jobId);
  return ids;
}

/** The jobs whose enquiry has waited for a person past the business's speed-to-lead limit. */
async function waitingJobs(scope: BusinessScope, now: Date): Promise<Set<string>> {
  const overdue = (await speedToLead(scope, now)).filter((lead) => lead.overdue);
  if (!overdue.length) return new Set();
  const rows = await scope.tx
    .select({ jobId: conversations.jobId })
    .from(conversations)
    .where(
      and(
        eq(conversations.businessId, scope.businessId),
        inArray(
          conversations.id,
          overdue.map((lead) => lead.conversationId),
        ),
        isNotNull(conversations.jobId),
      ),
    );
  return new Set(rows.flatMap((row) => (row.jobId ? [row.jobId] : [])));
}

/** Each of these jobs as it stands, and the ones that are off the board or not this business's. */
async function standings(
  scope: BusinessScope,
  jobIds: readonly string[],
  waiting: ReadonlySet<string>,
): Promise<{ jobs: TownJob[]; gone: string[] }> {
  const ids = [...new Set(jobIds)];
  if (!ids.length) return { jobs: [], gone: [] };
  const mine = eq(jobs.businessId, scope.businessId);

  const rows = await scope.tx
    .select({
      id: jobs.id,
      stage: jobs.stage,
      progress: jobs.progressStep,
      postcode: properties.postcode,
      address: properties.address,
      redactedAt: properties.redactedAt,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(mine, inArray(jobs.id, ids)));

  const leads = await scope.tx
    .select({ jobId: assignments.jobId, handymanId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, ids),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const leadOf = new Map(leads.map((row) => [row.jobId, row.handymanId]));

  const places = await scope.tx
    .select({
      jobId: bookings.jobId,
      days: bookings.days,
      startsAt: bookings.startsAt,
      confirmedAt: bookings.confirmedAt,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        inArray(bookings.jobId, ids),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
      ),
    );
  const placeOf = new Map(places.map((row) => [row.jobId, row]));

  const open = await scope.tx
    .select({ jobId: offers.jobId, expiresAt: offers.expiresAt })
    .from(offers)
    .where(and(eq(offers.businessId, scope.businessId), inArray(offers.jobId, ids), isNull(offers.response)));
  const offerOf = new Map(open.map((row) => [row.jobId, row.expiresAt]));

  // How far the quote has got: a version exists, its link has gone to the customer, they have opened it.
  const versions = await loadCurrentQuoteVersions(scope, ids);
  const sent = await quoteLinksWereSent(
    scope,
    [...versions.values()].filter((version) => version.status === 'approved').map((version) => version.id),
  );
  const opened = sent.size
    ? await scope.tx
        .select({ versionId: quotePriceLocks.quoteVersionId })
        .from(quotePriceLocks)
        .where(
          and(
            eq(quotePriceLocks.businessId, scope.businessId),
            inArray(quotePriceLocks.quoteVersionId, [...sent]),
          ),
        )
    : [];
  const openedVersions = new Set(opened.map((row) => row.versionId));
  const quoteOf = (jobId: string): TownJob['quote'] => {
    const version = versions.get(jobId);
    if (!version) return 'none';
    if (!sent.has(version.id)) return 'drafted';
    return openedVersions.has(version.id) ? 'viewed' : 'sent';
  };

  const raised = await scope.tx
    .select({
      jobId: exceptions.jobId,
      id: exceptions.publicKey,
      kind: exceptions.kind,
      urgency: exceptions.urgency,
      since: exceptions.raisedAt,
    })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        inArray(exceptions.jobId, ids),
        isNull(exceptions.resolvedAt),
      ),
    )
    .orderBy(desc(exceptions.urgency), asc(exceptions.raisedAt), asc(exceptions.publicKey));

  const bills = await scope.tx
    .select({
      id: invoices.id,
      jobId: invoices.jobId,
      status: invoices.status,
      presentedAt: invoices.balancePresentedAt,
      dueOn: invoices.balanceDueOn,
    })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), inArray(invoices.jobId, ids)))
    .orderBy(asc(invoices.number));
  const paid = bills.filter((row) => row.status === 'paid').map((row) => row.id);
  const receipts = paid.length
    ? await scope.tx
        .select({ invoiceId: payments.invoiceId, at: payments.receivedAt })
        .from(payments)
        .where(and(eq(payments.businessId, scope.businessId), inArray(payments.invoiceId, paid)))
        .orderBy(asc(payments.receivedAt))
    : [];
  const paidAt = new Map(receipts.map((row) => [row.invoiceId, row.at]));
  // A job's last invoice is the one that stands.
  const billOf = new Map(bills.map((row) => [row.jobId, row]));

  const found = new Set<string>();
  const out: TownJob[] = [];
  for (const row of rows) {
    if ((OFF_THE_BOARD as readonly string[]).includes(row.stage)) continue;
    found.add(row.id);
    const place = placeOf.get(row.id);
    const bill = billOf.get(row.id);
    const line = (row.address as { line1?: unknown } | null)?.line1;
    out.push({
      jobId: row.id,
      district: row.postcode ? postcodeDistrict(row.postcode) : null,
      street: row.redactedAt ? null : streetNameOf(typeof line === 'string' ? line : null),
      stage: row.stage,
      progress: row.progress,
      handymanId: leadOf.get(row.id) ?? null,
      slot: place
        ? {
            days: place.days,
            startsAt: place.startsAt?.toISOString() ?? null,
            bookedAt: place.confirmedAt?.toISOString() ?? null,
          }
        : null,
      quote: quoteOf(row.id),
      offerExpiresAt: offerOf.get(row.id)?.toISOString() ?? null,
      exceptions: raised
        .filter((item) => item.jobId === row.id)
        .map((item) => ({ id: item.id, kind: item.kind, since: item.since.toISOString() })),
      balanceOverdueAt:
        bill?.status === 'open' && bill.presentedAt && bill.dueOn ? dayAfter(bill.dueOn).toISOString() : null,
      paidAt: bill?.status === 'paid' ? (paidAt.get(bill.id)?.toISOString() ?? null) : null,
      waitingForPerson: waiting.has(row.id),
    });
  }
  out.sort((a, b) => a.jobId.localeCompare(b.jobId));
  return { jobs: out, gone: ids.filter((id) => !found.has(id)) };
}

/**
 * The handymen as the town shows them. A van number is a handyman's place in the order the business
 * took its handymen on, counted over everyone it ever took on, so nobody's number changes when
 * somebody leaves.
 */
async function vans(scope: BusinessScope): Promise<TownHandyman[]> {
  const handymanRoles = ROLES.filter((role) => roleGrants(role, 'offers.respond'));
  const granted = await scope.tx
    .select({
      partyId: roleAssignments.partyId,
      grantedAt: roleAssignments.grantedAt,
      revokedAt: roleAssignments.revokedAt,
      merged: parties.mergedIntoPartyId,
    })
    .from(roleAssignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, roleAssignments.businessId), eq(parties.id, roleAssignments.partyId)),
    )
    .where(
      and(eq(roleAssignments.businessId, scope.businessId), inArray(roleAssignments.role, handymanRoles)),
    )
    .orderBy(asc(roleAssignments.grantedAt), asc(roleAssignments.partyId));
  const number = new Map<string, number>();
  const working = new Set<string>();
  for (const row of granted) {
    if (!number.has(row.partyId)) number.set(row.partyId, number.size + 1);
    if (!row.revokedAt && !row.merged) working.add(row.partyId);
  }
  if (!working.size) return [];
  const profiles = await scope.tx
    .select({ partyId: contractorProfiles.partyId, basePostcode: contractorProfiles.basePostcode })
    .from(contractorProfiles)
    .where(
      and(
        eq(contractorProfiles.businessId, scope.businessId),
        inArray(contractorProfiles.partyId, [...working]),
      ),
    );
  const baseOf = new Map(profiles.map((row) => [row.partyId, row.basePostcode]));
  return [...working]
    .map((handymanId) => {
      const postcode = baseOf.get(handymanId);
      return {
        handymanId,
        van: number.get(handymanId)!,
        // The district alone. His postcode stays on his profile.
        baseDistrict: postcode ? postcodeDistrict(postcode) : null,
      };
    })
    .sort((a, b) => a.van - b.van);
}

async function quotesSentSince(scope: BusinessScope, dayStart: Date): Promise<number> {
  const recorded = alias(events, 'quote_send_record');
  const todayRecord = alias(events, 'today_quote_record');
  const todayEvidence = alias(events, 'today_quote_evidence');
  const rows = await scope.tx
    .select({
      key: recorded.idempotencyKey,
      payload: recorded.payload,
      firstAt: sql<string>`min(${events.occurredAt})::text`,
    })
    .from(recorded)
    .innerJoin(
      events,
      and(eq(events.businessId, recorded.businessId), eq(events.subjectId, recorded.subjectId)),
    )
    .where(
      and(
        eq(recorded.businessId, scope.businessId),
        eq(recorded.type, 'turn.recorded'),
        inArray(events.type, ['turn.sent', 'turn.delivered']),
        sql`${recorded.idempotencyKey} in (
          'turn.recorded:send:quote.link:' || (${recorded.payload}->>'quoteVersionId'),
          'turn.recorded:send:quote.link:' || (${recorded.payload}->>'quoteVersionId') || ':template',
          'turn.recorded:send:quote.link:' || (${recorded.payload}->>'quoteVersionId') || ':email')`,
        exists(
          scope.tx
            .select({ id: todayRecord.id })
            .from(todayRecord)
            .innerJoin(
              todayEvidence,
              and(
                eq(todayEvidence.businessId, todayRecord.businessId),
                eq(todayEvidence.subjectId, todayRecord.subjectId),
              ),
            )
            .where(
              and(
                eq(todayRecord.businessId, scope.businessId),
                eq(todayRecord.type, 'turn.recorded'),
                sql`${todayRecord.payload}->>'quoteVersionId' = ${recorded.payload}->>'quoteVersionId'`,
                inArray(todayEvidence.type, ['turn.sent', 'turn.delivered']),
                gte(todayEvidence.occurredAt, dayStart),
              ),
            ),
        ),
      ),
    )
    .groupBy(recorded.idempotencyKey, recorded.payload);
  const statuses = await sendStatusesByKey(
    scope,
    rows.map((row) => row.key.slice('turn.recorded:send:'.length)),
  );
  const sent = new Map<string, number>();
  for (const row of rows) {
    const versionId = (row.payload as { quoteVersionId?: unknown }).quoteVersionId;
    if (typeof versionId !== 'string' || !isUuid(versionId)) continue;
    const keys = [
      `quote.link:${versionId}`,
      `quote.link:${versionId}:template`,
      `quote.link:${versionId}:email`,
    ];
    const key = keys.find((key) => row.key === `turn.recorded:send:${key}`);
    if (!key) continue;
    const status = statuses.get(key);
    if (status === 'sent' || status === 'delivered')
      sent.set(versionId, Math.min(sent.get(versionId) ?? Infinity, Date.parse(row.firstAt)));
  }
  return [...sent.values()].filter((firstAt) => firstAt >= dayStart.getTime()).length;
}

/** Today's numbers, counted from the event record. */
async function numbers(
  scope: BusinessScope,
  dayStart: Date,
  takingsPence: number,
): Promise<DeskTownView['today']> {
  const rows = await scope.tx
    .select({ type: events.type, n: count() })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, ['job.created', 'booking.confirmed', 'job.completed']),
        gte(events.occurredAt, dayStart),
      ),
    )
    .groupBy(events.type);
  const of = (type: string) => rows.find((row) => row.type === type)?.n ?? 0;
  return {
    enquiries: of('job.created'),
    quotesSent: await quotesSentSince(scope, dayStart),
    booked: of('booking.confirmed'),
    done: of('job.completed'),
    takingsPence,
  };
}

/** What customers paid today: the payments received since the UK day began. */
async function takings(scope: BusinessScope, dayStart: Date): Promise<number> {
  const rows = await scope.tx
    .select({ amountPence: payments.amountPence })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), gte(payments.receivedAt, dayStart)));
  return rows.reduce((sum, row) => sum + row.amountPence, 0);
}

export async function deskTown(
  scope: BusinessScope,
  now: Date,
  since?: string | null,
): Promise<DeskTownView> {
  const { day, dayStart } = londonDay(now);
  const turnJobs = await townTurnJobs(scope, dayStart);
  const today = await readEvents(scope, dayStart, turnJobs);
  const after = cursorOf(since);
  // The newest event this answer has seen. With none today the cursor stays where the asker had it.
  const cursor = today.rows.reduce((max, row) => Math.max(max, row.seq), after ?? 0);
  // A cursor behind the oldest event kept cannot be answered in part: something after it was clipped.
  const behind = after !== null && today.clipped && after < (today.rows[0]?.seq ?? 0);
  const full = after === null || behind;
  const shown = full ? today.rows : today.rows.filter((row) => row.seq > after);

  const touches = await townTouches(scope, dayStart, turnJobs);
  const jobIds = new Set(full ? touches.keys() : shown.map((row) => row.jobId));
  // A cursor answer with nothing new reads no job, so it does not ask who is waiting either.
  const waiting = full || jobIds.size ? await waitingJobs(scope, now) : new Set<string>();
  if (full) for (const jobId of await boardCandidates(scope, day, now, waiting)) jobIds.add(jobId);
  const { jobs: standing, gone } = await standings(scope, [...jobIds], waiting);
  const onBoard = new Set(standing.map((job) => job.jobId));

  return {
    cursor: String(cursor),
    full,
    day,
    dayStart: dayStart.toISOString(),
    at: now.toISOString(),
    districts: (await readServiceArea(scope)) ?? [],
    jobs: standing.map((job) => ({
      ...job,
      ...(touches.get(job.jobId) ?? { lastTownEventAt: null, finishedAt: null, paymentReceivedAt: null }),
    })),
    gone: full ? [] : gone,
    handymen: await vans(scope),
    events: shown
      .filter((row) => onBoard.has(row.jobId))
      .map((row) => ({
        id: row.id,
        jobId: row.jobId,
        type: row.type,
        actor: row.actor,
        subject: row.subject,
        subjectId: row.subjectId,
        at: row.at,
        payload: row.payload,
      })),
    today: await numbers(scope, dayStart, await takings(scope, dayStart)),
  };
}
