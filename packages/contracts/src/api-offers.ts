/**
 * The desk's Offers page: every seasonal offer with the days it is live, for the calendar, and the
 * three things the founder or Ben may do to them: add one, change one, end one now. The record is
 * `marketing.offers` (./offers); the page speaks in UK calendar days and the API turns them into the
 * record's instants. `offers.manage` is the founder's and Ben's alone.
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { OfferGift, OfferKey } from './offers';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const at = z.iso.datetime();

/** Where an offer stands today: waiting for its first day, live, past its closing day, or ended early. */
export const OFFER_STATUSES = ['upcoming', 'live', 'finished', 'ended_early'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const OfferRowView = z.object({
  key: OfferKey,
  name: z.string(),
  pageWords: z.string(),
  whatsappWords: z.string(),
  snow: z.boolean(),
  gift: OfferGift,
  /** The first UK day it is live. */
  startDay: day,
  /** The advertised closing day, UK. */
  endDay: day,
  /** The last UK day it was live: the closing day, or the day it was ended if that came first. */
  lastDay: day,
  status: z.enum(OFFER_STATUSES),
  endedAt: at.nullable(),
  /** Once an offer has started its dates and gift are a promise to customers: only its words and snow change. */
  termsFixed: z.boolean(),
});
export type OfferRowView = z.infer<typeof OfferRowView>;

/** An offer the agent drafted that waits for the founder's yes: words and dates, with the gift the code would copy. */
export const OfferDraftRowView = z.object({
  id: z.uuid(),
  name: z.string(),
  pageWords: z.string(),
  whatsappWords: z.string(),
  startDay: day,
  endDay: day,
  snow: z.boolean(),
  gift: OfferGift,
});
export type OfferDraftRowView = z.infer<typeof OfferDraftRowView>;

export const DeskOffersView = z.object({
  /** Today, UK, so the calendar marks the same day the API counted from. */
  today: day,
  offers: z.array(OfferRowView),
  /**
   * Offer drafts waiting for the founder's yes; Ben sees them and cannot approve them. An API from before
   * drafts sends none, and the page still works with it.
   */
  drafts: z.array(OfferDraftRowView).default([]),
});
export type DeskOffersView = z.infer<typeof DeskOffersView>;

/** Add an offer (`key` null) or change one (`key` names it). */
export const OfferSaveRequest = z.strictObject({
  key: OfferKey.nullable(),
  name: z.string().trim().min(1).max(60),
  pageWords: z.string().trim().min(1).max(200),
  whatsappWords: z.string().trim().min(8).max(200),
  startDay: day,
  endDay: day,
  snow: z.boolean(),
  gift: OfferGift,
});
export type OfferSaveRequest = z.infer<typeof OfferSaveRequest>;

/** Why the API refused to add, change or end an offer; the page words each. */
export const OFFER_REFUSALS = [
  'not_found',
  'overlap',
  'ends_before_start',
  'past_start',
  'terms_fixed',
  'finished',
  'too_many',
  'invalid',
] as const;
export type OfferRefusal = (typeof OFFER_REFUSALS)[number];

export const OFFERS_ROUTES = {
  deskOffers: { path: '/v1/desk/offers', anyOf: ['offers.manage'], response: DeskOffersView },
  deskOfferSave: {
    path: '/v1/desk/offers',
    method: 'POST',
    anyOf: ['offers.manage'],
    body: OfferSaveRequest,
    response: DeskOffersView,
  },
  /** End an offer now: the website, the desk and new quotes stop at once; quotes already sent keep the gift to the advertised close. */
  deskOfferEnd: {
    path: '/v1/desk/offers/:key/end',
    method: 'POST',
    anyOf: ['offers.manage'],
    body: z.strictObject({}),
    response: DeskOffersView,
  },
} as const satisfies Record<string, ApiRoute>;
