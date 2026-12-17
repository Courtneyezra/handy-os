/**
 * A handyman's Gas Safe card: he sends it from the app's Me tab, and Ben checks it against the Gas
 * Safe Register before it counts for anything (@handy-os/orchestration `gas-card.ts`).
 */
import { z } from 'zod';
import { GAS_CARD_STATUSES, GAS_WORK_KINDS } from './vocabulary';

const id = z.uuid();
const day = z.iso.date();

/** The licence number printed on the card. Each yearly card has a new one. */
export const GasLicenceNumber = z.string().regex(/^\d{7}$/);

const GasKindEnds = z.partialRecord(z.enum(GAS_WORK_KINDS), day);
export type GasKindEnds = z.infer<typeof GasKindEnds>;

const GasCardSummary = z.strictObject({
  cardId: id,
  /** Null once erased. */
  licenceNumber: z.string().nullable(),
  status: z.enum(GAS_CARD_STATUSES),
  sentAt: z.iso.datetime(),
  registrationEndsOn: day.nullable(),
  /** Each kind of gas work on the card, to the last day it covers. */
  kinds: GasKindEnds,
});
export type GasCardSummary = z.infer<typeof GasCardSummary>;

const DeskGasCardSummary = GasCardSummary.extend({
  frontUrl: z.string().nullable(),
  backUrl: z.string().nullable(),
});
export type DeskGasCardSummary = z.infer<typeof DeskGasCardSummary>;

const HandymanGasCardView = z.strictObject({
  /** The card Ben last checked, lapsed since or not. */
  checked: GasCardSummary.nullable(),
  /** The card he sent after it, waiting for Ben or refused. */
  sent: GasCardSummary.nullable(),
  /** Whether the checked card gives him gas work today. */
  covers: z.boolean(),
});
export type HandymanGasCardView = z.infer<typeof HandymanGasCardView>;

const DeskGasCardView = z.strictObject({
  checked: DeskGasCardSummary.nullable(),
  sent: DeskGasCardSummary.nullable(),
  covers: z.boolean(),
});
export type DeskGasCardView = z.infer<typeof DeskGasCardView>;

export const GasCardPhotoUploadRequest = z.strictObject({
  contentType: z.string().max(80),
  byteLength: z.number().int().positive(),
  sha256: z.string().length(64),
});
export type GasCardPhotoUploadRequest = z.infer<typeof GasCardPhotoUploadRequest>;
const GasCardPhotoUploadView = z.strictObject({
  documentId: id,
  uploadUrl: z.string(),
  headers: z.record(z.string(), z.string()),
});

export const GasCardSendRequest = z.strictObject({
  licenceNumber: GasLicenceNumber,
  frontDocumentId: id,
  backDocumentId: id,
});
export type GasCardSendRequest = z.infer<typeof GasCardSendRequest>;

export const GasCardDecision = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('checked'),
    registrationEndsOn: day,
    kinds: GasKindEnds.refine((kinds) => Object.keys(kinds).length > 0, 'a card lists some gas work'),
    insuranceCoversGas: z.literal(true),
    listedUnderHandy: z.literal(true),
  }),
  z.strictObject({ decision: z.literal('refused') }),
  z.strictObject({ decision: z.literal('lapsed') }),
]);
export type GasCardDecision = z.infer<typeof GasCardDecision>;

export const GAS_CARD_ROUTES = {
  handymanGasCard: {
    path: '/v1/handyman/gas-card',
    anyOf: ['offers.respond'],
    response: HandymanGasCardView,
  },
  handymanGasCardPhoto: {
    path: '/v1/handyman/gas-card/photo',
    method: 'POST',
    anyOf: ['offers.respond'],
    body: GasCardPhotoUploadRequest,
    response: GasCardPhotoUploadView,
  },
  handymanGasCardSend: {
    path: '/v1/handyman/gas-card/send',
    method: 'POST',
    anyOf: ['offers.respond'],
    body: GasCardSendRequest,
    response: HandymanGasCardView,
  },
  deskGasCard: {
    path: '/v1/desk/handymen/:partyId/gas-card',
    anyOf: ['handymen.manage'],
    response: DeskGasCardView,
  },
  deskGasCardDecide: {
    path: '/v1/desk/handymen/:partyId/gas-card/:cardId',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: GasCardDecision,
    response: DeskGasCardView,
  },
} as const;
