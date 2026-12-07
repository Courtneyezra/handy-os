/**
 * The landlord's signed-in page (`myLandlord…` in `API_ROUTES`): their repairs, homes, visits, costs
 * and papers. Every route reads the landlord from who is signed in, never from the address.
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./vocabulary, ./api-home-visits, ./api-landlords,
 * ./api-home-file and zod.
 */
import { z } from 'zod';
import { LandlordBookVisitRequest, OpenVisit } from './api-home-visits';
import {
  AddItemRequest,
  HomeFileView,
  PrepareItemPhotoRequest,
  PreparedItemPhotoView,
  SetPlaceRequest,
} from './api-home-file';
import { AddHomeRequest, HomeAddedView, LandlordDoneView } from './api-landlords';
import {
  HOME_CHECK_KINDS,
  HOME_ISSUE_TITLE_MAX,
  HOME_CHECK_STATES,
  HOME_PAPER_KINDS,
  HOME_VISIT_SLOTS,
} from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const day = z.iso.date();
const pence = z.number().int();

/** The words of a landlord's sign-in invitation, by text or email: `{{1}}` first name, `{{2}}` link. */
export const LANDLORD_INVITATION_WORDS =
  'Hi {{1}}, your homes page with Handy Services is ready: repairs, visits, costs and papers in one place. Sign in here: {{2}}';

/** How long before a paper's date the page calls it due: a gas check can be done two months early. */
export const HOME_PAPER_DUE_DAYS = 60;

/** The largest paper taken. */
export const HOME_PAPER_MAX_BYTES = 10 * 1024 * 1024;
export const HOME_PAPER_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;

/**
 * Where a repair stands for the landlord who pays for it:
 *
 *   with_handy    reported, and Handy is working out the price or the next step
 *   needs_yes     the price waits for their approval, or finished work waits for their confirmation
 *   booked        paid for, and booked or under way
 *   done          finished and confirmed
 */
export const LANDLORD_REPAIR_STATES = ['needs_yes', 'with_handy', 'booked', 'done'] as const;
export type LandlordRepairState = (typeof LANDLORD_REPAIR_STATES)[number];

/** The four steps of a repair's bar. */
export const LANDLORD_REPAIR_STEPS = ['reported', 'priced', 'booked', 'done'] as const;
export type LandlordRepairStep = (typeof LANDLORD_REPAIR_STEPS)[number];

export const MyRepair = z.object({
  jobId: id,
  title: z.string(),
  propertyId: id,
  address: z.string(),
  state: z.enum(LANDLORD_REPAIR_STATES),
  /** The furthest step reached. */
  step: z.enum(LANDLORD_REPAIR_STEPS),
  /** Null on a repair the landlord asked for themselves. `mobile` is null once they have moved out. */
  tenant: z.object({ name: z.string(), mobile: z.string().nullable(), movedOut: z.boolean() }).nullable(),
  reportedAt: at,
  /** The price waiting for approval. `lapsed`: its price lock ran out, and the link offers a new one. */
  price: z
    .object({
      totalPence: pence,
      days: z.array(z.object({ day, slot: z.enum(HOME_VISIT_SLOTS).nullable() })),
      lapsed: z.boolean(),
    })
    .nullable(),
  /** The quote's own page, where the price is approved and paid, and finished work confirmed. */
  quotePath: z.string().nullable(),
  /** Finished work waiting for the landlord to confirm it. */
  toConfirm: z.boolean(),
  booking: z.object({ day: day.nullable(), handyman: z.string().nullable() }).nullable(),
  paidPence: pence,
  invoicePence: pence.nullable(),
  /** When the landlord confirmed the finished work, or else when it was finished. */
  finishedAt: at.nullable(),
  confirmed: z.boolean(),
});
export type MyRepair = z.infer<typeof MyRepair>;

export const MyPaper = z.object({
  paperId: id,
  kind: z.enum(HOME_PAPER_KINDS),
  dueOn: day,
  /** Within `HOME_PAPER_DUE_DAYS` of its date, or past it. */
  due: z.boolean(),
  overdue: z.boolean(),
  /** A short-lived address of the file; null while it cannot be read. */
  url: z.string().nullable(),
});
export type MyPaper = z.infer<typeof MyPaper>;

export const MyHome = z.object({
  propertyId: id,
  address: z.string(),
  tenants: z.array(z.object({ name: z.string(), mobile: z.string().nullable() })),
  openRepairs: z.number().int().nonnegative(),
  /** Of each kind, the one that runs out last; soonest date first. */
  papers: z.array(MyPaper),
  /** What was paid for repairs here this calendar year. */
  yearPence: pence,
  file: HomeFileView,
});
export type MyHome = z.infer<typeof MyHome>;

export const MyVisit = z.object({
  propertyId: id,
  address: z.string(),
  /** The home's visit waiting for a day or booked; null while there is none. */
  open: OpenVisit.nullable(),
  /** The last finished visit. */
  last: z
    .object({
      finishedAt: at,
      checks: z.array(
        z.object({
          kind: z.enum(HOME_CHECK_KINDS),
          name: z.string(),
          state: z.enum(HOME_CHECK_STATES),
          note: z.string(),
        }),
      ),
    })
    .nullable(),
});
export type MyVisit = z.infer<typeof MyVisit>;

/** One payment for a repair, as the costs download lists it. */
export const MyCost = z.object({
  paidOn: day,
  address: z.string(),
  repair: z.string(),
  invoiceNumber: z.number().int(),
  amountPence: pence,
});
export type MyCost = z.infer<typeof MyCost>;

/**
 * What a home's tenants reported that needed no call-out. `sorted`: the tenant put it right with a
 * safe fix and said so. `reopened`: the fix did not hold and it became a repair. `tenant` is a first
 * name, or null once the tenant has gone.
 */
export const MySortedIssue = z.object({
  issueId: id,
  propertyId: id,
  address: z.string(),
  title: z.string().max(HOME_ISSUE_TITLE_MAX),
  tenant: z.string().nullable(),
  sortedAt: at,
  reopened: z.boolean(),
});
export type MySortedIssue = z.infer<typeof MySortedIssue>;

/** A request that can wait, on a home's list: `next_visit` once it rides the home's next visit. */
export const MyWish = z.object({
  issueId: id,
  propertyId: id,
  address: z.string(),
  title: z.string().max(HOME_ISSUE_TITLE_MAX),
  tenant: z.string().nullable(),
  askedAt: at,
  state: z.enum(['wished', 'next_visit', 'priced']),
  /** The repair a priced wish became. */
  jobId: id.nullable(),
});
export type MyWish = z.infer<typeof MyWish>;

export const MyLandlordView = z.object({
  name: z.string(),
  business: z.string(),
  /** A manager's homes name their owner. */
  manager: z.boolean(),
  /** The business's WhatsApp number, for Ask Handy; null while it has none. */
  whatsapp: z.string().nullable(),
  /** Those needing a yes first, then the newest. */
  repairs: z.array(MyRepair),
  homes: z.array(MyHome),
  visits: z.array(MyVisit),
  /** Every payment for a repair, newest first. */
  costs: z.array(MyCost),
  /** Issues tenants put right with a safe fix, newest first. */
  sorted: z.array(MySortedIssue),
  /** Requests that can wait, newest first. */
  wishes: z.array(MyWish),
});
export type MyLandlordView = z.infer<typeof MyLandlordView>;

export const MyRepairDetail = z.object({
  repair: MyRepair,
  whatsapp: z.string().nullable(),
  /**
   * The tenant's chat about this repair, oldest first. A call carries no words. `withheld`: words that
   * may be about the landlord, which Handy keeps to itself.
   */
  messages: z.array(
    z.object({
      from: z.enum(['tenant', 'handy']),
      at,
      kind: z.enum(['message', 'call', 'withheld']),
      body: z.string(),
    }),
  ),
  /** Why no message is listed: the tenant has not been told that their landlord sees them. */
  messagesHeld: z.enum(['tenant_not_welcomed']).nullable(),
  photos: z.array(z.object({ url: z.string(), media: z.enum(['photo', 'video']) })),
  invoice: z.object({ number: z.number().int(), totalPence: pence, url: z.string().nullable() }).nullable(),
});
export type MyRepairDetail = z.infer<typeof MyRepairDetail>;

export const PreparePaperRequest = z.strictObject({
  contentType: z.enum(HOME_PAPER_TYPES),
  byteLength: z.number().int().positive().max(HOME_PAPER_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type PreparePaperRequest = z.infer<typeof PreparePaperRequest>;

export const PreparedPaperView = z.object({
  documentId: id,
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()),
});
export type PreparedPaperView = z.infer<typeof PreparedPaperView>;

export const AddPaperRequest = z.strictObject({ documentId: id, kind: z.enum(HOME_PAPER_KINDS), dueOn: day });
export type AddPaperRequest = z.infer<typeof AddPaperRequest>;

export const LandlordInviteView = z.object({
  /** Whether the invitation's message left. */
  sent: z.boolean(),
  expiresAt: at,
});
export type LandlordInviteView = z.infer<typeof LandlordInviteView>;

/** The landlord's own page and what Ben does for it, as routes. */
export const LANDLORD_PAGE_ROUTES = {
  myLandlord: { path: '/v1/landlord', anyOf: ['approvals.decide_own_properties'], response: MyLandlordView },
  myRepair: {
    path: '/v1/landlord/repairs/:jobId',
    anyOf: ['approvals.decide_own_properties'],
    response: MyRepairDetail,
  },
  myAddHome: {
    path: '/v1/landlord/homes',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: AddHomeRequest,
    response: HomeAddedView,
  },
  myBookVisit: {
    path: '/v1/landlord/visits',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: LandlordBookVisitRequest,
    response: LandlordDoneView,
  },
  myWishNextVisit: {
    path: '/v1/landlord/wishes/:issueId/next-visit',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    response: LandlordDoneView,
  },
  /** Get a price for a wish, or for a sorted issue whose fix did not hold. */
  myIssueRepair: {
    path: '/v1/landlord/issues/:issueId/repair',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    response: LandlordDoneView,
  },
  myWishDismiss: {
    path: '/v1/landlord/wishes/:issueId/dismiss',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    response: LandlordDoneView,
  },
  deskInviteLandlord: {
    path: '/v1/desk/landlords/:landlordId/invitation',
    method: 'POST',
    anyOf: ['landlords.manage'],
    response: LandlordInviteView,
  },
  deskPreparePaper: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/papers/upload',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: PreparePaperRequest,
    response: PreparedPaperView,
  },
  deskAddPaper: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/papers',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: AddPaperRequest,
    response: LandlordDoneView,
  },
  myHomeSetPlace: {
    path: '/v1/landlord/homes/:propertyId/places',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: SetPlaceRequest,
    response: LandlordDoneView,
  },
  myHomePrepareItemPhoto: {
    path: '/v1/landlord/homes/:propertyId/items/photo',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: PrepareItemPhotoRequest,
    response: PreparedItemPhotoView,
  },
  deskHomePrepareItemPhoto: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/items/photo',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: PrepareItemPhotoRequest,
    response: PreparedItemPhotoView,
  },
  myHomeAddItem: {
    path: '/v1/landlord/homes/:propertyId/items',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: AddItemRequest,
    response: LandlordDoneView,
  },
  myHomeRemoveItem: {
    path: '/v1/landlord/homes/:propertyId/items/:itemId/remove',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    response: LandlordDoneView,
  },
  deskHomeSetPlace: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/places',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: SetPlaceRequest,
    response: LandlordDoneView,
  },
  deskHomeAddItem: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/items',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: AddItemRequest,
    response: LandlordDoneView,
  },
  deskHomeRemoveItem: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/items/:itemId/remove',
    method: 'POST',
    anyOf: ['landlords.manage'],
    response: LandlordDoneView,
  },
} as const;
