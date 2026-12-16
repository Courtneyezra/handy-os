/**
 * One quote version and one invoice as the desk reads them, on a customer's card, an opened job and a
 * home's record. Apart from ./api so both it and ./api-desk-records can use them.
 *
 * Imports only from ./vocabulary, ./money and zod.
 */
import { z } from 'zod';
import { INVOICE_STATUSES, PAYMENT_KINDS, PAYMENT_OPTIONS } from './money';
import { CHANNELS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();

/**
 * Where a quote version the customer has had stands. `from_old_app` is a price moved over from the
 * old app, which was never sent from here.
 */
export const DESK_QUOTE_STATES = [
  'paid',
  'declined',
  'replaced',
  'from_old_app',
  'lapsed',
  'opened',
  'not_opened',
] as const;
export type DeskQuoteState = (typeof DESK_QUOTE_STATES)[number];

/** One quote version that reached the customer, or was moved over from the old app. */
export const DeskQuoteRow = z.object({
  jobId: id,
  title: z.string(),
  versionId: id,
  versionNo: z.number().int().positive(),
  state: z.enum(DESK_QUOTE_STATES),
  /** Priced in the old app, whatever has happened to it since. */
  fromOldApp: z.boolean(),
  /** What the customer was quoted, VAT included. */
  totalPence: z.number().int(),
  depositPence: z.number().int(),
  /** When its link first reached them, and on which channel. Null where no send is recorded. */
  sentAt: at.nullable(),
  channel: z.enum(CHANNELS).nullable(),
  /** When they first opened it, and how long that held the price. */
  openedAt: at.nullable(),
  priceHeldUntil: at.nullable(),
  followUps: z.number().int().nonnegative(),
  /** Set when they paid for this version. */
  paid: z.object({ at, amountPence: z.number().int() }).nullable(),
  /** Who holds the job now. */
  handyman: z.string().nullable(),
  /** The job's invoice. Nothing is left to pay on a cancelled job's. */
  invoice: z
    .object({
      number: z.number().int().positive(),
      totalPence: z.number().int(),
      paidPence: z.number().int(),
      leftPence: z.number().int(),
    })
    .nullable(),
});
export type DeskQuoteRow = z.infer<typeof DeskQuoteRow>;

/** One of a customer's invoices with the money received against it. */
export const DeskInvoiceRow = z.object({
  invoiceId: id,
  number: z.number().int().positive(),
  /** An unpaid balance moved over from the old app: it is no new sale. */
  openingBalance: z.boolean(),
  jobId: id,
  title: z.string(),
  issuedAt: at,
  status: z.enum(INVOICE_STATUSES),
  paymentOption: z.enum(PAYMENT_OPTIONS),
  totalPence: z.number().int(),
  vatPence: z.number().int(),
  discountPence: z.number().int(),
  payments: z.array(
    z.object({
      kind: z.enum(PAYMENT_KINDS),
      amountPence: z.number().int(),
      receivedAt: at,
      provider: z.string(),
    }),
  ),
  paidPence: z.number().int(),
  /** Given back to the customer on this job. */
  refundedPence: z.number().int().nonnegative(),
  /** What is still to pay. Nothing on a void invoice, nor on a cancelled job's. */
  leftPence: z.number().int(),
  /** When the balance was asked for, when it falls due, and when that message did not arrive. */
  balanceAskedAt: at.nullable(),
  balanceDueOn: z.iso.date().nullable(),
  balanceUndeliveredAt: at.nullable(),
  /** The staff route that opens its PDF, once there is one. */
  pdfPath: z.string().nullable(),
});
export type DeskInvoiceRow = z.infer<typeof DeskInvoiceRow>;
