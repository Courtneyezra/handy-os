/**
 * A landlord who paid for a tenant's repair, or for their own job at a home they let, may leave the
 * day to the tenant. The booking the payment
 * made stands as the day we named (the first open weekday three days ahead or more); the tenant is
 * sent a link, shows no price, and may move it to any open weekday daytime for `TENANT_PICK_DAYS`
 * days, with no fee. When those days pass with no pick, the day we named stands and the move closes.
 */
import { sendInSlots, slotKey, type GateDeps } from '@handy-os/comms';
import {
  partyActor,
  queueMaxAttempts,
  systemActor,
  TENANT_PICK_DAYS,
  TENANT_PICK_WORDS,
  tenantPickPath,
  type Actor,
  type DiarySlot,
  type TenantPickView,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type Database,
  type BusinessScope,
} from '@handy-os/db';
import { noteAccessTenant } from '@handy-os/identity';
import { newQuoteLinkToken, publicSiteOriginOf } from '@handy-os/quoting';
import {
  bookedVisit,
  closeBookingMove,
  confirmDateChange,
  dateChangePicker,
  holdDateChange,
  loadJobBooking,
  lockDiary,
  lockedBooking,
  openMoveOf,
  requestBookingMove,
  sendVisitWords,
  ukDateWords,
  weekdayOf,
  addDays,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq, isNull } from 'drizzle-orm';

const { jobs } = schema;

const TENANT_PICKS = systemActor('tenant_picks');
const WINDOW_MS = TENANT_PICK_DAYS * 24 * 60 * 60_000;

/** The earliest the day we name may fall: the tenant needs their days to pick in. */
export const TENANT_PICK_FIRST_DAY_AHEAD = TENANT_PICK_DAYS;

/** Whether this is a weekday: a tenant's days are Monday to Friday. */
export const isWeekday = (day: string): boolean => weekdayOf(day) >= 1 && weekdayOf(day) <= 5;

/**
 * The landlord paid and left the day to the tenant: make the tenant's link, let the named day be
 * moved free, and queue the link's message and the end of the days to pick. Null when there is no
 * confirmed booking yet (the payment left the job without a date, which Ben's card handles). Safe to
 * repeat: the link and its clocks are made once.
 */
export async function openTenantPicks(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
  now: Date,
): Promise<{ token: string } | null> {
  const [job] = await scope.tx
    .select({
      tenantPartyId: jobs.tenantPartyId,
      token: jobs.tenantPickToken,
      closedAt: jobs.closedAt,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('no key update');
  if (!job?.tenantPartyId || job.closedAt) return null;
  if (job.token) return { token: job.token };
  const standing = await loadJobBooking(scope, input.jobId);
  if (!standing || standing.status !== 'confirmed') return null;
  await lockDiary(scope, standing.contractorPartyId);
  const booking = await lockedBooking(scope, standing.id);
  await requestBookingMove(scope, { booking, kind: 'day', reason: 'tenant_picks', by: input.by }, now);
  const token = newQuoteLinkToken(scope.businessId);
  await scope.tx
    .update(jobs)
    .set({ tenantPickToken: token, tenantPicksAt: now })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  await appendEvent(scope, {
    type: 'job.tenant_picks_opened',
    actor: input.by,
    subjectId: input.jobId,
    payload: {},
    idempotencyKey: `job.tenant_picks_opened:${input.jobId}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  await enqueueJob(
    scope,
    {
      type: 'tenant_picks.link_notice',
      payload: { jobId: input.jobId },
      dedupeKey: `tenant_picks.link_notice:${input.jobId}`,
    },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'tenant_picks.window_end',
      payload: { jobId: input.jobId },
      dedupeKey: `tenant_picks.window_end:${input.jobId}`,
      runAt: new Date(now.getTime() + WINDOW_MS),
    },
    now,
  );
  return { token };
}

/**
 * The landlord paid for the tenant to pick the day, and no handyman held a day to name yet (tree work
 * waits for Ben to place the team). Safe to repeat.
 */
export async function recordTenantPicksChosen(
  scope: BusinessScope,
  input: { jobId: string; checkoutId: string; by: Actor },
  now: Date,
): Promise<void> {
  if (await tenantPicksChosenOn(scope, input.checkoutId)) return;
  await appendEvent(scope, {
    type: 'job.tenant_picks_chosen',
    actor: input.by,
    subjectId: input.jobId,
    payload: { checkoutId: input.checkoutId },
    idempotencyKey: `job.tenant_picks_chosen:${input.checkoutId}`,
    occurredAt: now,
    jobId: input.jobId,
  });
}

/**
 * Open the tenant's link for a job whose landlord chose it at payment, once a handyman holds the day; the
 * tenant at a let home is noted first, as a dated payment would have.
 * Nothing where no choice was recorded. Safe to repeat: `openTenantPicks` makes the link once.
 */
export async function openChosenTenantPicks(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
  now: Date,
): Promise<{ token: string } | null> {
  // A payment that lost its held day skipped noting the tenant at a home the landlord lets: do it now the team holds one.
  await noteAccessTenant(scope, { jobId: input.jobId, by: input.by, at: now });
  return (await tenantPicksChosenOnPaid(scope, input.jobId)) ? openTenantPicks(scope, input, now) : null;
}

/** Whether a checkout of the job that was paid carries the landlord's choice: one failed or replaced leaves nothing to open. */
async function tenantPicksChosenOnPaid(scope: BusinessScope, jobId: string): Promise<boolean> {
  const paidIds = await scope.tx
    .select({ id: schema.checkouts.id })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.status, 'paid'),
      ),
    );
  for (const { id } of paidIds) if (await tenantPicksChosenOn(scope, id)) return true;
  return false;
}

/**
 * Whether a visit may not yet be confirmed on `day`: the landlord left the day to the tenant and the
 * link is not open, so the day booked for them must still leave the tenant their window, a weekday
 * `TENANT_PICK_FIRST_DAY_AHEAD` days out. A link already open is left as it is.
 */
export async function insideTenantWindow(
  scope: BusinessScope,
  jobId: string,
  day: string,
  now: Date,
): Promise<boolean> {
  if (day >= addDays(ukDay(now), TENANT_PICK_FIRST_DAY_AHEAD) && isWeekday(day)) return false;
  const [job] = await scope.tx
    .select({ token: jobs.tenantPickToken })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return !job?.token && (await tenantPicksChosenOnPaid(scope, jobId));
}

/** Whether the landlord left the day to the tenant on this checkout. */
export async function tenantPicksChosenOn(scope: BusinessScope, checkoutId: string): Promise<boolean> {
  const [chosen] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'job.tenant_picks_chosen'),
        eq(schema.events.idempotencyKey, `job.tenant_picks_chosen:${checkoutId}`),
      ),
    )
    .limit(1);
  return !!chosen;
}

async function jobOfToken(scope: BusinessScope, token: string) {
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      tenantPartyId: jobs.tenantPartyId,
      picksAt: jobs.tenantPicksAt,
      propertyId: jobs.propertyId,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.tenantPickToken, token)));
  if (!job?.tenantPartyId || !job.picksAt || !job.propertyId) return null;
  // The link is the tenancy's, not the job's: once they have moved out of this home it opens nothing,
  // neither the booked day nor a change to it, and the day we named stands.
  const [living] = await scope.tx
    .select({ id: schema.tenancies.id })
    .from(schema.tenancies)
    .where(
      and(
        eq(schema.tenancies.businessId, scope.businessId),
        eq(schema.tenancies.propertyId, job.propertyId),
        eq(schema.tenancies.tenantPartyId, job.tenantPartyId),
        isNull(schema.tenancies.endedAt),
      ),
    );
  return living ? { ...job, tenantPartyId: job.tenantPartyId, picksAt: job.picksAt } : null;
}

/** The weekday daytimes the tenant may pick, from the booked handyman's open days. */
async function offeredDays(scope: BusinessScope, jobId: string, now: Date) {
  const { dates } = await dateChangePicker(scope, jobId, now);
  return dates.filter((date) => isWeekday(date.day));
}

/** What the tenant's page shows, or null when the token is no tenant's link. Reads only. */
export async function tenantPickView(
  scope: BusinessScope,
  token: string,
  now: Date,
): Promise<TenantPickView | null> {
  const job = await jobOfToken(scope, token);
  if (!job) return null;
  const { title, business } = await titleOf(scope, job.id);
  const base = { jobTitle: title, business, pickBy: null, dates: [] };
  const booking = await loadJobBooking(scope, job.id);
  if (job.closedAt || !booking || booking.status !== 'confirmed')
    return { ...base, state: 'closed', booked: null };
  const booked = { day: booking.firstDay, slot: booking.slot, handymanFirstName: null };
  const move = openMoveOf(booking);
  const pickBy = new Date(job.picksAt.getTime() + WINDOW_MS);
  if (move?.reason !== 'tenant_picks' || now >= pickBy) return { ...base, state: 'booked', booked };
  const dates = await offeredDays(scope, job.id, now).catch(() => []);
  return { ...base, state: 'open', booked, pickBy: pickBy.toISOString(), dates };
}

async function titleOf(scope: BusinessScope, jobId: string) {
  const [row] = await scope.tx
    .select({ title: schema.objectives.title, business: schema.businesses.tradingName })
    .from(jobs)
    .innerJoin(
      schema.objectives,
      and(eq(schema.objectives.businessId, jobs.businessId), eq(schema.objectives.id, jobs.objectiveId)),
    )
    .innerJoin(schema.businesses, eq(schema.businesses.id, jobs.businessId))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return { title: row?.title ?? 'Your repair', business: row?.business ?? '' };
}

export type TenantPickOutcome = 'picked' | 'not_open' | 'not_offered';

/**
 * The tenant picks a day. Only a weekday the booked handyman has open is taken; the move is free,
 * for it is the one the landlord's payment left to them. A day already taken answers
 * `SlotUnavailableError` from the diary, which the caller undoes.
 */
export async function pickTenantDay(
  scope: BusinessScope,
  input: { token: string; day: string; slot: DiarySlot },
  now: Date,
): Promise<TenantPickOutcome | null> {
  const job = await jobOfToken(scope, input.token);
  if (!job) return null;
  const view = await tenantPickView(scope, input.token, now);
  if (view?.state !== 'open') return 'not_open';
  const offered = view.dates.some(
    (date) => date.day === input.day && (date.slots as DiarySlot[]).includes(input.slot),
  );
  if (!offered) return 'not_offered';
  const by = partyActor(job.tenantPartyId);
  const hold = await holdDateChange(scope, { jobId: job.id, day: input.day, slot: input.slot, by }, now);
  await confirmDateChange(scope, { jobId: job.id, changeId: hold.changeId, acceptedFeePence: 0, by }, now);
  return 'picked';
}

/** The days to pick have passed: the day we named stands, and the booking is no longer asked to move. */
export async function endTenantPicks(scope: BusinessScope, jobId: string, now: Date): Promise<boolean> {
  const standing = await loadJobBooking(scope, jobId);
  if (!standing || standing.status !== 'confirmed' || openMoveOf(standing)?.reason !== 'tenant_picks')
    return false;
  await lockDiary(scope, standing.contractorPartyId);
  const booking = await lockedBooking(scope, standing.id);
  return closeBookingMove(scope, { booking, outcome: 'visit_kept', by: TENANT_PICKS }, now);
}

/** The tenant's link, by message: once, to the tenant, on WhatsApp or else by text. */
export async function sendTenantPickLink(
  db: Database,
  context: BusinessContext,
  input: { jobId: string },
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due' | 'retry'> {
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ token: jobs.tenantPickToken, picksAt: jobs.tenantPicksAt })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    if (!job?.token || !job.picksAt) return null;
    const booking = await loadJobBooking(scope, input.jobId);
    if (!booking || booking.status !== 'confirmed' || openMoveOf(booking)?.reason !== 'tenant_picks')
      return null;
    const visit = await bookedVisit(scope, booking.id);
    const origin = await publicSiteOriginOf(scope, deps.publicSiteOrigin);
    if (!visit || !origin) return null;
    const slots = [
      visit.customerFirstName || 'there',
      ukDateWords(booking.firstDay),
      ukDateWords(new Date(job.picksAt.getTime() + WINDOW_MS).toISOString().slice(0, 10)),
      `${origin.replace(/\/+$/, '')}${tenantPickPath(job.token)}`,
    ];
    return {
      visit,
      body: TENANT_PICK_WORDS.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!),
    };
  });
  if (!prepared) return 'not_due';
  const key = `tenant_picks.link_notice:${input.jobId}`;
  // A key for each try of its job. Not `everyTry`: a failed last try answers `retry`, so the job dies
  // and is seen, where `exhausted` would end it as not due.
  const outcome = await sendInSlots(queueMaxAttempts('tenant_picks.link_notice'), async (slot) =>
    sendVisitWords(db, context, prepared.visit, prepared.body, slotKey(key, slot), deps),
  );
  if (outcome === 'sent') return 'sent';
  return outcome === 'retry' ? 'retry' : 'not_due';
}
