/**
 * The landlord's signed-in page (`myLandlord…` in `API_ROUTES`): their repairs, homes, visits, costs
 * and papers. Every route reads the landlord from who is signed in, never from the address.
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./vocabulary, ./api-home-visits, ./api-landlords,
 * ./api-home-file and zod.
 */
import { z } from 'zod';
import { LetRoomsCount } from './let-rooms';
import { LandlordBookVisitRequest, OpenVisit } from './api-home-visits';
import { LandlordRecapView } from './landlord-recap';
import {
  AddItemRequest,
  HomeFileView,
  PrepareItemPhotoRequest,
  PreparedItemPhotoView,
  SetPlaceRequest,
} from './api-home-file';
import {
  AddHomeListRequest,
  AddHomeRequest,
  HomeAddedView,
  HomeListView,
  LandlordDoneView,
} from './api-landlords';
import {
  HOME_CHECK_KINDS,
  HOME_ISSUE_TITLE_MAX,
  HOME_CHECK_STATES,
  HOME_PAPER_KINDS,
  HOME_VISIT_SLOTS,
  type HomePaperNotice,
  NIGHT_VISIT_STATUSES,
} from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const day = z.iso.date();
const pence = z.number().int();

/** The words of a landlord's sign-in invitation, by text or email: `{{1}}` first name, `{{2}}` link. */
export const LANDLORD_INVITATION_WORDS =
  'Hi {{1}}, your homes page with Handy Services is ready: repairs, visits, costs and papers in one place. Sign in here: {{2}}';

/**
 * What a landlord is told about a paper on the plan: `expiring` once it is within `HOME_PAPER_DUE_DAYS`
 * of running out, `filed` when a new one is kept, and `update_due` on day `RENTAL_UPDATE_REMINDER_DAY`
 * after that. The rental database wants an entry updated within `RENTAL_UPDATE_DAYS` of its information
 * changing (regulation 9(4) of the Private Rented Sector Database Regulations 2026 for a let dwelling's
 * entry; regulation 8 is the same duty for the landlord's own entry. Read on legislation.gov.uk in its
 * draft, ukdsi/2026/9780348286861, before the made version, SI 2026/1246).
 */
export const RENTAL_UPDATE_DAYS = 28;
export const RENTAL_UPDATE_REMINDER_DAY = 21;

/** `{{1}}` first name, `{{2}}` the home's page, `{{3}}` the paper, `{{4}}` the address, `{{5}}` the date it runs out. */
export const HOME_PAPER_WORDS: Readonly<Record<HomePaperNotice, string>> = {
  expiring:
    'Hi {{1}}, the {{3}} for {{4}} runs out on {{5}}. Once you have the new one, add it on your page: {{2}}',
  filed:
    'Hi {{1}}, we have kept the new {{3}} for {{4}}. If this home is on the rental database, update its entry within 28 days. Your answers are here: {{2}}',
  update_due:
    'Hi {{1}}, a reminder: the {{3}} for {{4}} was added 21 days ago, and a rental database entry must be updated within 28 days. Your answers are here: {{2}}',
};

/** How long before a paper's date the page calls it due: a gas check can be done two months early. */
export const HOME_PAPER_DUE_DAYS = 60;

/** The longest reference or licence number kept for a paper. */
export const HOME_PAPER_REFERENCE_MAX = 40;
export const HOME_BEDROOMS_MAX = 30;

/**
 * The questions the rental database asks of each home that Handy's record can answer
 * (Schedule 3 of the Private Rented Sector Database Regulations 2026), in the order they are asked.
 */
export const RENTAL_QUESTION_IDS = [
  'address',
  'dwelling_type',
  'bedrooms',
  'let',
  'gas',
  'electrical',
  'epc_reference',
  'epc_given',
  'licence',
] as const;
export type RentalQuestionId = (typeof RENTAL_QUESTION_IDS)[number];

/** The largest paper taken. */
export const HOME_PAPER_MAX_BYTES = 10 * 1024 * 1024;
export const HOME_PAPER_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;

/**
 * Where a repair stands for the landlord who pays for it:
 *
 *   with_handy    reported, and Handy is working out the price or the next step
 *   needs_yes     the price waits for their approval, or finished work waits for their confirmation
 *   booked        paid for, and booked or under way; also finished work whose confirm or dispute the
 *                 completion check has not passed yet (`signOff` says which), with no day to show
 *   done          the completion check passed; only a job with no completion record at all is Done
 *                 by its finished stage alone, so Done is not proof that a check ran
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
  /** The landlord confirmed it as fine. A dispute is not a confirm. */
  confirmed: z.boolean(),
  /**
   * Where the landlord's answer to finished work stands while the completion check has not passed:
   * `checking` is a confirm Handy is still checking, `asked` a dispute Handy was asked to look at.
   * Only `none` can be Done.
   */
  signOff: z.enum(['none', 'checking', 'asked']),
  /** What is still owed on the finished repair's invoice; 0 when paid or not yet billed. */
  owedPence: pence,
  /** The invoice's balance pay link, while something is owed and the link exists. */
  payUrl: z.string().nullable(),
});
export type MyRepair = z.infer<typeof MyRepair>;

export const MyPaper = z.object({
  paperId: id,
  kind: z.enum(HOME_PAPER_KINDS),
  dueOn: day,
  /** The gas safety record's issue date, as the landlord typed it. */
  issuedOn: day.nullable(),
  /** An energy certificate's reference number, or a licence's number. */
  reference: z.string().nullable(),
  /** Whether the tenant was given the energy certificate. */
  givenToTenant: z.boolean().nullable(),
  /** Filed within the last `RENTAL_UPDATE_DAYS` and the landlord has not yet said they updated their entry. */
  updatePending: z.boolean(),
  /** Within `HOME_PAPER_DUE_DAYS` of its date, or past it. */
  due: z.boolean(),
  overdue: z.boolean(),
  /** A short-lived address of the file; null while it cannot be read. */
  url: z.string().nullable(),
});
export type MyPaper = z.infer<typeof MyPaper>;

/**
 * One question of the rental database, as the landlord's page answers it from Handy's record.
 * `answer` is null while the record cannot answer yet, and `missing` then says what to add. `source`
 * names the paper the answer came from.
 */
export const RentalAnswer = z.object({
  id: z.enum(RENTAL_QUESTION_IDS),
  question: z.string(),
  answer: z.string().nullable(),
  missing: z.string().nullable(),
  source: z.string().nullable(),
});
export type RentalAnswer = z.infer<typeof RentalAnswer>;

export const MyHome = z.object({
  propertyId: id,
  address: z.string(),
  /** The owner a manager named, where it is not the landlord themselves. */
  ownerName: z.string().nullable(),
  /** Written by the landlord; null until they have. */
  bedrooms: z.number().int().nullable(),
  /** Rooms let on their own, as the landlord said; null when the home is let to one household. */
  letRooms: z.number().int().nullable(),
  dwellingType: z.string().nullable(),
  noGas: z.boolean(),
  /** The answers for the rental database; null while the home is not on the landlord plan. */
  rental: z.array(RentalAnswer).nullable(),
  tenants: z.array(z.object({ name: z.string(), mobile: z.string().nullable() })),
  openRepairs: z.number().int().nonnegative(),
  /** Of each kind, the one that runs out last; soonest date first. */
  papers: z.array(MyPaper),
  /** What was paid for repairs here this calendar year. */
  yearPence: pence,
  file: HomeFileView,
  /** The night make-safe visits made here, newest first, with the moments and photos the record keeps. */
  nightVisits: z.array(
    z.object({
      visitId: id,
      state: z.enum(NIGHT_VISIT_STATUSES),
      handyman: z.string().nullable(),
      pricePence: pence,
      reportedAt: at,
      acceptedAt: at.nullable(),
      arrivalAt: at.nullable(),
      reachedAt: at.nullable(),
      safeAt: at.nullable(),
      photos: z.array(z.object({ photoId: id, kind: z.string(), url: z.string().nullable() })),
    }),
  ),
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
      /** How well the tenant kept the home, 1 to 5, for the landlord; null when it was not scored. */
      upkeep: z.number().int().min(1).max(5).nullable(),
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
  /** The latest issued year in review, where there is one. */
  recap: LandlordRecapView.nullable().optional(),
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

/** The reference every energy certificate carries: five groups of four digits. */
const EPC_REFERENCE = /^\d{4}(-\d{4}){4}$/;

export const AddPaperRequest = z
  .strictObject({
    documentId: id,
    kind: z.enum(HOME_PAPER_KINDS),
    dueOn: day,
    issuedOn: day.optional(),
    reference: z.string().trim().min(1).max(HOME_PAPER_REFERENCE_MAX).optional(),
    givenToTenant: z.boolean().optional(),
  })
  .superRefine((paper, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: 'custom', path: [path], message });
    if (paper.issuedOn && paper.kind !== 'gas_safety')
      refuse('issuedOn', 'only a gas safety record has an issue date');
    if (paper.givenToTenant !== undefined && paper.kind !== 'energy')
      refuse('givenToTenant', 'only an energy certificate is given to a tenant');
    if (paper.kind === 'licence' && !paper.reference) refuse('reference', 'a licence has a number');
    if (paper.reference && paper.kind !== 'energy' && paper.kind !== 'licence')
      refuse('reference', 'only an energy certificate or a licence has a reference');
    if (paper.kind === 'energy' && paper.reference && !EPC_REFERENCE.test(paper.reference))
      refuse('reference', 'an energy certificate reference is five groups of four digits');
  });
export type AddPaperRequest = z.infer<typeof AddPaperRequest>;

/** The physical forms the database's Schedule 3 gives as examples of a dwelling type. */
export const DWELLING_TYPES = ['Detached house', 'Semi-detached house', 'Terraced house', 'Flat'] as const;

/** What the landlord knows about a home that Handy cannot read from a paper. A null clears it. */
export const SetHomeFactsRequest = z.strictObject({
  bedrooms: z.number().int().min(0).max(HOME_BEDROOMS_MAX).nullable(),
  letRooms: LetRoomsCount,
  dwellingType: z.enum(DWELLING_TYPES).nullable(),
  noGas: z.boolean(),
});
export type SetHomeFactsRequest = z.infer<typeof SetHomeFactsRequest>;

/** A home's record as a PDF: the file's bytes in base64. */
export const HomeRecordView = z.object({ filename: z.string(), pdfBase64: z.string() });
export type HomeRecordView = z.infer<typeof HomeRecordView>;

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
  myAddHomeList: {
    path: '/v1/landlord/home-list',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: AddHomeListRequest,
    response: HomeListView,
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
  myPreparePaper: {
    path: '/v1/landlord/homes/:propertyId/papers/upload',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: PreparePaperRequest,
    response: PreparedPaperView,
  },
  myAddPaper: {
    path: '/v1/landlord/homes/:propertyId/papers',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: AddPaperRequest,
    response: LandlordDoneView,
  },
  myHomeSetFacts: {
    path: '/v1/landlord/homes/:propertyId/facts',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    body: SetHomeFactsRequest,
    response: LandlordDoneView,
  },
  myPaperEntryUpdated: {
    path: '/v1/landlord/homes/:propertyId/papers/:paperId/entry-updated',
    method: 'POST',
    anyOf: ['approvals.decide_own_properties'],
    response: LandlordDoneView,
  },
  myHomeRecord: {
    path: '/v1/landlord/homes/:propertyId/record',
    anyOf: ['approvals.decide_own_properties'],
    response: HomeRecordView,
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
