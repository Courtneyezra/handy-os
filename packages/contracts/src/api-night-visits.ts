/**
 * Night make-safe visits: what the handyman sees of one, and the three things he does with it.
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./vocabulary and zod.
 */
import { z } from 'zod';
import { NIGHT_VISIT_STATUSES } from './vocabulary';

const id = z.uuid();

/**
 * Why a night visit command was refused (422):
 *
 *   not_offered   it is not his to take, or it is not his visit
 *   too_late      the ten minutes ran out
 *   taken         another handyman has it
 *   bad_arrival   the time is past, or further off than a make-safe visit allows
 *   card_declined the landlord's saved card did not pay, so nobody is sent
 *   wrong_state   the visit is not at that step
 *   photos_needed a before and an after photo are needed to mark it safe
 *   not_payable   he cannot be paid for it yet: his tax profile, agreement or HMRC check is missing
 */
export const NIGHT_VISIT_REFUSALS = [
  'not_offered',
  'too_late',
  'taken',
  'bad_arrival',
  'card_declined',
  'wrong_state',
  'photos_needed',
  'not_payable',
] as const;
export type NightVisitRefusal = (typeof NIGHT_VISIT_REFUSALS)[number];

export const NightVisitView = z.strictObject({
  visitJobId: id,
  status: z.enum(NIGHT_VISIT_STATUSES),
  area: z.string().nullable(),
  minutes: z.number().int().positive(),
  /** What he is paid for the visit: his pay, never the landlord's price. */
  payPence: z.number().int().nonnegative(),
  /** While it is still his to accept: the moment his ask runs out. */
  answerBy: z.iso.datetime().nullable(),
  arrivalAt: z.iso.datetime().nullable(),
  /** Given only once he has it. */
  address: z
    .strictObject({
      line1: z.string().nullable(),
      line2: z.string().nullable(),
      town: z.string().nullable(),
      postcode: z.string().nullable(),
    })
    .nullable(),
  photos: z.array(z.strictObject({ id, kind: z.string() })),
});
export type NightVisitView = z.infer<typeof NightVisitView>;

export const AcceptNightVisitRequest = z.strictObject({ arrivalAt: z.iso.datetime() });
export type AcceptNightVisitRequest = z.infer<typeof AcceptNightVisitRequest>;

/** `waiting`: the card's answer has not come back yet; his press is kept and the page asks again. */
export const AcceptNightVisitResponse = z.strictObject({ outcome: z.enum(['accepted', 'waiting']) });
export const NightVisitDone = z.strictObject({ ok: z.literal(true) });

const work = ['jobs.report_progress'] as const;

export const NIGHT_VISIT_ROUTES = {
  handymanNightVisit: {
    path: '/v1/handyman/night-visits/:visitId',
    anyOf: ['offers.respond', 'jobs.view_assigned'],
    response: NightVisitView,
  },
  handymanNightVisitAccept: {
    path: '/v1/handyman/night-visits/:visitId/accept',
    method: 'POST',
    anyOf: work,
    body: AcceptNightVisitRequest,
    response: AcceptNightVisitResponse,
  },
  handymanNightVisitReached: {
    path: '/v1/handyman/night-visits/:visitId/reached',
    method: 'POST',
    anyOf: work,
    response: NightVisitDone,
  },
  handymanNightVisitSafe: {
    path: '/v1/handyman/night-visits/:visitId/safe',
    method: 'POST',
    anyOf: work,
    response: NightVisitDone,
  },
} as const;
