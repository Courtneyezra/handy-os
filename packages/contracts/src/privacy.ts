/**
 * The customer privacy notice: where it is served, what the API answers for it, and the shape of the
 * one setting behind its contact line.
 *
 * The notice's wording is the web page's (apps/web/src/privacy). What changes with the business is
 * read, never typed into the page: who the business is, who to write to, how long records are kept
 * while the retention sweep is on, and the processors in the register (@handy-os/compliance).
 */
import { z } from 'zod';

/** The page's address under the site, the same for every customer page that links to it. */
export const PRIVACY_NOTICE_PATH = '/privacy';

/** GET: the notice's facts for the business this deployment serves. No session and no token. */
export const PRIVACY_NOTICE_ROUTE = '/public/v1/privacy-notice';

/**
 * Who a customer writes to about their information (`compliance.privacy_contact`): an email address,
 * a postal address, or both. The business gives these; nothing here has a default.
 */
export const PrivacyContact = z
  .strictObject({
    email: z.email().max(254).nullable(),
    /** As it is written on an envelope; a line break between its lines. */
    postalAddress: z.string().trim().min(1).max(400).nullable(),
  })
  .refine((contact) => contact.email !== null || contact.postalAddress !== null, {
    message: 'an email address or a postal address is needed',
  });
export type PrivacyContact = z.infer<typeof PrivacyContact>;

/** One processor as the notice names it: the register's own words. */
export const PrivacyNoticeProcessor = z.object({
  name: z.string().min(1),
  purpose: z.string().min(1),
  data: z.array(z.string().min(1)),
  location: z.string().min(1),
});
export type PrivacyNoticeProcessor = z.infer<typeof PrivacyNoticeProcessor>;

export const PrivacyNoticeView = z.object({
  business: z.object({
    name: z.string().min(1),
    /** The legal entity behind the trading name, when the business record holds one. */
    legalEntity: z.string().min(1).nullable(),
  }),
  /** The privacy contact the business has set. Null until it has: the page then gives the desk's route. */
  contact: PrivacyContact.nullable(),
  /** The desk's own numbers, in E.164: the route a request takes when no privacy contact is set. */
  desk: z.object({ whatsapp: z.string().nullable(), phone: z.string().nullable() }),
  /**
   * How long each kind of record is kept, in days, while the retention sweep is switched on. Null
   * while it is off: nothing is removed on a clock, so the page promises no period.
   */
  retention: z
    .object({
      callRecordingDays: z.number().int().positive(),
      transcriptDays: z.number().int().positive(),
      customerMediaDays: z.number().int().positive(),
      conversationDays: z.number().int().positive(),
    })
    .nullable(),
  /**
   * Whether prices follow the customer (`quoting.customer_price` is on). The notice describes the
   * use only while it is on: a feature that is switched off is not described.
   */
  customerPrice: z.boolean().default(false),
  /** Whether the quote page offers three ways to book, one of them picked from what was read. */
  threeWays: z.boolean().default(false),
  /** The processors in use, in the register's order. */
  processors: z.array(PrivacyNoticeProcessor),
});
export type PrivacyNoticeView = z.infer<typeof PrivacyNoticeView>;
