/**
 * The desk's Team tab: the handymen and the paid jobs nobody has picked up, and one handyman's
 * history, one read for each tab (`@handy-os/contracts` `api-desk-team.ts`). Nothing is stored for
 * it: every row is worked out from what the product already keeps.
 *
 *   Jobs       one row for each job he has led, from his assignments and claims
 *   Pick-ups   one row for each paid job he was alerted to (`picks_alerts`), from that job's claims
 *   Feedback   sign-off verdicts, complaint cards, and visits he set off for after their booked start
 *   Pay        finished jobs with no statement (the Payouts page's own test) and his statements
 *
 * The five numbers at the head of his record are counted off the same rows as the tabs. A history is
 * ordered here in full from a few grouped reads, and only the page asked for is filled in with the
 * rest. What leaves here about a customer is a job's title, its postcode district, and words written
 * about the work with contact details and the customer's name taken out.
 */
import {
  isUuid,
  isNoteItem,
  isWatchItem,
  partyActor,
  TEAM_NUMBERS_DAYS,
  TEAM_PAGE,
  type DeskTeamFeedbackView,
  type DeskTeamJobsView,
  type DeskTeamNowView,
  type DeskTeamPayView,
  type DeskTeamPickupsView,
  type DeskTeamRecordView,
  type DeskTeamView,
  type ExceptionResolution,
  type ProgressStep,
  type TeamDoing,
  type TeamFeedbackRow,
  type TeamJobHow,
  type TeamJobOutcome,
  type TeamJobRow,
  type TeamNowJob,
  type TeamPayout,
  type TeamPickupRow,
  type TeamStanding,
  type TeamUnpicked,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { withoutContactDetails } from '@handy-os/domain';
import { capacityOverDays, ukDay } from '@handy-os/scheduling';
import { and, asc, eq, inArray, isNotNull, isNull, like, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { deskPayouts, jobPays } from '../job-money';
import { visitTitles } from '../visit-money';
import { exceptionsQueue, loadHandymen, type ExceptionSource } from './desk';
import { calendar, districtOf, jobFacts, liveJobs, waitingOnHandymen, weeks, type LiveJob } from './home';
import { reasonOf } from './pipeline';

const {
  assignments,
  bookings,
  contractorProfiles,
  events,
  exceptions,
  jobClaims,
  jobCompletions,
  jobs,
  objectives,
  parties,
  payouts,
  picksAlerts,
  properties,
  quotes,
  quoteVersions,
} = schema;
const tenants = alias(schema.parties, 'tenants');

const MINUTE = 60_000;
const DAY = 86_400_000;
/** The bases a day is closed on because he does not work it. */
const OFF = new Set(['not_engaged', 'blocked', 'bank_holiday', 'holiday', 'nothing']);

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

const minutesBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / MINUTE);

const windowStart = (now: Date) => new Date(now.getTime() - TEAM_NUMBERS_DAYS * DAY);

async function memberOf(scope: BusinessScope, partyId: string) {
  if (!isUuid(partyId)) return null;
  return (await loadHandymen(scope)).find((handyman) => handyman.partyId === partyId) ?? null;
}

/** A row's place in its history: later keys come first. */
interface Keyed {
  order: string;
}

function pageOf<T extends Keyed>(rows: readonly T[], after: string | null) {
  const sorted = [...rows].sort((a, b) => (a.order < b.order ? 1 : a.order > b.order ? -1 : 0));
  // By key rather than by count, so a row added since the last page neither repeats nor hides one.
  const found = after === null ? 0 : sorted.findIndex((row) => row.order < after);
  const from = found < 0 ? sorted.length : found;
  const here = sorted.slice(from, from + TEAM_PAGE);
  const more = sorted.length - from - here.length;
  return { rows: here, next: more > 0 ? here.at(-1)!.order : null, more };
}

// ---------------------------------------------------------------- the list

/** Paid jobs waiting for a handyman: those up for grabs, and any paid job with nobody and no claim. */
async function unpicked(scope: BusinessScope, live: readonly LiveJob[]): Promise<TeamUnpicked[]> {
  const open = await scope.tx
    .select({ jobId: jobClaims.jobId, openedAt: jobClaims.openedAt })
    .from(jobClaims)
    .innerJoin(jobs, and(eq(jobs.businessId, jobClaims.businessId), eq(jobs.id, jobClaims.jobId)))
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.status, 'open'),
        isNull(jobClaims.contractorPartyId),
        isNull(jobs.closedAt),
      ),
    );
  const since = new Map(open.map((row) => [row.jobId, row.openedAt]));
  for (const job of live)
    if (job.stage === 'accepted' && !job.lead && !since.has(job.jobId)) since.set(job.jobId, null);
  const facts = await jobFacts(scope, [...since.keys()]);
  return [...since]
    .flatMap(([jobId, at]): TeamUnpicked[] => {
      const job = facts.get(jobId);
      return job ? [{ jobId, ...job, since: at?.toISOString() ?? null }] : [];
    })
    .sort((a, b) => (a.since ?? '9999').localeCompare(b.since ?? '9999') || a.title.localeCompare(b.title));
}

export async function deskTeamList(scope: BusinessScope, now: Date): Promise<DeskTeamView> {
  const { day, week } = calendar(now);
  const handymen = await loadHandymen(scope);
  const ids = handymen.map((handyman) => handyman.partyId);
  const live = await liveJobs(scope, day);
  const { byHandyman } = await weeks(scope, ids, week, now);
  const profiles = ids.length
    ? await scope.tx
        .select({
          partyId: contractorProfiles.partyId,
          approvedAt: contractorProfiles.approvedAt,
          insuredUntil: contractorProfiles.insuredUntil,
        })
        .from(contractorProfiles)
        .where(
          and(eq(contractorProfiles.businessId, scope.businessId), inArray(contractorProfiles.partyId, ids)),
        )
    : [];
  const profileOf = new Map(profiles.map((profile) => [profile.partyId, profile]));
  const members = [];
  for (const handyman of handymen) {
    const mine = live.filter((job) => job.lead?.partyId === handyman.partyId);
    const mineWeek = byHandyman.get(handyman.partyId)!;
    const today = mineWeek.days.find((one) => one.day === day);
    // The week's strip is Monday to Friday; a weekend is asked of the resolver on its own.
    const off = today
      ? today.off
      : OFF.has(
          (await capacityOverDays(scope, { contractorPartyId: handyman.partyId, from: day, days: 1 }, now))[0]
            ?.basis ?? 'nothing',
        );
    const booked = today ? today.am || today.pm : mine.some((job) => job.bookedDays.includes(day));
    const doing: TeamDoing = mine.some((job) => job.progress === 'arrived')
      ? 'on_site'
      : mine.some((job) => job.progress === 'on_my_way')
        ? 'on_the_way'
        : booked
          ? 'booked_today'
          : off
            ? 'off_today'
            : 'free_today';
    const profile = profileOf.get(handyman.partyId);
    members.push({
      partyId: handyman.partyId,
      name: handyman.name,
      doing,
      bookedPercent: mineWeek.workingHalves
        ? Math.round((100 * mineWeek.bookedHalves) / mineWeek.workingHalves)
        : null,
      approvedAt: profile?.approvedAt?.toISOString() ?? null,
      insuredUntil: profile?.insuredUntil ?? null,
    });
  }
  return { at: now.toISOString(), handymen: members, unpicked: await unpicked(scope, live) };
}

// ---------------------------------------------------------------- his jobs

interface JobHistory extends Keyed {
  jobId: string;
  title: string;
  district: string | null;
  customerName: string;
  /** Set on a tenant's repair, where either person may be named in what was said. */
  tenantName: string | null;
  /** The moment the row is dated by. */
  at: Date;
  day: string;
  outcome: TeamJobOutcome;
  how: TeamJobHow;
  beforeHandyPricing: boolean;
  /** The job is still his, so its pay, sign-off and complaints are his too. */
  his: boolean;
  assignedAt: Date;
  allowedMinutes: number | null;
  takenMinutes: number | null;
  /** The booked start, and when he set off or, without that tap, arrived. */
  startsAt: Date | null;
  setOffAt: Date | null;
}

/** Every job he has led, from grouped reads over all of them. Pay is left to whoever shows it. */
async function jobHistory(scope: BusinessScope, partyId: string): Promise<JobHistory[]> {
  const led = await scope.tx
    .select()
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
      ),
    );
  // A job he has had twice is one row, as it stands since he last got it.
  const latest = new Map<string, (typeof led)[number]>();
  for (const row of led) {
    const held = latest.get(row.jobId);
    if (!held || row.assignedAt > held.assignedAt) latest.set(row.jobId, row);
  }
  const jobIds = [...latest.keys()];
  if (!jobIds.length) return [];

  const facts = await scope.tx
    .select({
      jobId: jobs.id,
      title: objectives.title,
      postcode: properties.postcode,
      stage: jobs.stage,
      progress: jobs.progressStep,
      closedAt: jobs.closedAt,
      customerName: parties.displayName,
      tenantName: tenants.displayName,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .leftJoin(tenants, and(eq(tenants.businessId, jobs.businessId), eq(tenants.id, jobs.tenantPartyId)))
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)));
  const factsOf = new Map(facts.map((row) => [row.jobId, row]));

  const claims = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.contractorPartyId, partyId),
        inArray(jobClaims.jobId, jobIds),
        isNotNull(jobClaims.claimedAt),
      ),
    );
  const claimOf = new Map<string, (typeof claims)[number]>();
  for (const claim of claims) {
    const held = claimOf.get(claim.jobId);
    if (!held || claim.claimedAt! > held.claimedAt!) claimOf.set(claim.jobId, claim);
  }
  const placed = await placedByBen(
    scope,
    claims.map((claim) => claim.id),
  );

  const completions = await scope.tx
    .select({ jobId: jobCompletions.jobId, completedAt: jobCompletions.completedAt })
    .from(jobCompletions)
    .where(and(eq(jobCompletions.businessId, scope.businessId), inArray(jobCompletions.jobId, jobIds)));
  const completedAt = new Map(completions.map((row) => [row.jobId, row.completedAt]));

  // His own taps: on a job given back and taken again, the other handyman's are not his times.
  const taps = await scope.tx
    .select({ jobId: events.subjectId, payload: events.payload, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.progress_reported'),
        eq(events.actor, partyActor(partyId)),
        inArray(events.subjectId, jobIds),
      ),
    )
    .orderBy(asc(events.seq));
  const tapAt = new Map(
    taps.map((tap) => [`${tap.jobId}:${(tap.payload as { step: ProgressStep }).step}`, tap.at]),
  );

  const places = await scope.tx
    .select({
      jobId: bookings.jobId,
      firstDay: bookings.firstDay,
      startsAt: bookings.startsAt,
      minutes: bookings.minutes,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, partyId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
        inArray(bookings.jobId, jobIds),
      ),
    );
  const placeOf = new Map(places.map((row) => [row.jobId, row]));

  const priced = await scope.tx
    .select({ jobId: quotes.jobId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.approvedBy, `party:${partyId}`),
        inArray(quotes.jobId, jobIds),
      ),
    );
  const ownQuote = new Set(priced.map((row) => row.jobId));

  // A move says on the release of his pay whether he asked for it or Ben did.
  const moved = [...latest.values()].filter((row) => row.releasedReason === 'moved').map((row) => row.id);
  const notices = moved.length
    ? await scope.tx
        .select({ id: events.subjectId, payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'assignment.pay_released'),
            inArray(events.subjectId, moved),
          ),
        )
    : [];
  const gaveNotice = new Set(
    notices
      .filter((row) => (row.payload as { reason?: string }).reason === 'handyman_notice')
      .map((row) => row.id),
  );

  return jobIds.flatMap((jobId): JobHistory[] => {
    const job = factsOf.get(jobId);
    if (!job) return [];
    const assignment = latest.get(jobId)!;
    const claim = claimOf.get(jobId);
    const place = placeOf.get(jobId);
    const completed = completedAt.get(jobId) ?? tapAt.get(`${jobId}:complete`);
    const arrived = tapAt.get(`${jobId}:arrived`);
    const finished = tapAt.get(`${jobId}:complete`);
    const his = assignment.releasedAt === null;

    const outcome: TeamJobOutcome = !his
      ? assignment.releasedReason === 'job_cancelled'
        ? 'cancelled'
        : assignment.releasedReason === 'claim_dropped' ||
            assignment.releasedReason === 'declined' ||
            gaveNotice.has(assignment.id)
          ? 'given_back'
          : 'moved'
      : job.stage === 'cancelled' || job.stage === 'not_serviceable'
        ? 'cancelled'
        : completed || job.progress === 'complete' || job.stage === 'verifying' || job.stage === 'done'
          ? 'done'
          : job.closedAt || job.stage === 'closed'
            ? place
              ? 'done'
              : 'cancelled'
            : job.progress
              ? 'under_way'
              : place
                ? 'booked'
                : 'not_booked';

    const own = ownQuote.has(jobId);
    const beforeHandyPricing = !claim && (own || assignment.offerId !== null);
    const how: TeamJobHow = claim
      ? placed.has(claim.id)
        ? 'given'
        : claim.handBackUntil
          ? 'booked_straight'
          : claim.pickedAt
            ? 'picked_day'
            : 'picked_up'
      : own
        ? 'own_quote'
        : assignment.offerId
          ? 'offered'
          : 'given';

    const booked = place ? (place.startsAt ?? new Date(`${place.firstDay}T12:00:00Z`)) : null;
    const at = !his
      ? assignment.releasedAt!
      : outcome === 'done'
        ? (completed ?? booked ?? assignment.assignedAt)
        : (booked ?? assignment.assignedAt);
    const day =
      his && place && (outcome === 'booked' || outcome === 'under_way') ? place.firstDay : ukDay(at);
    const taken = outcome === 'done' && arrived && finished ? minutesBetween(arrived, finished) : 0;
    const allowed = claim?.minutes ?? place?.minutes ?? 0;

    return [
      {
        // Jobs from before Handy's pricing are their own group, after every other.
        order: `${beforeHandyPricing ? 0 : 1}|${day}|${at.toISOString()}|${jobId}`,
        jobId,
        title: job.title,
        district: districtOf(job.postcode),
        customerName: job.customerName,
        tenantName: job.tenantName,
        at,
        day,
        outcome,
        how,
        beforeHandyPricing,
        his,
        assignedAt: assignment.assignedAt,
        allowedMinutes: allowed > 0 ? allowed : null,
        takenMinutes: taken > 0 ? taken : null,
        startsAt: his ? (place?.startsAt ?? null) : null,
        setOffAt: tapAt.get(`${jobId}:on_my_way`) ?? arrived ?? null,
      },
    ];
  });
}

/** The claims Ben closed by placing the job with a handyman, who therefore never picked it up. */
async function placedByBen(scope: BusinessScope, claimIds: readonly string[]): Promise<Set<string>> {
  if (!claimIds.length) return new Set();
  const rows = await scope.tx
    .select({ id: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job_claim.changed'),
        inArray(events.subjectId, [...claimIds]),
        like(events.idempotencyKey, '%:claimed:placed:%'),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

const PAYS_NOTHING: ReadonlySet<TeamJobOutcome> = new Set(['given_back', 'moved', 'cancelled', 'not_booked']);

/** His pay for each of these rows that pays him, by the rule his own job sheet shows it. */
async function payFor(
  scope: BusinessScope,
  partyId: string,
  rows: readonly JobHistory[],
): Promise<Map<string, number>> {
  const pays = await jobPays(
    scope,
    partyId,
    rows.filter((row) => !PAYS_NOTHING.has(row.outcome)).map((row) => row.jobId),
  );
  return new Map(
    [...pays].flatMap(([jobId, pay]) =>
      pay.status === 'reversed' || pay.approvedPayPence === null ? [] : [[jobId, pay.approvedPayPence]],
    ),
  );
}

export async function deskTeamJobs(
  scope: BusinessScope,
  partyId: string,
  after: string | null,
): Promise<DeskTeamJobsView | null> {
  if (!(await memberOf(scope, partyId))) return null;
  const page = pageOf(await jobHistory(scope, partyId), after);
  const pay = await payFor(scope, partyId, page.rows);
  return {
    ...page,
    rows: page.rows.map((row): TeamJobRow => ({
      jobId: row.jobId,
      title: row.title,
      district: row.district,
      day: row.day,
      outcome: row.outcome,
      how: row.how,
      beforeHandyPricing: row.beforeHandyPricing,
      allowedMinutes: row.allowedMinutes,
      takenMinutes: row.takenMinutes,
      payPence: pay.get(row.jobId) ?? null,
    })),
  };
}

// ---------------------------------------------------------------- his pick-ups

interface PickupHistory extends Keyed {
  row: TeamPickupRow;
  /** When he was first told. */
  at: Date;
  pickedUp: boolean;
}

async function pickupHistory(scope: BusinessScope, partyId: string): Promise<PickupHistory[]> {
  const told = await scope.tx
    .select({ jobId: picksAlerts.jobId, claimId: picksAlerts.subjectId, at: picksAlerts.createdAt })
    .from(picksAlerts)
    .where(
      and(
        eq(picksAlerts.businessId, scope.businessId),
        eq(picksAlerts.contractorPartyId, partyId),
        eq(picksAlerts.kind, 'claimable'),
      ),
    );
  const alerts = new Map<string, typeof told>();
  for (const alert of told) alerts.set(alert.jobId, [...(alerts.get(alert.jobId) ?? []), alert]);
  const jobIds = [...alerts.keys()];
  if (!jobIds.length) return [];
  const claims = await scope.tx
    .select()
    .from(jobClaims)
    .where(and(eq(jobClaims.businessId, scope.businessId), inArray(jobClaims.jobId, jobIds)));
  const placed = await placedByBen(
    scope,
    claims.map((claim) => claim.id),
  );
  const facts = await jobFacts(scope, jobIds);

  return jobIds.flatMap((jobId): PickupHistory[] => {
    const job = facts.get(jobId);
    if (!job) return [];
    const mineAlerts = alerts.get(jobId)!.sort((a, b) => a.at.getTime() - b.at.getTime());
    const first = mineAlerts[0]!;
    const here = claims.filter((claim) => claim.jobId === jobId);
    const taken = here
      .filter((claim) => claim.claimedAt && claim.claimedAt >= first.at)
      .sort((a, b) => a.claimedAt!.getTime() - b.claimedAt!.getTime());
    const mine = taken.filter((claim) => claim.contractorPartyId === partyId).at(-1);
    const other = taken.find((claim) => claim.contractorPartyId !== partyId);

    let outcome: TeamPickupRow['outcome'];
    let pickedUp = false;
    let pickedUpInMinutes: number | null = null;
    let daysBefore: number | null = null;
    if (mine) {
      const chose = !placed.has(mine.id) && !mine.handBackUntil;
      pickedUp = chose;
      if (mine.status === 'dropped' && mine.droppedAt) {
        outcome = 'given_back';
        daysBefore = Math.max(0, daysBetween(ukDay(mine.droppedAt), mine.day));
      } else if (chose) {
        outcome = 'picked_up';
        const alert = mineAlerts.find((one) => one.claimId === mine.id) ?? first;
        pickedUpInMinutes = Math.max(0, minutesBetween(alert.at, mine.claimedAt!));
      } else outcome = placed.has(mine.id) ? 'given' : 'booked';
    } else if (other)
      outcome = placed.has(other.id) || other.handBackUntil ? 'went_to_another' : 'another_first';
    else outcome = here.some((claim) => claim.status === 'open') ? 'up_for_grabs' : 'no_answer';

    const day = ukDay(first.at);
    return [
      {
        order: `${first.at.toISOString()}|${jobId}`,
        at: first.at,
        pickedUp,
        row: { jobId, ...job, day, outcome, pickedUpInMinutes, daysBefore },
      },
    ];
  });
}

export async function deskTeamPickups(
  scope: BusinessScope,
  partyId: string,
  after: string | null,
): Promise<DeskTeamPickupsView | null> {
  if (!(await memberOf(scope, partyId))) return null;
  const page = pageOf(await pickupHistory(scope, partyId), after);
  return { ...page, rows: page.rows.map((entry) => entry.row) };
}

// ---------------------------------------------------------------- what was said

interface FeedbackHistory extends Keyed {
  row: TeamFeedbackRow;
  at: Date;
}

/** A complaint card, however the desk raised it. */
const isComplaint = (card: { kind: string; reason: string }) =>
  card.kind === 'complaint' ||
  (card.kind === 'escalation' && card.reason === 'complaint') ||
  (card.kind === 'held' && card.reason === 'complaint_with_handyman');

async function feedbackHistory(
  scope: BusinessScope,
  history: readonly JobHistory[],
): Promise<FeedbackHistory[]> {
  const his = new Map(history.filter((job) => job.his).map((job) => [job.jobId, job]));
  const jobIds = [...his.keys()];
  if (!jobIds.length) return [];
  const entry = (
    job: JobHistory,
    key: string,
    at: Date,
    rest: Pick<TeamFeedbackRow, 'kind' | 'words' | 'resolution' | 'minutesLate'>,
  ): FeedbackHistory => ({
    order: `${at.toISOString()}|${key}`,
    at,
    row: { jobId: job.jobId, title: job.title, district: job.district, key, day: ukDay(at), ...rest },
  });
  const clean = (job: JobHistory, words: string | null) =>
    words?.trim()
      ? withoutContactDetails(words.trim(), [job.customerName, ...(job.tenantName ? [job.tenantName] : [])])
      : null;

  const signed = await scope.tx
    .select()
    .from(jobCompletions)
    .where(
      and(
        eq(jobCompletions.businessId, scope.businessId),
        inArray(jobCompletions.jobId, jobIds),
        isNotNull(jobCompletions.verdict),
      ),
    );
  const verdicts = signed.map((completion) => {
    const job = his.get(completion.jobId)!;
    return entry(job, `signoff:${completion.id}`, completion.customerSignedAt ?? completion.completedAt, {
      kind: completion.verdict!,
      words: completion.verdict === 'not_happy' ? clean(job, completion.reason) : null,
      resolution: null,
      minutesLate: null,
    });
  });

  const cards = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        inArray(exceptions.jobId, jobIds),
        or(eq(exceptions.kind, 'complaint'), inArray(exceptions.kind, ['escalation', 'held'])),
      ),
    );
  const complaints = cards.filter(isComplaint).flatMap((card) => {
    const job = his.get(card.jobId!)!;
    // A complaint from before the job was his is not about his work.
    return card.raisedAt < job.assignedAt
      ? []
      : [
          entry(job, `complaint:${card.id}`, card.raisedAt, {
            kind: 'complaint',
            words: clean(job, card.resolutionNote),
            resolution: card.resolvedAt ? (card.resolution as ExceptionResolution | null) : null,
            minutesLate: null,
          }),
        ];
  });

  const late = [...his.values()].flatMap((job) => {
    const minutes = job.startsAt && job.setOffAt ? minutesBetween(job.startsAt, job.setOffAt) : 0;
    return minutes > 0
      ? [
          entry(job, `late:${job.jobId}`, job.setOffAt!, {
            kind: 'late_start',
            words: null,
            resolution: null,
            minutesLate: minutes,
          }),
        ]
      : [];
  });
  return [...verdicts, ...complaints, ...late];
}

export async function deskTeamFeedback(
  scope: BusinessScope,
  partyId: string,
  after: string | null,
): Promise<DeskTeamFeedbackView | null> {
  if (!(await memberOf(scope, partyId))) return null;
  const page = pageOf(await feedbackHistory(scope, await jobHistory(scope, partyId)), after);
  return { ...page, rows: page.rows.map((entry) => entry.row) };
}

// ---------------------------------------------------------------- the head of his record

export async function deskTeamRecord(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<DeskTeamRecordView | null> {
  const member = await memberOf(scope, partyId);
  if (!member) return null;
  const [profile] = await scope.tx
    .select({ skills: contractorProfiles.skills, basePostcode: contractorProfiles.basePostcode })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  const since = windowStart(now);
  const recent = <T extends { at: Date }>(rows: readonly T[]) =>
    rows.filter((row) => row.at >= since && row.at <= now);
  const history = await jobHistory(scope, partyId);
  const done = recent(history).filter((row) => row.outcome === 'done');
  const pickups = recent(await pickupHistory(scope, partyId));
  const answered = recent(await feedbackHistory(scope, history)).filter(
    (entry) => entry.row.kind === 'happy' || entry.row.kind === 'not_happy',
  );
  const pay = await payFor(scope, partyId, done);
  return {
    partyId,
    name: member.name,
    skills: profile?.skills ?? [],
    district: districtOf(profile?.basePostcode ?? null),
    numbers: {
      days: TEAM_NUMBERS_DAYS,
      jobsDone: done.length,
      pickedUp: pickups.filter((entry) => entry.pickedUp).length,
      toldAbout: pickups.length,
      givenBack: recent(history).filter((row) => row.outcome === 'given_back').length,
      happy: answered.filter((entry) => entry.row.kind === 'happy').length,
      answered: answered.length,
      payPence: [...pay.values()].reduce((sum, pence) => sum + pence, 0),
    },
  };
}

// ---------------------------------------------------------------- now

export async function deskTeamNow(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  extras: readonly ExceptionSource[] = [],
): Promise<DeskTeamNowView | null> {
  if (!(await memberOf(scope, partyId))) return null;
  const live = await liveJobs(scope, calendar(now).day);
  const mine = live.filter((job) => job.lead?.partyId === partyId);
  const leads = await scope.tx
    .select({ jobId: assignments.jobId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const led = new Set(leads.map((row) => row.jobId));
  const queue = await exceptionsQueue(scope, now, extras);
  const asking = queue.items.filter(
    (item) =>
      item.assignee === 'desk' &&
      item.job &&
      led.has(item.job.jobId) &&
      !isWatchItem({ kind: item.kind, reason: reasonOf(item) }) &&
      !isNoteItem(item),
  );
  const waiting = await waitingOnHandymen(scope, mine, now);
  const standingOf = (job: LiveJob | undefined): TeamStanding => {
    if (!job) return 'done';
    if (waiting.has(job.jobId)) return 'customer_waiting';
    if (job.progress === 'arrived') return 'on_site';
    if (job.progress === 'on_my_way') return 'on_the_way';
    if (job.progress === 'complete' || job.stage === 'verifying') return 'checking';
    if (job.bookedDays.length || job.stage === 'scheduled' || job.stage === 'in_progress') return 'booked';
    return job.stage === 'quoted' ? 'quoted' : 'not_booked';
  };
  const closed = await jobFacts(
    scope,
    asking.flatMap((item) => (mine.some((job) => job.jobId === item.job!.jobId) ? [] : [item.job!.jobId])),
  );
  const row = (jobId: string, card: TeamNowJob['card'], since: string | null): TeamNowJob => {
    const job = mine.find((one) => one.jobId === jobId);
    const facts = job ?? closed.get(jobId)!;
    return {
      jobId,
      title: facts.title,
      district: facts.district,
      standing: standingOf(job),
      card,
      since,
      bookedDay: job?.bookedDay ?? null,
    };
  };
  // The queue is most urgent first: a job's first card is the one shown.
  const needsYou = asking
    .filter((item, index) => asking.findIndex((one) => one.job!.jobId === item.job!.jobId) === index)
    .map((item) =>
      row(item.job!.jobId, { exceptionId: item.id, kind: item.kind, reason: reasonOf(item) }, item.since),
    );
  const held = new Set(needsYou.map((item) => item.jobId));
  const withHim = mine
    .filter((job) => !held.has(job.jobId))
    .map((job) => row(job.jobId, null, waiting.get(job.jobId) ?? null))
    .sort(
      (a, b) =>
        Number(b.standing === 'customer_waiting') - Number(a.standing === 'customer_waiting') ||
        (a.bookedDay ?? '9999').localeCompare(b.bookedDay ?? '9999') ||
        a.title.localeCompare(b.title),
    );
  return { needsYou, withHim };
}

// ---------------------------------------------------------------- pay

export async function deskTeamPay(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  after: string | null,
): Promise<DeskTeamPayView | null> {
  if (!(await memberOf(scope, partyId))) return null;
  const rows = await scope.tx
    .select()
    .from(payouts)
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.contractorPartyId, partyId)));
  const titles = await jobFacts(
    scope,
    rows.flatMap((row) => row.jobId ?? []),
  );
  const visits = await visitTitles(scope, partyId);
  const statements = rows.map((row) => {
    const day = row.paidOn ?? ukDay(row.createdAt);
    const payout: TeamPayout = {
      payoutId: row.id,
      jobId: row.jobId,
      title: row.jobId ? (titles.get(row.jobId)?.title ?? 'Job') : visits.get(row.homeVisitId!)!,
      statementNumber: row.statementNumber,
      netPence: row.netPence,
      status: row.status,
      day,
    };
    return { order: `${day}|${String(row.statementNumber).padStart(10, '0')}`, payout };
  });
  const unpaid = (status: TeamPayout['status']) => status !== 'paid' && status !== 'reversed';
  const finished = await deskPayouts(scope, now, partyId);
  const settled = pageOf(
    statements.filter((entry) => !unpaid(entry.payout.status)),
    after,
  );
  return {
    toCome: [
      ...finished.jobs
        .filter((job) => job.money.payoutId === null)
        .map((job) => ({
          jobId: job.jobId,
          title: job.title,
          amountPence: job.money.approvedPayPence,
          blockers: job.money.blockers,
        })),
      ...finished.visits
        .filter((visit) => visit.money.payoutId === null)
        .map((visit) => ({
          jobId: null,
          homeVisitId: visit.visitId,
          title: `Home visit, ${visit.address}`,
          amountPence: visit.money.approvedPayPence,
          blockers: visit.money.blockers,
        })),
    ],
    goingOut: statements
      .filter((entry) => unpaid(entry.payout.status))
      .sort((a, b) => a.payout.statementNumber - b.payout.statementNumber)
      .map((entry) => entry.payout),
    statements: { ...settled, rows: settled.rows.map((entry) => entry.payout) },
  };
}
