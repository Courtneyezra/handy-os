/**
 * Home visits: the handyman's checklist, Ben's and the landlord's choice of day, and the report a
 * link opens with no sign-in.
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./pay, ./vocabulary and zod.
 */
import { z } from 'zod';
import { DeskVisitPayView, JobPayView, ManualPayoutRequest } from './pay';
import {
  DOCUMENT_DURABILITIES,
  HOME_VISIT_VIDEO_MAX_BYTES,
  HOME_VISIT_VIDEO_TYPES,
  HOME_CHECK_KINDS,
  HOME_CHECK_STATES,
  HOME_PLACE_KINDS,
  HOME_VISIT_SLOTS,
  HOME_VISIT_STATUSES,
} from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const day = z.iso.date();
const slot = z.enum(HOME_VISIT_SLOTS);

/** What a narrated clip of one room gave: its state, a note, how it is kept and the things in it. */
export const RoomReading = z.object({
  /** A fix is the handyman's to record, so a reading is only good, needs work or not here. */
  state: z.enum(['good', 'needs_work', 'not_here']),
  note: z.string().max(1000),
  /** How well the room is looked after, 1 to 5, or null when the clip shows too little to say. */
  upkeep: z.number().int().min(1).max(5).nullable(),
  /** Things the room showed that belong in the home's inventory. */
  items: z
    .array(
      z.object({
        item: z.string().trim().min(1).max(80),
        make: z.string().trim().max(60),
        model: z.string().trim().max(60),
        year: z.number().int().min(1900).max(2100).nullable(),
      }),
    )
    .max(8),
  /** Where the clip says the stopcock, meters, fuse box, boiler and the like are, for the home's file. */
  places: z
    .array(
      z.object({
        kind: z.enum(HOME_PLACE_KINDS),
        where: z.string().trim().min(1).max(300),
        note: z.string().trim().max(300),
      }),
    )
    .max(HOME_PLACE_KINDS.length),
});
export type RoomReading = z.infer<typeof RoomReading>;

/** Handy's reading of a room's clip: for the handyman to confirm, never written to the checklist unasked. */
export const RoomDraft = RoomReading.extend({
  /** The clip this was read from; a newer clip leaves it behind. */
  videoId: id,
  /** What was said on the clip, word for word, kept with a find as the record it was priced from. */
  said: z.string().max(6000),
});
export type RoomDraft = z.infer<typeof RoomDraft>;

/**
 * Why a visit command was refused (422):
 *
 *   day_taken           nobody's diary can take the visit then any more
 *   not_open            the visit is finished, or already under way
 *   not_the_day         it is not the day the visit is booked on
 *   tenant_not_told     a tenant has not had a day's written notice of this visit
 *   not_started         the visit has not been started
 *   too_much_fixing     the small fixes would take more than the visit includes
 *   photo_missing       a photo that was named is not uploaded
 *   not_finished        something on the checklist is still missing
 *   name_missing        a room with no name, or one the checklist has already
 *   video_missing       a clip that was named is not uploaded, or is not of this visit
 *   no_draft            the room has no reading of its clip to confirm, or it is of an older clip
 *   no_tenant           the home has no tenant to score
 *   upkeep_off          the business has not switched the upkeep score on
 */
export const HOME_VISIT_REFUSALS = [
  'day_taken',
  'not_open',
  'not_the_day',
  'tenant_not_told',
  'not_started',
  'too_much_fixing',
  'photo_missing',
  'not_finished',
  'name_missing',
  'video_missing',
  'no_draft',
  'no_tenant',
  'upkeep_off',
] as const;
export type HomeVisitRefusal = (typeof HOME_VISIT_REFUSALS)[number];

export const VisitDay = z.object({ day, slot });
export type VisitDay = z.infer<typeof VisitDay>;

export const BookVisitRequest = z.strictObject({ day, slot });
export type BookVisitRequest = z.infer<typeof BookVisitRequest>;

/** A landlord picking a day, from their link. */
export const LandlordBookVisitRequest = z.strictObject({ visitId: id, day, slot });
export type LandlordBookVisitRequest = z.infer<typeof LandlordBookVisitRequest>;

export const VisitDoneView = z.object({ ok: z.literal(true) });

/** A home's open visit, as Ben and the landlord choose its day. */
export const OpenVisit = z.object({
  visitId: id,
  status: z.enum(HOME_VISIT_STATUSES),
  /** The home's first visit, offered when it joins; later ones are planned by themselves. */
  first: z.boolean(),
  dueOn: day,
  day: day.nullable(),
  slot: slot.nullable(),
  started: z.boolean(),
  /** The days it could be booked on, or moved to. Empty once it is under way. */
  options: z.array(VisitDay),
});
export type OpenVisit = z.infer<typeof OpenVisit>;

/** What Ben sees of a home's visits. */
export const DeskHomeVisits = z.object({
  open: OpenVisit.extend({
    handyman: z.string().nullable(),
    /** Whether everyone living there has had written notice of the booked day. */
    tenantsTold: z.boolean(),
    /** The booked day went by without the visit being started. */
    missed: z.boolean(),
  }).nullable(),
  done: z.array(
    z.object({
      visitId: id,
      finishedAt: at,
      reportSentAt: at.nullable(),
      findings: z.array(z.object({ name: z.string(), note: z.string(), jobId: id.nullable() })),
    }),
  ),
});
export type DeskHomeVisits = z.infer<typeof DeskHomeVisits>;

export const VisitReportLinkView = z.object({ url: z.string().min(1), expiresAt: at });
export type VisitReportLinkView = z.infer<typeof VisitReportLinkView>;

/** A visit in the handyman's work. */
export const HandymanVisitCard = z.object({
  visitId: id,
  address: z.string(),
  day,
  slot,
  finished: z.boolean(),
  /** What the visit earns him, before any deduction. */
  payPence: z.number().int().positive(),
  /** Finished and not yet paid: after tax once approved, before it until then. */
  owedPence: z.number().int().nonnegative(),
  /** What has reached him. */
  paidPence: z.number().int().nonnegative(),
});
export type HandymanVisitCard = z.infer<typeof HandymanVisitCard>;

const VisitPhoto = z.object({ documentId: id, url: z.string().nullable() }).nullable();

export const VisitCheck = z.object({
  checkId: id,
  kind: z.enum(HOME_CHECK_KINDS),
  name: z.string(),
  state: z.enum(HOME_CHECK_STATES).nullable(),
  note: z.string(),
  fixMinutes: z.number().int().nonnegative(),
  photo: VisitPhoto,
  before: VisitPhoto,
  after: VisitPhoto,
  /** The room's clip, and Handy's reading of it once it has one. */
  video: VisitPhoto,
  draft: RoomDraft.nullable(),
});
export type VisitCheck = z.infer<typeof VisitCheck>;

/** What a line of the checklist still needs before the visit can finish. */
export const VISIT_GAPS = ['answer', 'note', 'photo', 'before_photo', 'after_photo', 'fix_minutes'] as const;
export type VisitGap = (typeof VISIT_GAPS)[number];

export const HandymanVisitView = z.object({
  visitId: id,
  address: z.string(),
  day,
  slot,
  /** The tenants' first names. */
  tenants: z.array(z.string()),
  /** Why it cannot be started now; null when it can, or is already under way. */
  blocked: z.enum(['not_the_day', 'tenant_not_told']).nullable(),
  started: z.boolean(),
  finished: z.boolean(),
  fixMinutesUsed: z.number().int().nonnegative(),
  fixMinutesIncluded: z.number().int().positive(),
  checks: z.array(VisitCheck),
  /** The tenant's upkeep for the landlord: the score set, or the one Handy suggests from the clips. Null in a home nobody lives in. */
  upkeep: z.object({
    /** Whether the business has switched the score on: until it has, nothing is set, suggested or shown. */
    enabled: z.boolean(),
    score: z.number().int().min(1).max(5).nullable(),
    suggested: z.number().int().min(1).max(5).nullable(),
  }),
  missing: z.array(z.object({ checkId: id, name: z.string(), needs: z.array(z.enum(VISIT_GAPS)) })),
  /** What the landlord asked for in this visit's hour of fixes, and whether he has done it. */
  wishes: z.array(z.object({ issueId: id, title: z.string(), done: z.boolean() })),
  pay: JobPayView,
});
export type HandymanVisitView = z.infer<typeof HandymanVisitView>;

export const SaveVisitCheckRequest = z.strictObject({
  state: z.enum(HOME_CHECK_STATES),
  note: z.string().trim().max(1000),
  fixMinutes: z.number().int().min(0).max(60),
  photoId: id.nullable(),
  beforeId: id.nullable(),
  afterId: id.nullable(),
});
export type SaveVisitCheckRequest = z.infer<typeof SaveVisitCheckRequest>;

export const AddVisitRoomRequest = z.strictObject({ name: z.string().trim().min(1).max(60) });
export type AddVisitRoomRequest = z.infer<typeof AddVisitRoomRequest>;

export const VisitPhotoRequest = z.strictObject({
  contentType: z.string(),
  byteLength: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VisitPhotoRequest = z.infer<typeof VisitPhotoRequest>;

/** A room's clip: a phone video no longer than a minute and 20 MiB, narrated. */
export const VisitVideoRequest = z.strictObject({
  contentType: z.string(),
  byteLength: z.number().int().positive().max(HOME_VISIT_VIDEO_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VisitVideoRequest = z.infer<typeof VisitVideoRequest>;
export const isVisitVideoType = (type: string) =>
  HOME_VISIT_VIDEO_TYPES.some((allowed) => allowed === type.toLowerCase().split(';')[0]!.trim());

/** Confirms Handy's reading of a room as it stands: the handyman changes a room by answering it himself. */
export const ConfirmRoomDraftRequest = z.strictObject({});

export const SetUpkeepRequest = z.strictObject({ score: z.number().int().min(1).max(5) });
export type SetUpkeepRequest = z.infer<typeof SetUpkeepRequest>;

export const VisitPhotoStored = z.object({
  documentId: id,
  durability: z.enum(DOCUMENT_DURABILITIES),
  url: z.string().nullable(),
});

export const VisitPhotoUploadResult = z.union([
  z.object({ documentId: id, uploadUrl: z.string().min(1), headers: z.record(z.string(), z.string()) }),
  VisitPhotoStored,
]);
export type VisitPhotoUploadResult = z.infer<typeof VisitPhotoUploadResult>;

/** The report the landlord's link shows. */
export const VisitReportView = z.object({
  business: z.string(),
  address: z.string(),
  visitedOn: day,
  /** Null once no further visit is planned. */
  nextVisitDue: day.nullable(),
  checks: z.array(
    z.object({
      kind: z.enum(HOME_CHECK_KINDS),
      name: z.string(),
      state: z.enum(HOME_CHECK_STATES),
      note: z.string(),
      photos: z.array(z.object({ of: z.enum(['photo', 'before', 'after']), url: z.string() })),
      /** The clip of the room, when the handyman filmed it. */
      video: z.string().nullable(),
    }),
  ),
  /** How well the tenant looked after the home, 1 to 5. For the landlord only; null when nobody lives there or it was not scored. */
  upkeep: z.number().int().min(1).max(5).nullable(),
});
export type VisitReportView = z.infer<typeof VisitReportView>;

/** The characters of a report link's token, as a landlord link's. */
const REPORT_TOKEN = /^[A-Za-z0-9_-]{44}$/;

/** The page of the app a visit report's link opens. */
export const visitReportPath = (token: string): string => `/visit-report/${token}`;

/** The token in a report link's path, or null when the path is not one. */
export function visitReportTokenOf(pathname: string): string | null {
  const match = /^\/visit-report\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return match && REPORT_TOKEN.test(match[1]!) ? match[1]! : null;
}

/** Where the report page reads: this plus the token. No sign-in: the token is the credential. */
export const VISIT_REPORT_API_PATH = '/public/v1/visit-report';

const view = ['offers.respond', 'jobs.view_assigned'] as const;
const work = ['jobs.report_progress'] as const;

export const HOME_VISIT_ROUTES = {
  handymanVisit: { path: '/v1/handyman/visits/:visitId', anyOf: view, response: HandymanVisitView },
  handymanVisitStart: {
    path: '/v1/handyman/visits/:visitId/start',
    method: 'POST',
    anyOf: work,
    response: VisitDoneView,
  },
  handymanVisitRoom: {
    path: '/v1/handyman/visits/:visitId/rooms',
    method: 'POST',
    anyOf: work,
    body: AddVisitRoomRequest,
    response: VisitDoneView,
  },
  handymanVisitCheck: {
    path: '/v1/handyman/visits/:visitId/checks/:checkId',
    method: 'POST',
    anyOf: work,
    body: SaveVisitCheckRequest,
    response: VisitDoneView,
  },
  handymanVisitPhoto: {
    path: '/v1/handyman/visits/:visitId/photos',
    method: 'POST',
    anyOf: work,
    body: VisitPhotoRequest,
    response: VisitPhotoUploadResult,
  },
  handymanVisitPhotoStored: {
    path: '/v1/handyman/visits/:visitId/photos/:documentId',
    method: 'POST',
    anyOf: work,
    response: VisitPhotoStored,
  },
  handymanVisitVideo: {
    path: '/v1/handyman/visits/:visitId/videos',
    method: 'POST',
    anyOf: work,
    body: VisitVideoRequest,
    response: VisitPhotoUploadResult,
  },
  handymanVisitVideoStored: {
    path: '/v1/handyman/visits/:visitId/videos/:documentId',
    method: 'POST',
    anyOf: work,
    response: VisitPhotoStored,
  },
  handymanVisitCheckVideo: {
    path: '/v1/handyman/visits/:visitId/checks/:checkId/video',
    method: 'POST',
    anyOf: work,
    // A still of the clip, taken on the phone, is the room's photo and the photo of each item filed from it.
    body: z.strictObject({ videoId: id, stillId: id.optional() }),
    response: VisitDoneView,
  },
  handymanVisitConfirmRoom: {
    path: '/v1/handyman/visits/:visitId/checks/:checkId/confirm',
    method: 'POST',
    anyOf: work,
    body: ConfirmRoomDraftRequest,
    response: VisitDoneView,
  },
  handymanVisitUpkeep: {
    path: '/v1/handyman/visits/:visitId/upkeep',
    method: 'POST',
    anyOf: work,
    body: SetUpkeepRequest,
    response: VisitDoneView,
  },
  handymanVisitFinish: {
    path: '/v1/handyman/visits/:visitId/finish',
    method: 'POST',
    anyOf: work,
    response: VisitDoneView,
  },
  handymanVisitWishDone: {
    path: '/v1/handyman/visits/:visitId/wishes/:issueId/done',
    method: 'POST',
    anyOf: work,
    response: VisitDoneView,
  },
  handymanVisitCannotMake: {
    path: '/v1/handyman/visits/:visitId/cannot-make',
    method: 'POST',
    anyOf: work,
    response: VisitDoneView,
  },
  deskBookVisit: {
    path: '/v1/desk/visits/:visitId/book',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: BookVisitRequest,
    response: VisitDoneView,
  },
  deskUnbookVisit: {
    path: '/v1/desk/visits/:visitId/unbook',
    method: 'POST',
    anyOf: ['landlords.manage'],
    response: VisitDoneView,
  },
  deskVisitMoney: {
    path: '/v1/desk/visits/:visitId/money',
    anyOf: ['desk.view_all'],
    response: DeskVisitPayView,
  },
  /** Approve the handyman's payout for a finished visit. */
  signOffVisit: {
    path: '/v1/desk/visits/:visitId/sign-off',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: DeskVisitPayView,
  },
  recordManualVisitPayout: {
    path: '/v1/desk/visits/:visitId/manual-payout',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: ManualPayoutRequest,
    response: DeskVisitPayView,
  },
  deskVisitReportLink: {
    path: '/v1/desk/visits/:visitId/report-link',
    method: 'POST',
    anyOf: ['landlords.manage'],
    response: VisitReportLinkView,
  },
} as const;
