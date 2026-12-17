/**
 * What the office holds about a home and about a customer, gathered from the record, and the words
 * it writes down about them (`desk…Record`, `deskCallRecording` and the note routes in `API_ROUTES`).
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./vocabulary, ./api-desk-money, ./api-home-file, ./api-home-visits and zod.
 */
import { z } from 'zod';
import { DeskInvoiceRow, DeskQuoteRow } from './api-desk-money';
import { HomeFileView } from './api-home-file';
import { DeskHomeVisits } from './api-home-visits';
import { LetRoomsCount } from './let-rooms';
import { CALL_DIRECTIONS, CALL_STATUSES, HOME_PAPER_KINDS, JOB_STAGES } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const person = z.object({ partyId: id, name: z.string() });
const landlord = person.extend({ landlordId: id });

export const DeskNote = z.object({ noteId: id, text: z.string(), by: z.string(), at });
export type DeskNote = z.infer<typeof DeskNote>;

export const NoteRequest = z.strictObject({ text: z.string().trim().min(1).max(2000) });
export const NoteResponse = z.object({ noteId: id });

/** Both are written as given: a blank one clears. */
export const AccessNotesRequest = z.strictObject({
  accessNotes: z.string().trim().max(2000),
  parkingNotes: z.string().trim().max(2000),
});
export const AccessNotesResponse = z.object({
  accessNotes: z.string().nullable(),
  parkingNotes: z.string().nullable(),
});

export const RecordPhoto = z.object({
  documentId: id,
  /** Null while it waits in their messages for a job. */
  jobId: id.nullable(),
  media: z.enum(['photo', 'video']),
  from: z.enum(['customer', 'before', 'after']),
  at,
  /** Null while the file is not in the store. */
  url: z.string().nullable(),
});
export type RecordPhoto = z.infer<typeof RecordPhoto>;

const RecordJob = z.object({
  jobId: id,
  title: z.string(),
  stage: z.enum(JOB_STAGES),
  createdAt: at,
  customer: person,
  /** As the customer card and the opened job state them. */
  quotes: z.array(DeskQuoteRow),
  invoices: z.array(DeskInvoiceRow),
  photos: z.array(RecordPhoto),
  /** What the handyman left written down when it was finished. */
  leftovers: z.array(
    z.object({
      at,
      snags: z.string().nullable(),
      extras: z.string().nullable(),
      accessNotes: z.string().nullable(),
    }),
  ),
});

export const SetLetRoomsRequest = z.strictObject({ letRooms: LetRoomsCount });
export const SetLetRoomsResponse = z.object({ letRooms: z.number().int().nullable() });

export const DeskHomeRecordView = z.object({
  propertyId: id,
  address: z.string(),
  /** Rooms let on their own, as the landlord said or Ben corrected; null: one household. */
  letRooms: z.number().int().nullable(),
  /** What the handyman found at the last finished visit; null before one or where there are none. */
  letRoomsSeen: z.number().int().nullable(),
  accessNotes: z.string().nullable(),
  parkingNotes: z.string().nullable(),
  landlord: landlord.nullable(),
  /** Now and past; `endedAt` is null for who lives there now. */
  tenants: z.array(person.extend({ tenancyId: id, startedAt: at, endedAt: at.nullable() })),
  jobs: z.array(RecordJob),
  file: HomeFileView,
  visits: DeskHomeVisits,
  papers: z.array(z.object({ paperId: id, kind: z.enum(HOME_PAPER_KINDS), dueOn: z.iso.date() })),
  notes: z.array(DeskNote),
});
export type DeskHomeRecordView = z.infer<typeof DeskHomeRecordView>;

export const DeskCustomerRecordView = z.object({
  partyId: id,
  /** Homes from their jobs, from where they rent or rented, and the ones they let. */
  homes: z.array(
    z.object({
      propertyId: id,
      address: z.string(),
      as: z.array(z.enum(['job', 'tenant', 'landlord'])).min(1),
      /** Their tenancies there, and who each is rented from. */
      tenancies: z.array(z.object({ tenancyId: id, landlord, startedAt: at, endedAt: at.nullable() })),
    }),
  ),
  photos: z.array(RecordPhoto),
  notes: z.array(DeskNote),
  /** Newest first. */
  calls: z.array(
    z.object({
      callId: id,
      at,
      direction: z.enum(CALL_DIRECTIONS),
      status: z.enum(CALL_STATUSES),
      durationSeconds: z.number().int().nullable(),
      transcript: z.string().nullable(),
      summary: z.string().nullable(),
      /** Whether `deskCallRecording` has audio to play. */
      recording: z.boolean(),
    }),
  ),
  /** From the team's mail log, newest first; empty for someone who may not read email. */
  emails: z.array(
    z.object({
      emailId: id,
      from: z.string().nullable(),
      subject: z.string().nullable(),
      receivedAt: at,
      unverified: z.boolean(),
    }),
  ),
});
export type DeskCustomerRecordView = z.infer<typeof DeskCustomerRecordView>;

export const DeskCallRecordingView = z.object({ url: z.string().min(1) });

export const DESK_RECORD_ROUTES = {
  deskHomeRecord: {
    path: '/v1/desk/homes/:propertyId',
    anyOf: ['desk.view_all'],
    response: DeskHomeRecordView,
  },
  deskCustomerRecord: {
    path: '/v1/desk/customers/:partyId/record',
    anyOf: ['desk.view_all'],
    response: DeskCustomerRecordView,
  },
  deskCallRecording: {
    path: '/v1/desk/calls/:callId/recording',
    anyOf: ['desk.view_all'],
    response: DeskCallRecordingView,
  },
  deskCustomerNote: {
    method: 'POST',
    path: '/v1/desk/customers/:partyId/notes',
    anyOf: ['approvals.decide'],
    body: NoteRequest,
    response: NoteResponse,
  },
  deskHomeNote: {
    method: 'POST',
    path: '/v1/desk/homes/:propertyId/notes',
    anyOf: ['approvals.decide'],
    body: NoteRequest,
    response: NoteResponse,
  },
  deskHomeLetRooms: {
    method: 'POST',
    path: '/v1/desk/homes/:propertyId/let-rooms',
    anyOf: ['approvals.decide'],
    body: SetLetRoomsRequest,
    response: SetLetRoomsResponse,
  },
  deskHomeAccess: {
    method: 'POST',
    path: '/v1/desk/homes/:propertyId/access',
    anyOf: ['approvals.decide'],
    body: AccessNotesRequest,
    response: AccessNotesResponse,
  },
} as const;
