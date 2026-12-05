/**
 * The desk's Team tab: the handymen, and one handyman's history in six tabs (Now, Jobs, Pick-ups,
 * Feedback, Pay, Details). Each tab is one read, and a history comes a page at a time. Details has no
 * read of its own: it is the handyman's record (`deskHandymen`) and diary (`handymanAvailability`).
 *
 * About a customer, what leaves here is a job's title, its postcode district, and the words written
 * about the work with every contact detail and the customer's name taken out. The objects are strict
 * so a contact detail cannot be added to an answer without changing this file.
 */
import { z } from 'zod';
import { HomeDistrict } from './api-desk-home';
import { EXCEPTION_KINDS, EXCEPTION_RESOLUTIONS } from './exceptions';
import { IsoDate, PAYOUT_STATUSES } from './money';

const id = z.uuid();
const at = z.iso.datetime();
const count = z.number().int().nonnegative();
const pence = z.number().int().nonnegative();
const minutes = z.number().int().positive();
// No limit: a job's title is all its quote lines, and one refused title fails the whole read.
const title = z.string();
const job = { jobId: id, title, district: HomeDistrict.nullable() };

/** How many rows of a history one answer carries. */
export const TEAM_PAGE = 20;

/** The days the five numbers at the head of a handyman's record cover. */
export const TEAM_NUMBERS_DAYS = 30;

/** What a handyman is doing today, from his live jobs and his diary. */
export const TEAM_DOING = ['on_site', 'on_the_way', 'booked_today', 'free_today', 'off_today'] as const;
export type TeamDoing = (typeof TEAM_DOING)[number];

export const TeamHandyman = z.strictObject({
  partyId: id,
  name: z.string(),
  doing: z.enum(TEAM_DOING),
  /** Booked halves over the halves he works this week; null when he works none. */
  bookedPercent: z.number().int().min(0).max(100).nullable(),
  approvedAt: at.nullable(),
  insuredUntil: IsoDate.nullable(),
});
export type TeamHandyman = z.infer<typeof TeamHandyman>;

/** A paid job up for grabs that no handyman has picked up. */
export const TeamUnpicked = z.strictObject({
  ...job,
  /** When it was paid for, or put back up; null for a paid job that was never put up. */
  since: at.nullable(),
});
export type TeamUnpicked = z.infer<typeof TeamUnpicked>;

export const DeskTeamView = z.strictObject({
  at,
  /** In name order. */
  handymen: z.array(TeamHandyman),
  /** The longest waiting first. */
  unpicked: z.array(TeamUnpicked),
});
export type DeskTeamView = z.infer<typeof DeskTeamView>;

export const DeskTeamRecordView = z.strictObject({
  partyId: id,
  name: z.string(),
  skills: z.array(z.string()),
  district: HomeDistrict.nullable(),
  numbers: z.strictObject({
    days: z.literal(TEAM_NUMBERS_DAYS),
    jobsDone: count,
    /** Of the paid jobs he was told about in these days, how many he picked up. */
    pickedUp: count,
    toldAbout: count,
    givenBack: count,
    /** Of the customers who said how it went, how many were happy. */
    happy: count,
    answered: count,
    /** His pay for the jobs done in these days. */
    payPence: pence,
  }),
});
export type DeskTeamRecordView = z.infer<typeof DeskTeamRecordView>;

/** Where one of his live jobs stands. `customer_waiting` is a message of the customer's waiting on him. */
export const TEAM_STANDINGS = [
  'customer_waiting',
  'on_site',
  'on_the_way',
  'checking',
  'booked',
  'quoted',
  'not_booked',
  'done',
] as const;
export type TeamStanding = (typeof TEAM_STANDINGS)[number];

export const TeamNowJob = z.strictObject({
  ...job,
  standing: z.enum(TEAM_STANDINGS),
  /** Ben's card about it; null for a job that needs nothing of him. */
  card: z
    .strictObject({
      exceptionId: z.string().min(1),
      kind: z.enum(EXCEPTION_KINDS),
      reason: z.string().nullable(),
    })
    .nullable(),
  /** Since when Ben's card or the customer's message has waited. */
  since: at.nullable(),
  bookedDay: IsoDate.nullable(),
});
export type TeamNowJob = z.infer<typeof TeamNowJob>;

export const DeskTeamNowView = z.strictObject({
  /** His jobs with a card of Ben's open (a note is not one), the most urgent first. */
  needsYou: z.array(TeamNowJob),
  /** The rest of his live jobs, booked soonest first. */
  withHim: z.array(TeamNowJob),
});
export type DeskTeamNowView = z.infer<typeof DeskTeamNowView>;

const page = <T extends z.ZodType>(row: T) =>
  z.strictObject({
    rows: z.array(row),
    /** Send it back as `after` for the next page; null on the last. */
    next: z.string().nullable(),
    /** How many rows come after this page. */
    more: count,
  });

export const TEAM_JOB_OUTCOMES = [
  'done',
  'under_way',
  'booked',
  'not_booked',
  'given_back',
  'moved',
  'cancelled',
] as const;
export type TeamJobOutcome = (typeof TEAM_JOB_OUTCOMES)[number];

/**
 * How a job became his:
 *
 *   picked_up        he picked it up
 *   picked_day       he picked the day of a flexible job
 *   booked_straight  paying for it booked it to him, as the holder of the day
 *   given            Ben gave it to him
 *   own_quote        before Handy priced jobs: he priced it himself
 *   offered          before Handy priced jobs: it was offered to him
 */
export const TEAM_JOB_HOWS = [
  'picked_up',
  'picked_day',
  'booked_straight',
  'given',
  'own_quote',
  'offered',
] as const;
export type TeamJobHow = (typeof TEAM_JOB_HOWS)[number];

export const TeamJobRow = z.strictObject({
  ...job,
  /** When it was done or given up, or the day it is booked for; else when he got it. */
  day: IsoDate,
  outcome: z.enum(TEAM_JOB_OUTCOMES),
  how: z.enum(TEAM_JOB_HOWS),
  beforeHandyPricing: z.boolean(),
  allowedMinutes: minutes.nullable(),
  /** From his arrived tap to his complete tap; null without both. */
  takenMinutes: minutes.nullable(),
  /** His pay for it; null when it pays him nothing, or no pay is set yet. */
  payPence: pence.nullable(),
});
export type TeamJobRow = z.infer<typeof TeamJobRow>;

export const DeskTeamJobsView = page(TeamJobRow);
export type DeskTeamJobsView = z.infer<typeof DeskTeamJobsView>;

/**
 * What came of telling him about a paid job:
 *
 *   picked_up       he picked it up
 *   given_back      it was his, and he gave it back
 *   another_first   another handyman picked it up first
 *   no_answer       it closed with nobody picking it up
 *   up_for_grabs    it is still up, and he has not picked it up
 *   given           Ben gave it to him
 *   booked          paying for it booked it to him, as the holder of the day
 *   went_to_another it went to another handyman without that handyman picking it up
 */
export const TEAM_PICKUP_OUTCOMES = [
  'picked_up',
  'given_back',
  'another_first',
  'no_answer',
  'up_for_grabs',
  'given',
  'booked',
  'went_to_another',
] as const;
export type TeamPickupOutcome = (typeof TEAM_PICKUP_OUTCOMES)[number];

export const TeamPickupRow = z.strictObject({
  ...job,
  /** The day he was first told about it. */
  day: IsoDate,
  outcome: z.enum(TEAM_PICKUP_OUTCOMES),
  /** From the message about it to his picking it up. */
  pickedUpInMinutes: count.nullable(),
  /** How many days before the job's day he gave it back; 0 is on the day or after. */
  daysBefore: count.nullable(),
});
export type TeamPickupRow = z.infer<typeof TeamPickupRow>;

export const DeskTeamPickupsView = page(TeamPickupRow);
export type DeskTeamPickupsView = z.infer<typeof DeskTeamPickupsView>;

export const TEAM_FEEDBACK_KINDS = ['happy', 'not_happy', 'complaint', 'late_start'] as const;
export type TeamFeedbackKind = (typeof TEAM_FEEDBACK_KINDS)[number];

export const TeamFeedbackRow = z.strictObject({
  ...job,
  key: z.string().min(1),
  day: IsoDate,
  kind: z.enum(TEAM_FEEDBACK_KINDS),
  /** What the customer said when not happy, or what was written when a complaint was settled. */
  words: z.string().nullable(),
  /** How a complaint was settled; null while it is open, and on every other kind. */
  resolution: z.enum(EXCEPTION_RESOLUTIONS).nullable(),
  /** For a late start: how long after the booked start he set off. */
  minutesLate: minutes.nullable(),
});
export type TeamFeedbackRow = z.infer<typeof TeamFeedbackRow>;

export const DeskTeamFeedbackView = page(TeamFeedbackRow);
export type DeskTeamFeedbackView = z.infer<typeof DeskTeamFeedbackView>;

export const TeamToCome = z.strictObject({
  /** Null for a home visit, which is not a job and names itself in `homeVisitId`. */
  jobId: id.nullable(),
  homeVisitId: id.optional(),
  title,
  amountPence: pence.nullable(),
  /** What still stands between the finished job and Ben's approval; empty when it is ready. */
  blockers: z.array(z.string()),
});
export type TeamToCome = z.infer<typeof TeamToCome>;

export const TeamPayout = z.strictObject({
  payoutId: id,
  /** Null on a home visit's statement. */
  jobId: id.nullable(),
  title,
  statementNumber: z.number().int().positive(),
  netPence: pence,
  status: z.enum(PAYOUT_STATUSES),
  /** The UK day it was approved while unpaid, and the day it was paid once it is. */
  day: IsoDate,
});
export type TeamPayout = z.infer<typeof TeamPayout>;

export const DeskTeamPayView = z.strictObject({
  /** Finished jobs and home visits with no statement yet. */
  toCome: z.array(TeamToCome),
  /** Approved and not yet paid. */
  goingOut: z.array(TeamPayout),
  /** Every statement already paid or undone, newest first. */
  statements: page(TeamPayout),
});
export type DeskTeamPayView = z.infer<typeof DeskTeamPayView>;

const history = <const T extends z.ZodType>(path: `/v1/desk/team/:partyId/${string}`, response: T) =>
  ({ path, anyOf: ['approvals.decide'], query: ['after'], response }) as const;

export const DESK_TEAM_ROUTES = {
  /** The handymen, what each is doing, and the paid jobs nobody has picked up. */
  deskTeamList: { path: '/v1/desk/team', anyOf: ['approvals.decide'], response: DeskTeamView },
  /** One handyman's heading and his five numbers. */
  deskTeamRecord: {
    path: '/v1/desk/team/:partyId',
    anyOf: ['approvals.decide'],
    response: DeskTeamRecordView,
  },
  deskTeamNow: { path: '/v1/desk/team/:partyId/now', anyOf: ['approvals.decide'], response: DeskTeamNowView },
  deskTeamJobs: history('/v1/desk/team/:partyId/jobs', DeskTeamJobsView),
  deskTeamPickups: history('/v1/desk/team/:partyId/pickups', DeskTeamPickupsView),
  deskTeamFeedback: history('/v1/desk/team/:partyId/feedback', DeskTeamFeedbackView),
  deskTeamPay: history('/v1/desk/team/:partyId/pay', DeskTeamPayView),
} as const;
