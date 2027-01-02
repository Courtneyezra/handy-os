/**
 * Two visits (HAO-876, Part 4): the placement of a job no single handyman can do, when no team day is open
 * to the customer, as two visits on two days with a drying wait between them where the work needs one.
 * Off by default (`allocation.two_visits`); nothing calls this yet. The picker, the quote, the hold and
 * checkout will ask it later, so a day offered, quoted and held is one answer.
 *
 * `placeTwoVisits` only reads: it answers whether a day and the part of it the customer agreed can be
 * booked as two visits, and if so which half the lead takes, which day and half the partner takes, and
 * the wait between the two. Every time in it comes from the diary's own periods for each handyman and
 * day (their hours and lunch gap), never the standard day.
 */
import { customerWindow, type CustomerWindow } from '@handy-os/domain';
import { type DiarySlot } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';
import {
  addDays,
  bookedStart,
  jobNeeds,
  keptToTenantDays,
  leadDayEmpty,
  partnerHalves,
  quoteDiary,
  SECOND_VISIT_WINDOW_DAYS,
  SLOT_CAPACITY_MIN,
  ukDay,
  visitFinish,
  workingHoursOn,
} from '@handy-os/scheduling';
import { barEnds, packerSettings } from './allocation';
import { packedPlaceOrder } from './day';
import { placeAccepts } from './places';
import { readTwoVisits } from './settings';
import { sharedPlansFor, teamDiaryDates, type TeamSplitPlan } from './team-days';

const HOUR = 3_600_000;

/**
 * Whether two visits may be sold on this booking: Pick a Day, and the days a tenant gave, never Let us
 * pick, Priority or an emergency's any-day booking. Decided at the first attempt and kept on the claim.
 */
export const twoVisitsSold = (sale: {
  tier?: string | null;
  priorityThrough?: string | null;
  flexThrough?: string | null;
  anyDay?: boolean;
}): boolean =>
  !sale.anyDay &&
  !sale.priorityThrough &&
  !sale.flexThrough &&
  (sale.tier === undefined || sale.tier === null || sale.tier === 'pick_a_day');

/**
 * The customer's window for a job. A done-by date is a hard end: the window's own two-day minimum does
 * not move it, for it bounds both visits.
 */
export async function windowFor(scope: BusinessScope, jobId: string, now: Date): Promise<CustomerWindow> {
  const { customerTimeframe } = await jobNeeds(scope, jobId);
  const window = customerWindow(customerTimeframe, ukDay(now));
  const byDate = customerTimeframe?.urgency === 'by_date' ? customerTimeframe.byDate : undefined;
  return byDate && byDate < window.through ? { ...window, through: byDate, whole: false } : window;
}

/** Whether the customer may book this day and part of it: the days a tenant gave bind a tenant's repair. */
async function offered(scope: BusinessScope, jobId: string, day: string, slot: DiarySlot): Promise<boolean> {
  const kept = await keptToTenantDays(scope, jobId, {
    dates: [{ day, slots: [slot] }],
    nextWorkingDay: null,
  });
  return kept.dates.length > 0;
}

/**
 * The parts of the day the lead may take for the part the customer agreed, among the lead's open parts, in
 * the order they are tried: a half agreed is that half alone; a whole day agreed for a half's work may be
 * either half; more than a half's work is the whole day, and never for a half agreed.
 */
export function leadHalvesFor(sold: DiarySlot, leadMinutes: number, open: readonly DiarySlot[]): DiarySlot[] {
  if (sold === 'evening') return [];
  if (leadMinutes > SLOT_CAPACITY_MIN.am)
    return sold === 'full_day' && open.includes('full_day') ? ['full_day'] : [];
  const wanted: DiarySlot[] = sold === 'full_day' ? ['am', 'pm'] : [sold];
  return wanted.filter((half) => open.includes(half));
}

export type TwoVisitsRefusal =
  | 'switch_off'
  | 'no_split'
  | 'team_day_open'
  | 'outside_window'
  | 'not_offered'
  | 'no_lead_half'
  | 'no_partner_half'
  | 'dependency_unclear';

interface Visit {
  day: string;
  slot: DiarySlot;
  start: Date;
  finish: Date;
}

export type TwoVisitsPlacement =
  | { bookable: false; reason: TwoVisitsRefusal }
  | {
      bookable: true;
      plan: TeamSplitPlan;
      /** The part of the customer's agreed slot the lead's booking holds. */
      lead: Visit;
      partner: Visit;
      /** Which visit comes first. */
      first: 'lead' | 'partner';
      /**
       * Hours from the first visit's finish to the second's start. The partner's start is its half's opening
       * and its finish the end of the work it may already hold plus this job's, the bounds the packer's
       * insertion cannot pass, so the wait is never more than the real gap.
       */
      waitHours: number;
      /** The hours the earlier visit's work must dry; never more than `waitHours`. */
      dryingHours: number;
    };

/**
 * Whether the customer may book `day` in the part of it she agreed (`sold`) as two visits, and how.
 * `minutes`: the whole job's, for the team-day check. `ignoreBookingId`: the job's own held place, read past.
 *
 * Order of the tests: the switch; a split between two handymen whose lead can be held; no team day the
 * customer may book and a lead can hold anywhere in her window (a team day always wins); the lead's day
 * inside the window; a lead with nothing else that day, not barred, in a half of the agreed slot that the
 * days a tenant gave allow as it stands; and a partner's visit within a week either side, on another day
 * inside the window, the tenant's days and the packer's fit, that respects the recorded order between the
 * visits and the drying wait. Every lead half of every lead is tried in turn, the first that works answers.
 */
export async function placeTwoVisits(
  scope: BusinessScope,
  jobId: string,
  at: { day: string; sold: DiarySlot; minutes: number; ignoreBookingId?: string },
  now: Date,
): Promise<TwoVisitsPlacement> {
  const refuse = (reason: TwoVisitsRefusal): TwoVisitsPlacement => ({ bookable: false, reason });
  if ((await readTwoVisits(scope)) === 'off') return refuse('switch_off');
  const packer = await packerSettings(scope);
  const barOf = (leadPartyId: string) => barEnds(scope, leadPartyId, now, packer);
  const plans = (
    await sharedPlansFor(scope, jobId, now, async (leadPartyId) => {
      const bar = await barOf(leadPartyId);
      if (!bar) return true;
      const window = await workingHoursOn(scope, leadPartyId, at.day, now, at.ignoreBookingId);
      return bar <= bookedStart(at.day, 'pm', window);
    })
  )?.filter((plan) => plan.leadDiaryMinutes <= SLOT_CAPACITY_MIN.full_day);
  if (!plans?.length) return refuse('no_split');
  const window = await windowFor(scope, jobId, now);
  if (await teamDayOpen(scope, jobId, at.minutes, now, window)) return refuse('team_day_open');
  if (at.day > window.through || at.day <= ukDay(now)) return refuse('outside_window');
  let reason: TwoVisitsRefusal = 'no_lead_half';
  for (const plan of plans) {
    if (
      !(await leadDayEmpty(
        scope,
        { leadPartyId: plan.leadPartyId, day: at.day, ignoreBookingId: at.ignoreBookingId },
        now,
      ))
    )
      continue;
    const { dates } = await quoteDiary(
      scope,
      plan.leadPartyId,
      plan.leadDiaryMinutes,
      now,
      at.ignoreBookingId,
    );
    const open = (dates.find((date) => date.day === at.day)?.slots ?? []) as DiarySlot[];
    const leadWindow = await workingHoursOn(scope, plan.leadPartyId, at.day, now, at.ignoreBookingId);
    const bar = await barOf(plan.leadPartyId);
    const order = await recordedOrder(scope, jobId, plan);
    if (order === 'unclear') {
      reason = 'dependency_unclear';
      continue;
    }
    for (const half of leadHalvesFor(at.sold, plan.leadDiaryMinutes, open)) {
      const start = bookedStart(at.day, half, leadWindow);
      if (bar && bar > start) continue;
      if (!(await offered(scope, jobId, at.day, half))) {
        if (reason === 'no_lead_half') reason = 'not_offered';
        continue;
      }
      const lead: Visit = {
        day: at.day,
        slot: half,
        start,
        finish: visitFinish(at.day, half, plan.leadDiaryMinutes, leadWindow),
      };
      const partner = await partnerVisit(
        scope,
        jobId,
        plan,
        lead,
        order,
        now,
        window,
        packer,
        at.ignoreBookingId,
      );
      if (!partner) {
        reason = 'no_partner_half';
        continue;
      }
      const first = partner.start < lead.start ? 'partner' : 'lead';
      const [earlier, later] = first === 'lead' ? [lead, partner] : [partner, lead];
      return {
        bookable: true,
        plan,
        lead,
        partner,
        first,
        waitHours: (later.start.getTime() - earlier.finish.getTime()) / HOUR,
        dryingHours: first === 'lead' ? plan.leadDryingHours : plan.partnerDryingHours,
      };
    }
  }
  return refuse(reason);
}

/**
 * Whether a team day is open to this customer anywhere in her window: one she may book (the days a tenant
 * gave, for a tenant's repair) and whose lead, not barred, has the lead's part of the day open. Two visits
 * are the fallback for a window with none, so one such day, on any part of the day, rules them out.
 */
async function teamDayOpen(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  window: CustomerWindow,
): Promise<boolean> {
  const kept = await keptToTenantDays(scope, jobId, {
    dates: await teamDiaryDates(scope, jobId, minutes, now, false, true),
    nextWorkingDay: null,
  });
  return kept.dates.some((date) => date.day <= window.through);
}

/**
 * The order the job's recorded tasks fix between the two visits: a task that depends on another is done
 * after it. A task belongs to the visit whose lines hold all of its trades and none of the other's; a
 * dependency between visits whose tasks cannot be placed that way, or that runs both ways, is unclear, and
 * the split is refused rather than guessed. Null when nothing recorded ties the visits.
 */
async function recordedOrder(
  scope: BusinessScope,
  jobId: string,
  plan: TeamSplitPlan,
): Promise<'lead' | 'partner' | 'unclear' | null> {
  const { tasks, taskDependencies } = schema;
  const rows = await scope.tx
    .select({ taskId: taskDependencies.taskId, dependsOnTaskId: taskDependencies.dependsOnTaskId })
    .from(taskDependencies)
    .innerJoin(
      tasks,
      and(eq(tasks.businessId, taskDependencies.businessId), eq(tasks.id, taskDependencies.taskId)),
    )
    .where(eq(tasks.jobId, jobId));
  if (!rows.length) return null;
  const ids = [...new Set(rows.flatMap((row) => [row.taskId, row.dependsOnTaskId]))];
  const found = await scope.tx
    .select({ id: tasks.id, trade: tasks.trade, requiredSkills: tasks.requiredSkills })
    .from(tasks)
    .where(inArray(tasks.id, ids));
  const sideOf = new Map<string, 'lead' | 'partner' | null>();
  for (const task of found) {
    const trades = [...task.requiredSkills, ...(task.trade ? [task.trade] : [])];
    const lead = trades.some((trade) => plan.leadSkills.includes(trade));
    const partner = trades.some((trade) => plan.partnerSkills.includes(trade));
    sideOf.set(task.id, lead === partner ? null : lead ? 'lead' : 'partner');
  }
  const firsts = new Set<'lead' | 'partner'>();
  for (const { taskId, dependsOnTaskId } of rows) {
    const after = sideOf.get(taskId) ?? null;
    const before = sideOf.get(dependsOnTaskId) ?? null;
    if (after === null || before === null) return 'unclear';
    if (after !== before) firsts.add(before);
  }
  if (firsts.size === 0) return null;
  return firsts.size === 1 ? [...firsts][0]! : 'unclear';
}

/**
 * The partner's visit for a lead visit: among the halves the partner's diary can take within a week either
 * side of the lead's day, on a different day inside the customer's window and the days a tenant gave, the
 * one the day packer likes best (fullest diary first while the packer is off) among those it accepts. The
 * order is the recorded one between the visits, else work that must dry sets it: the lead's lines first
 * when they need drying, else the partner's first when theirs do, and the later visit starts no sooner than
 * the drying hours of the earlier side after its finish, each on its own day's real hours. A partner's half
 * that already holds work finishes no sooner than that work and this job's minutes together, and starts no
 * sooner than its opening, whichever way the packer inserts it. With nothing to dry or order, either may go
 * first.
 */
async function partnerVisit(
  scope: BusinessScope,
  jobId: string,
  plan: TeamSplitPlan,
  lead: Visit,
  order: 'lead' | 'partner' | null,
  now: Date,
  window: CustomerWindow,
  packer: Awaited<ReturnType<typeof packerSettings>>,
  ignoreBookingId?: string,
): Promise<Visit | null> {
  const today = ukDay(now);
  const partnerFirst = order
    ? order === 'partner'
    : plan.partnerDryingHours > 0 && plan.leadDryingHours === 0;
  const halves = await partnerHalves(
    scope,
    {
      partnerPartyId: plan.partnerPartyId,
      from: [addDays(lead.day, -SECOND_VISIT_WINDOW_DAYS), addDays(today, 1)].sort().at(-1)!,
      through: addDays(lead.day, SECOND_VISIT_WINDOW_DAYS),
      minutes: plan.partnerDiaryMinutes,
      ...(ignoreBookingId ? { ignoreBookingId } : {}),
    },
    now,
  );
  const visits = halves
    .filter((half) => half.day !== lead.day && half.day > today && half.day <= window.through)
    .map((half) => ({
      ...half,
      visit: {
        day: half.day,
        slot: half.slot as DiarySlot,
        start: bookedStart(half.day, half.slot, half.window),
        finish: visitFinish(half.day, half.slot, half.bookedMinutes + plan.partnerDiaryMinutes, half.window),
      },
    }))
    .filter(({ visit }) =>
      partnerFirst
        ? lead.start.getTime() >= visit.finish.getTime() + plan.partnerDryingHours * HOUR
        : order === 'lead' || visit.start >= lead.start
          ? visit.start.getTime() >= lead.finish.getTime() + plan.leadDryingHours * HOUR
          : plan.leadDryingHours === 0,
    );
  const gap = (day: string) => Math.abs(Date.parse(day) - Date.parse(lead.day));
  visits.sort(
    (a, b) => b.bookedMinutes - a.bookedMinutes || gap(a.day) - gap(b.day) || a.day.localeCompare(b.day),
  );
  const ranked = packer
    ? await packedPlaceOrder(
        scope,
        jobId,
        [plan.partnerPartyId],
        visits.map((item) => ({ ...item, minutes: plan.partnerDiaryMinutes })),
        now,
        packer.strategy,
      )
    : visits;
  for (const { visit } of ranked) {
    if (!(await offered(scope, jobId, visit.day, visit.slot))) continue;
    const accepted = await placeAccepts(
      scope,
      jobId,
      plan.partnerPartyId,
      {
        onDay: visit.day,
        minutes: plan.partnerDiaryMinutes,
        slot: visit.slot === 'am' || visit.slot === 'pm' ? visit.slot : undefined,
        accept: visit.slot,
      },
      now,
      packer,
    );
    if (accepted) return visit;
  }
  return null;
}
