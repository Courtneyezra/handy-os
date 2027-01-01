import { z } from 'zod';
import { JOB_CATEGORIES, SERVICE_OPTIONS } from './vocabulary';

/**
 * The money vocabulary: what a priced line is, how VAT and the Construction Industry Scheme describe
 * it, and the closed words the ledger and the handyman's paperwork are written in.
 *
 * Every amount is a whole number of pence. Nothing here or anywhere else holds money in a float.
 *
 * The working assumption behind all of it (6 Oct 2026, pending a UK tax adviser's confirmation):
 * Handy sells the job as principal, and the handyman is its self-employed subcontractor. See
 * packages/money/README.md.
 */

/** A whole number of pence, zero or more. */
export const Pence = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** A rate in basis points: 2000 is 20%. */
export const BasisPoints = z.number().int().min(0).max(10_000);

/** A calendar date in the UK, as the database writes one: 2026-10-06. */
export const IsoDate = z.iso.date();

// ---------------------------------------------------------------- priced lines

/** Labour, goods, or a business fee. Fees never count as the handyman's labour or materials. */
export const LINE_KINDS = ['labour', 'materials', 'fee'] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/**
 * What kind of work a line is. The Construction Industry Scheme flag of a job is derived from these
 * (packages/money/src/cis.ts holds which are construction operations).
 */
export const LINE_CATEGORIES = [
  'general_repairs',
  'sealant',
  'plastering',
  'painting_decorating',
  'carpentry',
  'door_fitting',
  'kitchen_fitting',
  'bathroom_fitting',
  'tiling',
  'hard_flooring',
  'fencing',
  'curtain_blind_fitting',
  'carpet_fitting',
  'flat_pack_assembly',
  'furniture_repair',
  'garden_maintenance',
  'waste_removal',
  'pressure_washing',
  'system_small_addition',
  'reschedule_fee',
  /** The fast-track booking of Handy's instant price: the business's fee, never the handyman's. */
  'fast_track_fee',
  /**
   * The retired fixed-price guarantee on Handy's instant price for an unsure scope (22 Nov 2026, dropped
   * Dec 2026): no longer written, kept so a quote paid with it still reads back as it was charged.
   */
  'fixed_price_cover_fee',
  /** The evening visit's fee on a business quote: the handyman's pay net of its VAT, never a labour line. */
  'evening_fee',
  /** What of a paid arrival window a move into an evening gave back: kept apart from the evening fee, so neither reads as the other. */
  'window_refund',
] as const;
export type LineCategory = (typeof LINE_CATEGORIES)[number];

/** The VAT rate a line is sold at. The rate itself is recorded on the line beside the name. */
export const VAT_RATES = ['standard', 'reduced', 'zero'] as const;
export type VatRate = (typeof VAT_RATES)[number];

/** One line of a quote as money sees it: what it is, what the customer pays for it, and its VAT rate. */
export const PricedLine = z
  .strictObject({
    category: z.enum(LINE_CATEGORIES),
    kind: z.enum(LINE_KINDS),
    /** What the customer pays for the line, VAT included. */
    grossPence: Pence,
    vatRate: z.enum(VAT_RATES),
    /** The rate in force when the line was priced: recorded, so a later change of rate cannot rewrite it. */
    vatRateBps: BasisPoints,
    /** The service option the line sells: which line an option is, once discounts have changed its price. */
    option: z.enum(SERVICE_OPTIONS).optional(),
    /**
     * A staff member added the line to the invoice for work the customer agreed outside a quote. No
     * quote carries it, so accepted extra work, which prices the invoice again from the quote, keeps it.
     */
    outsideQuote: z.literal(true).optional(),
  })
  .refine((line) => line.vatRate !== 'zero' || line.vatRateBps === 0, {
    message: 'a zero-rated line carries a rate of 0',
    path: ['vatRateBps'],
  })
  .refine((line) => line.vatRate === 'zero' || line.vatRateBps > 0, {
    message: 'a standard or reduced rate is more than 0',
    path: ['vatRateBps'],
  });
export type PricedLine = z.infer<typeof PricedLine>;

// ---------------------------------------------------------------- VAT accounting

/**
 * How the business accounts for VAT to HMRC. Whether it is registered at all is a fact of the
 * business record; once it is, the scheme is a setting. `flat_rate` is the Flat Rate Scheme: a
 * percentage of VAT-inclusive takings, held in settings.
 */
export const VAT_SCHEMES = ['not_registered', 'standard', 'flat_rate'] as const;
export type VatScheme = (typeof VAT_SCHEMES)[number];

/** The schemes a registered business chooses between. */
export const REGISTERED_VAT_SCHEMES = ['standard', 'flat_rate'] as const;
export type RegisteredVatScheme = (typeof REGISTERED_VAT_SCHEMES)[number];

// ---------------------------------------------------------------- Construction Industry Scheme

/**
 * A subcontractor's standing with HMRC under the scheme, which sets what is withheld from his labour:
 * `unverified` 30%, `registered_net` 20%, `registered_gross` nothing (gross payment status).
 */
export const CIS_STATUSES = ['unverified', 'registered_net', 'registered_gross'] as const;
export type CisStatus = (typeof CIS_STATUSES)[number];

/** What is withheld from labour for each standing, in basis points: 30% unverified, 20% registered, nothing with gross payment status. */
export const CIS_DEDUCTION_BPS = {
  unverified: 3000,
  registered_net: 2000,
  registered_gross: 0,
} as const satisfies Record<CisStatus, number>;

/**
 * How a verification with HMRC was made and its answer recorded. `hmrc_online` and `hmrc_phone` are
 * the two ways a contractor verifies a subcontractor; `recorded` is a verification made before this
 * system, copied in at onboarding. Every one carries HMRC's verification number.
 */
export const CIS_VERIFICATION_SOURCES = ['hmrc_online', 'hmrc_phone', 'recorded'] as const;
export type CisVerificationSource = (typeof CIS_VERIFICATION_SOURCES)[number];

// ---------------------------------------------------------------- the ledger

/** The five kinds of account. An asset or an expense grows on the debit side; the others on the credit side. */
export const LEDGER_ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number];

/** The chart of accounts: every account money can be posted to, and what kind it is. */
export const LEDGER_ACCOUNT_TYPE = {
  /** Money held for the business by the payment provider. */
  provider_clearing: 'asset',
  bank: 'asset',
  /** What a customer still owes for work the previous books handed over at cutover. */
  accounts_receivable: 'asset',
  /** VAT owed to HMRC. */
  vat_control: 'liability',
  /** Scheme deductions withheld from handymen and owed to HMRC. */
  cis_control: 'liability',
  /** What the business owes each handyman; every posting names him. */
  contractor_payable: 'liability',
  /**
   * Money a customer paid that pays for nothing: it arrived for a checkout that no longer stood. Held
   * until a person decides whether it is refunded.
   */
  unallocated_receipts: 'liability',
  owner_equity: 'equity',
  sales: 'income',
  subcontract_labour: 'expense',
  materials: 'expense',
  /** VAT a handyman charged that the business cannot reclaim under its scheme. */
  irrecoverable_vat: 'expense',
  payment_fees: 'expense',
  /**
   * Work given free as a customer's welcome gift, at its list price: a discount the business funds as
   * the cost of winning the customer. The handyman is paid for the work as for any other.
   */
  welcome_gifts: 'expense',
} as const satisfies Record<string, LedgerAccountType>;
export type LedgerAccount = keyof typeof LEDGER_ACCOUNT_TYPE;
export const LEDGER_ACCOUNTS = Object.keys(LEDGER_ACCOUNT_TYPE) as [LedgerAccount, ...LedgerAccount[]];

export const POSTING_DIRECTIONS = ['debit', 'credit'] as const;
export type PostingDirection = (typeof POSTING_DIRECTIONS)[number];

/** Why money moved. */
export const LEDGER_ENTRY_KINDS = [
  'customer_payment',
  'unallocated_receipt',
  'contractor_payout_due',
  'contractor_payout_paid',
  'provider_fee',
  'provider_settlement',
  'hmrc_payment',
  'adjustment',
  /** A paid payout undone by a person from the console: the mirror of its due and paid entries. */
  'contractor_payout_reversed',
  /** A welcome gift given with a paid booking: its list price, as a discount the business funds. */
  'welcome_gift',
  /** A landlord's monthly fee, taken by their saved card; it belongs to no job. */
  'plan_fee',
  /** A monthly fee given back inside the cooling-off days. */
  'plan_fee_refund',
] as const;
export type LedgerEntryKind = (typeof LEDGER_ENTRY_KINDS)[number];

// ---------------------------------------------------------------- the welcome gift

/**
 * The welcome gift a checkout carries: the small job the customer picked, frozen as it was offered
 * when they pressed pay. The customer pays nothing for it. `listPricePence` (VAT inside it,
 * `vatPence`) is what the business gives, posted as a discount it funds once the booking is paid;
 * `handymanPayBps` is the share of his normal rate for the work that he is paid for it.
 */
export const WelcomeGiftGrant = z.strictObject({
  skuId: z.uuid(),
  label: z.string().min(1),
  category: z.enum(JOB_CATEGORIES),
  listPricePence: Pence,
  vatPence: Pence,
  minutes: z.number().int().positive(),
  handymanPayBps: BasisPoints,
});
export type WelcomeGiftGrant = z.infer<typeof WelcomeGiftGrant>;

// ---------------------------------------------------------------- invoices, payments, payouts

/** How the customer chose to pay: a deposit at acceptance and the balance at sign-off, or all of it at once. */
export const PAYMENT_OPTIONS = ['deposit_then_balance', 'pay_in_full'] as const;
export type PaymentOption = (typeof PAYMENT_OPTIONS)[number];

export const INVOICE_STATUSES = ['open', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const PAYMENT_KINDS = ['deposit', 'balance', 'full'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

/**
 * `due`: approved and owed to the handyman. `sending`: a weekly run has asked the bank to transfer
 * it. `paid`: the bank confirmed it and the ledger records it. `failed`: the bank refused it; it is
 * owed still, and on Ben's queue. `reversed`: a person undid a paid payout from the console; the
 * ledger holds the mirror of its entries, and it is neither owed nor paid.
 */
export const PAYOUT_STATUSES = ['due', 'sending', 'paid', 'failed', 'reversed'] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/**
 * The bank providers a weekly payout run can be configured with (PRD open question: Revolut
 * Business, Wise or Modulr). The adapter for each sits behind the one `sendPayout` seam; the
 * recorded fake plays any of them in a test.
 */
export const BANK_PAYOUT_PROVIDERS = ['revolut', 'wise', 'modulr'] as const;
export type BankPayoutProvider = (typeof BANK_PAYOUT_PROVIDERS)[number];

/** `running`: transfers in flight. `reconciled`: every transfer the bank confirmed is in the ledger for the same pence. `unreconciled`: one is not, and Ben has it. */
export const PAYOUT_RUN_STATUSES = ['running', 'reconciled', 'unreconciled'] as const;
export type PayoutRunStatus = (typeof PAYOUT_RUN_STATUSES)[number];

// ---------------------------------------------------------------- the contractor agreement

/** The clauses of the contractor agreement that the system relies on, and so records acceptance of. */
export const AGREEMENT_CLAUSES = ['statements', 'self_billing', 'substitute_or_helper'] as const;
export type AgreementClause = (typeof AGREEMENT_CLAUSES)[number];

// ---------------------------------------------------------------- settings

/** A postal address as paperwork prints one. */
export const PostalAddress = z.strictObject({
  line1: z.string().min(1),
  line2: z.string().min(1).optional(),
  town: z.string().min(1),
  postcode: z.string().min(1),
});
export type PostalAddress = z.infer<typeof PostalAddress>;

/** The business as a document it issues names it. */
export interface DocumentIssuer {
  tradingName: string;
  legalEntity: string | null;
  vatNumber: string | null;
  /** Its employer reference with HMRC as a Construction Industry Scheme contractor. */
  cisEmployerReference: string | null;
}

/** The handyman as a document made out to him names him. */
export interface DocumentSubcontractor {
  partyId: string;
  legalName: string;
  address: PostalAddress;
  utr: string | null;
  vatNumber: string | null;
  cisVerificationReference: string | null;
}

/** One payment on a monthly statement: a payout paid in the tax month for work within the scheme. */
export interface CisStatementPaymentRecord {
  payoutId: string;
  /** Null on a home visit's payment, which has `homeVisitId` instead; a job's payment never does. */
  jobId: string | null;
  homeVisitId?: string;
  statementNumber: number;
  paidOn: string;
  grossPence: number;
  materialsPence: number;
  deductedPence: number;
}

/**
 * The payment and deduction statement for one tax month, as issued and kept (CIS 340 para 3.15):
 * both sides as they stood, the month, the gross, the materials, the deduction, and the
 * verification number where the higher rate was taken. `packages/money` builds it; the row keeps it.
 */
export interface MonthlyCisStatementDocument {
  document: 'cis_payment_deduction_statement';
  issuer: DocumentIssuer & { cisEmployerReference: string };
  subcontractor: DocumentSubcontractor;
  taxMonth: { startsOn: string; endsOn: string };
  grossPence: number;
  materialsPence: number;
  liableToDeductionPence: number;
  deductedPence: number;
  payablePence: number;
  deductionRatesBps: number[];
  verificationReference: string | null;
  payments: CisStatementPaymentRecord[];
}

/**
 * Moving a booked date (rulings 136, 230): free until the booked visit is this close, then the late
 * fee. Read by the scheduling rule that charges it, the invoice line that bills it and the knowledge
 * base's words that tell a customer about it, so the three never disagree.
 */
export const DATE_CHANGE_FREE_HOURS = 24;
export const DATE_CHANGE_FEE_PENCE = 1500;

/** What a balance notice can fill a WhatsApp template's variables with. */
export const INVOICE_TEMPLATE_FIELDS = ['number', 'balance', 'due_on', 'pay_url'] as const;
export type InvoiceTemplateField = (typeof INVOICE_TEMPLATE_FIELDS)[number];

/**
 * An approved WhatsApp template: the provider's id for it, and which of the notice's facts fills
 * each of its numbered variables (`{ "1": "number", "2": "balance" }`).
 */
export const InvoiceWhatsAppTemplate = z.strictObject({
  id: z.string().regex(/^HX[0-9a-f]{32}$/i),
  variables: z.record(z.string().regex(/^[1-9][0-9]?$/), z.enum(INVOICE_TEMPLATE_FIELDS)),
});
export type InvoiceWhatsAppTemplate = z.infer<typeof InvoiceWhatsAppTemplate>;

/**
 * The settings money reads, each with the shape of its value. Rates that the business chooses or
 * HMRC assigns to it live here, in the settings table, and never in code.
 */
/** The share of the labour taken as deposit, as a percentage, until the business sets `pricing.deposit_percent`. */
export const DEFAULT_DEPOSIT_PERCENT = 30;
/** What paying in full takes off, as a percentage, until the business sets `pricing.pay_in_full_discount_percent`. */
export const DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT = 3;

export const MONEY_SETTINGS = {
  /** How a VAT-registered business accounts for it. Unset means standard accounting. */
  'vat.scheme': z.enum(REGISTERED_VAT_SCHEMES),
  /** The Flat Rate Scheme percentage for the business's sector, in basis points of VAT-inclusive takings. */
  'vat.flat_rate_bps': BasisPoints,
  /** The business's employer reference with HMRC as a scheme contractor; printed on every monthly statement. */
  'cis.employer_reference': z.string().min(1),
  /**
   * The approved WhatsApp template for the balance invoice, with its variables. Unset until the
   * captain submits that template. Outside the 24-hour window the invoice goes as this template.
   */
  'invoice.whatsapp_template': InvoiceWhatsAppTemplate,
  /** The same, for each balance reminder. Unset until that template is submitted. */
  'invoice.reminder_whatsapp_template': InvoiceWhatsAppTemplate,
  /** A factual claim printed on the invoice only when the business has set it. */
  'invoice.public_liability': z.string().min(1).max(80),
  'invoice.review_summary': z.string().min(1).max(80),
  'invoice.dbs': z.string().min(1).max(80),
  'invoice.insured': z.string().min(1).max(80),
  'invoice.next_day_slots': z.string().min(1).max(80),
  /**
   * What the business tells a customer who wants proof, in its own words, shown on the quote page
   * only when set: how invoices and job records are provided, and its photo record of the work.
   */
  'proof.invoice_records': z.string().trim().min(1).max(200),
  'proof.proof_of_work': z.string().trim().min(1).max(200),
  /** Policy facts and approved wording, entered by the business only when current proof is held. */
  'insurance.policy': z
    .strictObject({
      insurer: z.string().trim().min(1).max(80),
      validFrom: z.iso.date(),
      validUntil: z.iso.date(),
      limits: z.array(z.string().trim().min(1).max(120)).min(1).max(8),
    })
    .refine((policy) => policy.validFrom <= policy.validUntil, {
      message: 'validFrom must not be after validUntil',
      path: ['validUntil'],
    }),
} as const;
export type MoneySettingKey = keyof typeof MONEY_SETTINGS;
export type MoneySettingValue<K extends MoneySettingKey> = z.infer<(typeof MONEY_SETTINGS)[K]>;
