/**
 * The core data model (plan section 3.1), first slice.
 *
 * Three rules hold for every table here, and packages/db/src/guards.test.ts holds the database to them:
 *
 *   1. A business on every row. Every table but `businesses` carries `business_id NOT NULL`, and its
 *      primary key is `(business_id, id)`.
 *   2. No reference crosses a business. A foreign key to another table is `(business_id, <x>_id)`
 *      onto that table's `(business_id, id)`, so a row cannot point at another business's row.
 *   3. Row-level security on every table, forced, keyed on the session's business
 *      (migrations/0001_guards.sql; set per transaction by `withBusiness`).
 *
 * Enumerated columns are text with a CHECK built from the vocabulary in @handy-os/contracts.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  type CustomerTimeframe,
  type TenantDay,
  type HandymanSceneSlot,
  type ImageVariants,
  type HomeRecapSnapshot,
  ACTOR_PATTERN,
  COMMITMENT_ACKNOWLEDGEMENTS,
  COMMITMENT_EVIDENCE_PATTERN,
  COMMITMENT_SOURCE_PATTERN,
  COMMITMENT_DUE_BASES,
  COMMITMENT_KINDS,
  COMMITMENT_NEXT_ACTION_IDS,
  COMMITMENT_STATES,
  EFFECT_KINDS,
  EFFECT_STATES,
  JOB_OWNERS,
  AGREED_PAY_BASES,
  ASSIGNMENT_ROLES,
  PAY_RULES,
  BOOKING_MOVE_KINDS,
  BOOKING_MOVE_REASONS,
  BOOKING_RELEASE_REASONS,
  BOOKING_STATUSES,
  BRIDGE_RECORDINGS,
  BRIDGE_STATUSES,
  CALL_DIRECTIONS,
  CALL_STATUSES,
  CHANNELS,
  CHECKOUT_STATUSES,
  BANK_PAYOUT_PROVIDERS,
  CIS_STATUSES,
  CIS_VERIFICATION_SOURCES,
  CONSENT_KINDS,
  CONSENT_SCOPES,
  CONVERSATION_CONTROLS,
  DIARY_SLOTS,
  DOCUMENT_DURABILITIES,
  HOME_ISSUE_KINDS,
  HOME_ISSUE_STATUSES,
  DOCUMENT_KINDS,
  GAS_CARD_STATUSES,
  GROWTH_DRAFT_KINDS,
  GOOGLE_REVIEW_STATES,
  SEARCH_CONSOLE_STATES,
  MAPS_RANK_STATES,
  PAGE_INDEXING_HOSTS,
  SITE_FAULTS,
  TREG_OUTCOMES,
  TREG_REFUSALS,
  GROWTH_DRAFT_STATES,
  PAGE_RECORD_STATES,
  type GasWorkKind,
  DOMAIN_TABLES,
  SPAM_TAG_STATUSES,
  ERASURE_VERIFICATIONS,
  FEED_POST_KINDS,
  FEED_POST_STATUSES,
  FEED_REACTIONS,
  FEED_TAKE_DOWN_REASONS,
  INBOUND_RECEIPT_CHANNELS,
  EMAIL_LOG_SOURCES,
  INBOUND_RECEIPT_STATUSES,
  E164_PATTERN,
  EXCEPTION_ASSIGNEES,
  EXCEPTION_KINDS,
  EXCEPTION_RESOLUTIONS,
  EMAIL_PATTERN,
  ENVELOPE_CHECKS,
  INSTANT_JUDGED_REASONS,
  ESTIMATE_CONFIDENCES,
  EXTRA_WORK_STATUSES,
  FOUND_WORK_BEN_REASONS,
  SITE_QUOTE_REGULATED,
  IDENTIFIER_KINDS,
  INVOICE_STATUSES,
  JOB_CATEGORIES,
  JOB_SUBCATEGORIES,
  GAP_OFFER_STATUSES,
  JOB_CLAIM_STATUSES,
  PICKS_ALERT_KINDS,
  JOB_COMPLEXITIES,
  JOB_OFFER_OUTCOMES,
  JOB_OFFER_STATUSES,
  JOB_STAGES,
  LEAD_STATES,
  LEDGER_ACCOUNTS,
  LEDGER_ENTRY_KINDS,
  HOME_CHECK_KINDS,
  HOME_PAPER_KINDS,
  HOME_PLACE_KINDS,
  HOME_CHECK_STATES,
  HOME_VISIT_SLOTS,
  HOME_VISIT_STATUSES,
  NIGHT_VISIT_STATUSES,
  LANDLORD_KINDS,
  LOGIN_PROVIDERS,
  MASKED_SESSION_CLOSE_REASONS,
  MASKED_SESSION_STATES,
  MATERIAL_SOURCES,
  MEMBERSHIP_ROLES,
  OBJECTIVE_STATUSES,
  OFFER_RESPONSES,
  OUTBOX_STATUSES,
  PARTY_KINDS,
  PARTY_SOURCES,
  PAYMENT_KINDS,
  PAYMENT_OPTIONS,
  PAYOUT_RUN_STATUSES,
  PAYOUT_STATUSES,
  POSTING_DIRECTIONS,
  PRICE_BASES,
  QUOTE_LINE_STATUSES,
  PROGRESS_STEPS,
  QUOTE_REISSUE_KINDS,
  QUOTE_VERSION_STATUSES,
  SIGN_OFF_VERDICTS,
  RETENTION_CLASSES,
  ROLES,
  SENDER_CHANNELS,
  SETTING_KINDS,
  SETTING_PROPOSAL_STATUSES,
  SKU_KINDS,
  KB_ENTRY_STATUSES,
  KB_FACT_CHECKS,
  KB_TOPICS,
  KB_VERSION_STATUSES,
  MATERIAL_GROUPS,
  MATERIAL_SUPPLIERS,
  SUPPLIER_ORDER_STATES,
  SUPPLIER_ORDER_WITHDRAWALS,
  MATERIAL_IMPORT_SOURCES,
  MATERIAL_IMPORT_OUTCOMES,
  SKU_SHAPES,
  TASK_CAPABILITIES,
  TASK_STATUSES,
  TIME_SOURCES,
  TRAVEL_TIME_SOURCES,
  TURN_DIRECTIONS,
  TURN_STATUSES,
  VAT_SCHEMES,
  type DocumentIssuer,
  type LeadNudge,
  type DocumentSubcontractor,
  type MonthlyCisStatementDocument,
  type FlexTier,
  type SavedCheckoutPrice,
  type PostalAddress,
  type PricedLine,
  type RoomDraft,
  type WelcomeGiftGrant,
  type ArrivalTold,
  type EarlyStartHow,
  type SendLine,
  LANDLORD_CHARGE_STATUSES,
  LANDLORD_PLAN_END_REASONS,
  LANDLORD_PLAN_STATUSES,
  type TouchPayload,
} from '@handy-os/contracts';

// ---------------------------------------------------------------- column and constraint helpers

const id = () => uuid('id').notNull().defaultRandom();
const businessId = () =>
  uuid('business_id')
    .notNull()
    .references(() => businesses.id);
const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => at('created_at').notNull().defaultNow();

const quoted = (values: readonly string[]): string => {
  for (const v of values) if (!/^[a-z0-9_.:]+$/.test(v)) throw new Error(`not a vocabulary word: ${v}`);
  return values.map((v) => `'${v}'`).join(', ');
};

/** The CHECK that holds an enumerated column to its vocabulary. */
const oneOf = (name: string, column: AnyPgColumn, values: readonly string[]) =>
  check(name, sql`${column} in (${sql.raw(quoted(values))})`);

/** The CHECK that holds a column to the actor vocabulary (party:<uuid>, agent:<name>, system:<name>). */
const isActor = (name: string, column: AnyPgColumn) =>
  check(name, sql`${column} ~ ${sql.raw(`'${ACTOR_PATTERN}'`)}`);

/** Whether a column holds a phone number in the one stored form, E.164, as a SQL condition. */
const isE164 = (column: AnyPgColumn) => sql`${column} ~ ${sql.raw(`'${E164_PATTERN}'`)}`;

/** Whether a column holds an email address in the one stored form, lower case, as a SQL condition. */
const isEmail = (column: AnyPgColumn) =>
  sql`(${column} = lower(${column}) and ${column} ~ ${sql.raw(`'${EMAIL_PATTERN}'`)})`;

type Pair = [AnyPgColumn, AnyPgColumn];

/** A reference that cannot cross a business: `(business_id, x_id)` onto the target's `(business_id, id)`. */
const within = (name: string, columns: Pair, foreignColumns: Pair) =>
  foreignKey({ name, columns, foreignColumns });

// ---------------------------------------------------------------- business

export const businesses = pgTable(
  'businesses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    tradingName: text('trading_name').notNull(),
    legalEntity: text('legal_entity'),
    vatRegistered: boolean('vat_registered').notNull().default(false),
    vatNumber: text('vat_number'),
    brand: jsonb('brand').notNull().default({}),
    region: text('region'),
    defaultCurrency: text('default_currency').notNull().default('GBP'),
    /** A synthetic business that exists for tests and never trades. */
    isTest: boolean('is_test').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [unique('businesses_slug_key').on(t.slug)],
);

// ---------------------------------------------------------------- parties and identity

export const parties = pgTable(
  'parties',
  {
    id: id(),
    businessId: businessId(),
    kind: text('kind', { enum: PARTY_KINDS }).notNull(),
    displayName: text('display_name').notNull(),
    /** Set when this party was merged into another; the other is the one to use. */
    mergedIntoPartyId: uuid('merged_into_party_id'),
    createdFrom: text('created_from', { enum: PARTY_SOURCES }).notNull(),
    /** The page and campaign tags of the first contact that carried any, set once with its event. A closed shape, never words. */
    firstTouch: jsonb('first_touch').$type<TouchPayload>(),
    /** Set when the person's personal data was erased (@handy-os/compliance); the name is gone. */
    erasedAt: at('erased_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('parties_merged_into_fk', [t.businessId, t.mergedIntoPartyId], [t.businessId, t.id]),
    oneOf('parties_kind_check', t.kind, PARTY_KINDS),
    oneOf('parties_created_from_check', t.createdFrom, PARTY_SOURCES),
  ],
);

export const partyIdentifiers = pgTable(
  'party_identifiers',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    kind: text('kind', { enum: IDENTIFIER_KINDS }).notNull(),
    /** Canonical: E.164 for a phone, lower case for an email. */
    value: text('value').notNull(),
    /** The channel a turn proved this identifier on, and when. */
    provenOn: text('proven_on', { enum: CHANNELS }),
    provenAt: at('proven_at'),
    source: text('source').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    /**
     * Set when the address was erased: `value` no longer holds it (`erased:<id>`), so nothing can
     * reach or match the person by it.
     */
    erasedAt: at('erased_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('party_identifiers_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    // One contact point is one row in a business, whoever it belongs to.
    unique('party_identifiers_value_key').on(t.businessId, t.kind, t.value),
    oneOf('party_identifiers_kind_check', t.kind, IDENTIFIER_KINDS),
    oneOf('party_identifiers_proven_on_check', t.provenOn, CHANNELS),
    // One phone identity: a phone is stored as E.164 and an email lower case, or not at all.
    // An erased address holds `erased:<its id>` instead, and nothing else does.
    check(
      'party_identifiers_phone_check',
      sql`${t.kind} <> 'phone_e164' or ${t.erasedAt} is not null or ${isE164(t.value)}`,
    ),
    check(
      'party_identifiers_email_check',
      sql`${t.kind} <> 'email' or ${t.erasedAt} is not null or ${isEmail(t.value)}`,
    ),
    check('party_identifiers_erased_check', sql`(${t.erasedAt} is null) = (${t.value} not like 'erased:%')`),
    check('party_identifiers_proven_check', sql`(${t.provenOn} is null) = (${t.provenAt} is null)`),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    orgPartyId: uuid('org_party_id').notNull(),
    role: text('role', { enum: MEMBERSHIP_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('memberships_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('memberships_org_party_fk', [t.businessId, t.orgPartyId], [parties.businessId, parties.id]),
    unique('memberships_member_key').on(t.businessId, t.partyId, t.orgPartyId, t.role),
    oneOf('memberships_role_check', t.role, MEMBERSHIP_ROLES),
  ],
);

export const roleAssignments = pgTable(
  'role_assignments',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    /** Never defaulted: a row exists only because someone granted the role. */
    role: text('role', { enum: ROLES }).notNull(),
    /**
     * Read by nothing: scoped rights live in `access_grants`. Kept while a build that still writes it can
     * run beside this one, in a deploy or after a rollback; a later migration drops it.
     */
    scopes: jsonb('scopes').notNull().default({}),
    grantedBy: text('granted_by').notNull(),
    grantedAt: at('granted_at').notNull().defaultNow(),
    revokedBy: text('revoked_by'),
    revokedAt: at('revoked_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('role_assignments_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    // A party holds a role at most once at a time; a revoked row stays as history.
    uniqueIndex('role_assignments_live_key')
      .on(t.businessId, t.partyId, t.role)
      .where(sql`${t.revokedAt} is null`),
    oneOf('role_assignments_role_check', t.role, ROLES),
    isActor('role_assignments_granted_by_check', t.grantedBy),
    isActor('role_assignments_revoked_by_check', t.revokedBy),
    check('role_assignments_revoked_check', sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
  ],
);

/**
 * Who may sign in as a party: the link between a login at a hosted provider and a person here.
 *
 * A row exists only because someone with the authority invited or linked that person; signing up at
 * the provider creates nothing. An invitation is a row with no subject yet, and it is claimed once,
 * by the login the provider says accepted it. The row carries no role: a linked login with no role
 * assignment may do nothing.
 */
export const loginIdentities = pgTable(
  'login_identities',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    provider: text('provider', { enum: LOGIN_PROVIDERS }).notNull(),
    /** The provider's id for the login. Null while the invitation has not been claimed. */
    subject: text('subject'),
    invitedBy: text('invited_by').notNull(),
    invitedAt: at('invited_at').notNull().defaultNow(),
    /** When an unclaimed invitation stops being claimable. Null for a login linked directly. */
    inviteExpiresAt: at('invite_expires_at'),
    /**
     * The sha256 of the invitation link's token, hex: the link sent to the person's phone, which
     * claims the invitation when they sign in with it. Never the token itself. Null for a login
     * linked directly, and for an invitation claimed only through the provider's own invitation.
     */
    inviteTokenHash: text('invite_token_hash'),
    linkedAt: at('linked_at'),
    revokedBy: text('revoked_by'),
    revokedAt: at('revoked_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('login_identities_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    // One login is one party in a business; a revoked row stays as history.
    uniqueIndex('login_identities_live_subject_key')
      .on(t.businessId, t.provider, t.subject)
      .where(sql`${t.revokedAt} is null`),
    uniqueIndex('login_identities_invite_token_key').on(t.businessId, t.inviteTokenHash),
    oneOf('login_identities_provider_check', t.provider, LOGIN_PROVIDERS),
    isActor('login_identities_invited_by_check', t.invitedBy),
    isActor('login_identities_revoked_by_check', t.revokedBy),
    check('login_identities_linked_check', sql`(${t.subject} is null) = (${t.linkedAt} is null)`),
    check('login_identities_subject_check', sql`${t.subject} is null or ${t.subject} <> ''`),
    check('login_identities_revoked_check', sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
  ],
);

export const consents = pgTable(
  'consents',
  {
    id: id(),
    businessId: businessId(),
    partyIdentifierId: uuid('party_identifier_id').notNull(),
    kind: text('kind', { enum: CONSENT_KINDS }).notNull(),
    scope: text('scope', { enum: CONSENT_SCOPES }).notNull(),
    /** The channel it was given on; null when it was recorded by hand. */
    channel: text('channel', { enum: CHANNELS }),
    recordedFromTurnId: uuid('recorded_from_turn_id'),
    recordedAt: at('recorded_at').notNull().defaultNow(),
    liftedBy: text('lifted_by'),
    liftedAt: at('lifted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'consents_party_identifier_fk',
      [t.businessId, t.partyIdentifierId],
      [partyIdentifiers.businessId, partyIdentifiers.id],
    ),
    within('consents_turn_fk', [t.businessId, t.recordedFromTurnId], [turns.businessId, turns.id]),
    // One address is one live row per kind and scope, keyed on the canonical identifier.
    uniqueIndex('consents_live_key')
      .on(t.businessId, t.partyIdentifierId, t.kind, t.scope)
      .where(sql`${t.liftedAt} is null`),
    oneOf('consents_kind_check', t.kind, CONSENT_KINDS),
    oneOf('consents_scope_check', t.scope, CONSENT_SCOPES),
    oneOf('consents_channel_check', t.channel, CHANNELS),
    isActor('consents_lifted_by_check', t.liftedBy),
    check('consents_lifted_check', sql`(${t.liftedAt} is null) = (${t.liftedBy} is null)`),
  ],
);

// ---------------------------------------------------------------- property, objective, job, task

export const properties = pgTable(
  'properties',
  {
    id: id(),
    businessId: businessId(),
    /** Structured: line1, line2, town, county. */
    address: jsonb('address').notNull().default({}),
    postcode: text('postcode'),
    placeId: text('place_id'),
    /** The normalised address two records of one property share. */
    dedupeKey: text('dedupe_key').notNull(),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    /**
     * Where the point came from: `postcode` is the full postcode's own point, `district` the centre
     * of its postcode district, used when the full postcode is not in the directory. Null on a point
     * recorded before this was kept, which was always the postcode's own.
     */
    locationSource: text('location_source', { enum: ['postcode', 'district'] }),
    accessNotes: text('access_notes'),
    parkingNotes: text('parking_notes'),
    propertyType: text('property_type'),
    /** What the landlord said, for the rental database; null until they have. */
    bedrooms: integer('bedrooms'),
    /** How many rooms are let on their own, from 2; null is a home let to one household. */
    letRooms: integer('let_rooms'),
    /** The landlord said the home has no gas supply, so there is no gas safety record to keep. */
    noGas: boolean('no_gas').notNull().default(false),
    ownerPartyId: uuid('owner_party_id'),
    /** The agent or manager, when it is not the owner. */
    managingPartyId: uuid('managing_party_id'),
    /** Set when the address and notes were removed under erasure (@handy-os/compliance). */
    redactedAt: at('redacted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('properties_owner_party_fk', [t.businessId, t.ownerPartyId], [parties.businessId, parties.id]),
    within(
      'properties_managing_party_fk',
      [t.businessId, t.managingPartyId],
      [parties.businessId, parties.id],
    ),
    unique('properties_dedupe_key').on(t.businessId, t.dedupeKey),
  ],
);

// ---------------------------------------------------------------- landlords and their tenants

/**
 * A landlord or property manager Ben keeps. Their homes are the properties that name them: as
 * manager, or as owner where nobody manages it for them.
 */
export const landlords = pgTable(
  'landlords',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    kind: text('kind', { enum: LANDLORD_KINDS }).notNull(),
    /** The sha256 of the live private link, hex. Never the token itself. */
    linkTokenHash: text('link_token_hash'),
    linkExpiresAt: at('link_expires_at'),
    /** The WhatsApp confirmation under way: its code, and the sha256 of the waiting browser's token. */
    confirmCode: text('confirm_code'),
    confirmHash: text('confirm_hash'),
    confirmExpiresAt: at('confirm_expires_at'),
    /**
     * A confirmed browser's token (sha256), and the link it was confirmed with: the token opens the
     * page only while that is still the live link, so it ends when the link does.
     */
    browserHash: text('browser_hash'),
    browserLinkHash: text('browser_link_hash'),
    /** The landlord page address's `from` tag when they first sent its form with one. */
    fromTag: text('from_tag'),
    addedBy: text('added_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('landlords_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('landlords_party_key').on(t.businessId, t.partyId),
    unique('landlords_link_token_key').on(t.businessId, t.linkTokenHash),
    unique('landlords_confirm_key').on(t.businessId, t.confirmHash),
    unique('landlords_browser_key').on(t.businessId, t.browserHash),
    check(
      'landlords_confirm_check',
      sql`(${t.confirmCode} is null) = (${t.confirmHash} is null) and (${t.confirmHash} is null) = (${t.confirmExpiresAt} is null)`,
    ),
    check('landlords_browser_check', sql`(${t.browserHash} is null) = (${t.browserLinkHash} is null)`),
    oneOf('landlords_kind_check', t.kind, LANDLORD_KINDS),
    isActor('landlords_added_by_check', t.addedBy),
    check('landlords_link_check', sql`(${t.linkTokenHash} is null) = (${t.linkExpiresAt} is null)`),
  ],
);

export const landlordNotes = pgTable(
  'landlord_notes',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    body: text('body').notNull(),
    /** Whether Ben spoke to them: what "who to ring next" counts from. */
    spoke: boolean('spoke').notNull(),
    notedBy: text('noted_by').notNull(),
    notedAt: at('noted_at').notNull().defaultNow(),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('landlord_notes_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    isActor('landlord_notes_noted_by_check', t.notedBy),
  ],
);

/**
 * The office's note on a customer or on a home. A handyman reads it only while a job is booked for
 * them: a person's note on that person's jobs at any address, a home's on any customer's job there.
 * A landlord's note (`landlord_notes`) is never one: it is the office's own.
 */
export const notes = pgTable(
  'notes',
  {
    id: id(),
    businessId: businessId(),
    /** Exactly one of the two is set: who or what the note is about. */
    partyId: uuid('party_id'),
    propertyId: uuid('property_id'),
    body: text('body').notNull(),
    notedBy: text('noted_by').notNull(),
    notedAt: at('noted_at').notNull().defaultNow(),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('notes_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('notes_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    check('notes_subject_check', sql`(${t.partyId} is null) <> (${t.propertyId} is null)`),
    isActor('notes_noted_by_check', t.notedBy),
    index('notes_party_idx').on(t.businessId, t.partyId),
    index('notes_property_idx').on(t.businessId, t.propertyId),
  ],
);

/** One person living in one of a landlord's homes. Moving out ends the row; it is never removed. */
export const tenancies = pgTable(
  'tenancies',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    tenantPartyId: uuid('tenant_party_id').notNull(),
    /**
     * The name they were added under. A number somebody already holds keeps that person's own name,
     * so this is what the landlord and Ben see for this home.
     */
    givenName: text('given_name').notNull(),
    startedAt: at('started_at').notNull().defaultNow(),
    addedBy: text('added_by').notNull(),
    endedAt: at('ended_at'),
    endedBy: text('ended_by'),
    welcomedAt: at('welcomed_at'),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('tenancies_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('tenancies_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('tenancies_tenant_fk', [t.businessId, t.tenantPartyId], [parties.businessId, parties.id]),
    uniqueIndex('tenancies_live_key')
      .on(t.businessId, t.propertyId, t.tenantPartyId)
      .where(sql`${t.endedAt} is null`),
    index('tenancies_tenant_idx').on(t.businessId, t.tenantPartyId),
    isActor('tenancies_added_by_check', t.addedBy),
    isActor('tenancies_ended_by_check', t.endedBy),
    check('tenancies_ended_check', sql`(${t.endedAt} is null) = (${t.endedBy} is null)`),
  ],
);

/**
 * One of the two visits a year a landlord's home gets. It is not a job: nothing is quoted or paid
 * for it. While `booked` it takes its half day in the handyman's diary through the one resolver.
 */
export const homeVisits = pgTable(
  'home_visits',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    status: text('status', { enum: HOME_VISIT_STATUSES }).notNull(),
    /** The day it is wanted by: the day the home joined, or six months after the visit before. */
    dueOn: date('due_on').notNull(),
    day: date('day'),
    slot: text('slot', { enum: HOME_VISIT_SLOTS }),
    contractorPartyId: uuid('contractor_party_id'),
    bookedBy: text('booked_by'),
    bookedAt: at('booked_at'),
    /** Counts the days it has been given, so each one is told of once. Zero: never booked. */
    bookingNo: integer('booking_no').notNull().default(0),
    /** The tenancies sent written notice of the day it is booked on now, and when each left. */
    notices: jsonb('notices').$type<{ tenancyId: string; sentAt: string }[]>().notNull().default([]),
    landlordToldAt: at('landlord_told_at'),
    startedAt: at('started_at'),
    finishedAt: at('finished_at'),
    finishedBy: uuid('finished_by'),
    /** What finishing it earns the handyman, before any deduction, as it stood when he finished. */
    payPence: integer('pay_pence'),
    /** The let rooms the handyman found at this visit; null when the home has none or it was not finished. */
    letRoomsSeen: integer('let_rooms_seen'),
    /** How well the tenant looked after the home, 1 to 5, for the landlord. Null where nobody lives or it was not scored. */
    upkeepScore: integer('upkeep_score'),
    /** The sha256 of the live link to its report, hex. Never the token itself. */
    reportTokenHash: text('report_token_hash'),
    reportExpiresAt: at('report_expires_at'),
    reportSentAt: at('report_sent_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('home_visits_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('home_visits_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within(
      'home_visits_contractor_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    within('home_visits_finished_by_fk', [t.businessId, t.finishedBy], [parties.businessId, parties.id]),
    uniqueIndex('home_visits_open_key')
      .on(t.businessId, t.propertyId)
      .where(sql`${t.status} <> 'done'`),
    unique('home_visits_report_token_key').on(t.businessId, t.reportTokenHash),
    index('home_visits_diary_idx').on(t.businessId, t.contractorPartyId, t.day),
    oneOf('home_visits_status_check', t.status, HOME_VISIT_STATUSES),
    oneOf('home_visits_slot_check', t.slot, HOME_VISIT_SLOTS),
    isActor('home_visits_booked_by_check', t.bookedBy),
    check(
      'home_visits_booking_check',
      sql`(${t.status} = 'planned') = (${t.day} is null) and (${t.day} is null) = (${t.slot} is null) and (${t.day} is null) = (${t.contractorPartyId} is null) and (${t.day} is null) = (${t.bookedBy} is null) and (${t.day} is null) = (${t.bookedAt} is null) and (${t.day} is null or ${t.bookingNo} > 0)`,
    ),
    check(
      'home_visits_finished_check',
      sql`(${t.status} = 'done') = (${t.finishedAt} is not null) and (${t.finishedAt} is null) = (${t.finishedBy} is null) and (${t.finishedAt} is null or ${t.startedAt} is not null)`,
    ),
    check(
      'home_visits_pay_check',
      sql`${t.payPence} is null or (${t.status} = 'done' and ${t.payPence} > 0)`,
    ),
    check('home_visits_upkeep_check', sql`${t.upkeepScore} is null or ${t.upkeepScore} between 1 and 5`),
    check('home_visits_report_check', sql`(${t.reportTokenHash} is null) = (${t.reportExpiresAt} is null)`),
  ],
);

/** One line of a visit's checklist: a room, an alarm or damp, and what the handyman found and did. */
export const homeVisitChecks = pgTable(
  'home_visit_checks',
  {
    id: id(),
    businessId: businessId(),
    visitId: uuid('visit_id').notNull(),
    position: integer('position').notNull(),
    kind: text('kind', { enum: HOME_CHECK_KINDS }).notNull(),
    name: text('name').notNull(),
    state: text('state', { enum: HOME_CHECK_STATES }),
    note: text('note').notNull().default(''),
    photoId: uuid('photo_id'),
    beforeId: uuid('before_id'),
    afterId: uuid('after_id'),
    fixMinutes: integer('fix_minutes').notNull().default(0),
    /** The repair opened from it, for something that needs more than the visit includes. */
    repairJobId: uuid('repair_job_id'),
    /** The narrated clip of the room. It counts as the room's photo. */
    videoId: uuid('video_id'),
    /** Handy's reading of that clip, for the handyman to confirm. Null until read. */
    draft: jsonb('draft').$type<RoomDraft>(),
    draftConfirmedAt: at('draft_confirmed_at'),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('home_visit_checks_visit_fk', [t.businessId, t.visitId], [homeVisits.businessId, homeVisits.id]),
    within('home_visit_checks_photo_fk', [t.businessId, t.photoId], [documents.businessId, documents.id]),
    within('home_visit_checks_before_fk', [t.businessId, t.beforeId], [documents.businessId, documents.id]),
    within('home_visit_checks_after_fk', [t.businessId, t.afterId], [documents.businessId, documents.id]),
    within('home_visit_checks_video_fk', [t.businessId, t.videoId], [documents.businessId, documents.id]),
    within('home_visit_checks_repair_fk', [t.businessId, t.repairJobId], [jobs.businessId, jobs.id]),
    unique('home_visit_checks_position_key').on(t.businessId, t.visitId, t.position),
    oneOf('home_visit_checks_kind_check', t.kind, HOME_CHECK_KINDS),
    oneOf('home_visit_checks_state_check', t.state, HOME_CHECK_STATES),
    check(
      'home_visit_checks_minutes_check',
      sql`${t.fixMinutes} >= 0 and (${t.fixMinutes} = 0 or ${t.state} = 'fixed')`,
    ),
  ],
);

/**
 * A safety or energy paper Handy keeps for a let home. Adding a newer one of a kind supersedes the
 * one before it, which stays: papers are kept records.
 */
export const homePapers = pgTable(
  'home_papers',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    kind: text('kind', { enum: HOME_PAPER_KINDS }).notNull(),
    /** When it runs out. */
    dueOn: date('due_on').notNull(),
    /** A gas safety record's issue date, which the rental database asks for; typed by the landlord. */
    issuedOn: date('issued_on'),
    /** An energy certificate's reference number, or a licence's number. */
    reference: text('reference'),
    /** For an energy certificate: whether the tenant was given it. */
    givenToTenant: boolean('given_to_tenant'),
    documentId: uuid('document_id').notNull(),
    addedBy: text('added_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('home_papers_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('home_papers_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('home_papers_document_fk', [t.businessId, t.documentId], [documents.businessId, documents.id]),
    // The typed answers are in the key so filing the same file again with a corrected one is kept, while
    // an identical retry still dedupes.
    unique('home_papers_filed_key')
      .on(t.businessId, t.propertyId, t.kind, t.documentId, t.dueOn, t.issuedOn, t.reference, t.givenToTenant)
      .nullsNotDistinct(),
    index('home_papers_home_idx').on(t.businessId, t.propertyId),
    oneOf('home_papers_kind_check', t.kind, HOME_PAPER_KINDS),
    isActor('home_papers_added_by_check', t.addedBy),
  ],
);

/**
 * Something a home's tenant reported that is no repair yet: an issue put right with a safe fix and
 * needing no call-out (`sorted`, or `reopened` once the fix did not hold), or a request that can wait
 * (a `wish`). `tenantPartyId` is who reported it. `jobId` is the job the report came in on, and for a
 * wish the repair it became; `visitId` the visit a wish rides.
 */
export const homeIssues = pgTable(
  'home_issues',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    tenantPartyId: uuid('tenant_party_id'),
    kind: text('kind', { enum: HOME_ISSUE_KINDS }).notNull(),
    status: text('status', { enum: HOME_ISSUE_STATUSES }).notNull(),
    /** The tenant's words, shortened: what the issue is. Redacted with the tenant's other words. */
    title: text('title').notNull(),
    jobId: uuid('job_id'),
    visitId: uuid('visit_id'),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    /** When it was sorted, done, priced or dismissed. */
    settledAt: at('settled_at'),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('home_issues_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('home_issues_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('home_issues_tenant_fk', [t.businessId, t.tenantPartyId], [parties.businessId, parties.id]),
    within('home_issues_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('home_issues_visit_fk', [t.businessId, t.visitId], [homeVisits.businessId, homeVisits.id]),
    index('home_issues_home_idx').on(t.businessId, t.propertyId),
    // One sorted issue for a report, so saying "that worked" twice on one job records it once.
    uniqueIndex('home_issues_sorted_job_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.kind} = 'sorted' and ${t.jobId} is not null`),
    // The same wish said twice at one home waits once.
    uniqueIndex('home_issues_open_wish_key')
      .on(t.businessId, t.propertyId, t.title)
      .where(sql`${t.status} in ('wished', 'next_visit') and ${t.redactedAt} is null`),
    oneOf('home_issues_kind_check', t.kind, HOME_ISSUE_KINDS),
    oneOf('home_issues_status_check', t.status, HOME_ISSUE_STATUSES),
    isActor('home_issues_created_by_check', t.createdBy),
    check(
      'home_issues_status_kind_check',
      sql`(${t.kind} = 'sorted' and ${t.status} in ('sorted', 'reopened')) or (${t.kind} = 'wish' and ${t.status} in ('wished', 'next_visit', 'done', 'priced', 'dismissed'))`,
    ),
    check(
      'home_issues_visit_check',
      sql`(${t.status} = 'next_visit' and ${t.visitId} is not null) or (${t.status} = 'wished' and ${t.visitId} is null) or ${t.status} not in ('next_visit', 'wished')`,
    ),
  ],
);

/**
 * Where one thing is in a let home. There is one row for each kind of place in a home: writing it
 * again replaces the words and moves `updatedAt`, and the event record keeps that it changed.
 */
export const homePlaces = pgTable(
  'home_places',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    kind: text('kind', { enum: HOME_PLACE_KINDS }).notNull(),
    /** `where` is reserved in SQL. */
    location: text('location').notNull(),
    note: text('note').notNull().default(''),
    updatedBy: text('updated_by').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('home_places_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('home_places_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    unique('home_places_kind_key').on(t.businessId, t.propertyId, t.kind),
    oneOf('home_places_kind_check', t.kind, HOME_PLACE_KINDS),
    isActor('home_places_updated_by_check', t.updatedBy),
  ],
);

/** One thing in a let home's inventory. Taking it off sets `removedAt`; the row is kept. */
export const homeItems = pgTable(
  'home_items',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    item: text('item').notNull(),
    make: text('make').notNull().default(''),
    model: text('model').notNull().default(''),
    year: integer('year'),
    addedBy: text('added_by').notNull(),
    createdAt: createdAt(),
    photoId: uuid('photo_id'),
    removedAt: at('removed_at'),
    removedBy: text('removed_by'),
    redactedAt: at('redacted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('home_items_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('home_items_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('home_items_photo_fk', [t.businessId, t.photoId], [documents.businessId, documents.id]),
    index('home_items_home_idx').on(t.businessId, t.propertyId),
    isActor('home_items_added_by_check', t.addedBy),
    isActor('home_items_removed_by_check', t.removedBy),
    check('home_items_removed_check', sql`(${t.removedAt} is null) = (${t.removedBy} is null)`),
    check('home_items_year_check', sql`${t.year} is null or ${t.year} between 1900 and 2100`),
  ],
);

export const objectives = pgTable(
  'objectives',
  {
    id: id(),
    businessId: businessId(),
    title: text('title').notNull(),
    requestedByPartyId: uuid('requested_by_party_id').notNull(),
    propertyId: uuid('property_id'),
    deadline: date('deadline'),
    budgetPence: integer('budget_pence'),
    status: text('status', { enum: OBJECTIVE_STATUSES }).notNull().default('open'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'objectives_requested_by_fk',
      [t.businessId, t.requestedByPartyId],
      [parties.businessId, parties.id],
    ),
    within('objectives_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    oneOf('objectives_status_check', t.status, OBJECTIVE_STATUSES),
    check('objectives_budget_check', sql`${t.budgetPence} is null or ${t.budgetPence} >= 0`),
  ],
);

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    businessId: businessId(),
    /** Every job belongs to an objective; until multi-trade work it is an objective of one job. */
    objectiveId: uuid('objective_id').notNull(),
    /** Null while the enquiry has not said where. */
    propertyId: uuid('property_id'),
    customerPartyId: uuid('customer_party_id').notNull(),
    /** The current scope; a change is a new version, never an edit of a sent one. */
    scope: jsonb('scope').notNull().default({}),
    scopeVersion: integer('scope_version').notNull().default(1),
    customerTimeframe: jsonb('customer_timeframe').$type<CustomerTimeframe>(),
    /**
     * Set on a tenant's repair once it is the landlord's to pay for: the tenant, whom Handy talks to
     * about the visit, while `customerPartyId` is the landlord (contracts' `tenant-repair.ts`).
     */
    tenantPartyId: uuid('tenant_party_id'),
    /** When the tenant said they are in: the only days such a repair is offered. */
    tenantDays: jsonb('tenant_days').$type<TenantDay[]>(),
    /**
     * The payer named on the quote: a party holding a name and nothing else, whom the quote page
     * greets and the invoice prints in the customer's place. Written only by `setPayerName`
     * (@handy-os/identity), which keeps the one party for the job's life, so erasing the customer
     * always finds the name.
     */
    payerPartyId: uuid('payer_party_id'),
    /**
     * Set when the landlord paid and left the day to the tenant: the tenant's own link (a token that
     * carries the business, as a quote link's) and when it was made. Null on every other job.
     */
    tenantPickToken: text('tenant_pick_token'),
    tenantPicksAt: at('tenant_picks_at'),
    stage: text('stage', { enum: JOB_STAGES }).notNull().default('enquiry'),
    /** The handyman's last tap: on my way, arrived, complete. Null until he sets off. */
    progressStep: text('progress_step', { enum: PROGRESS_STEPS }),
    complexity: text('complexity', { enum: JOB_COMPLEXITIES }),
    regulatedFlags: text('regulated_flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    keepAnEye: boolean('keep_an_eye').notNull().default(false),
    /** When the offer chain ran out and the job went to the operator. */
    escalatedToOperatorAt: at('escalated_to_operator_at'),
    /** The seasonal offer the customer came from (`marketing.offers`), set once, with its event. */
    offerKey: text('offer_key'),
    /** The customer's first touch when the job was opened, copied once with its event. */
    firstTouch: jsonb('first_touch').$type<TouchPayload>(),
    closedAt: at('closed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('jobs_objective_fk', [t.businessId, t.objectiveId], [objectives.businessId, objectives.id]),
    within('jobs_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('jobs_customer_party_fk', [t.businessId, t.customerPartyId], [parties.businessId, parties.id]),
    within('jobs_tenant_party_fk', [t.businessId, t.tenantPartyId], [parties.businessId, parties.id]),
    within('jobs_payer_party_fk', [t.businessId, t.payerPartyId], [parties.businessId, parties.id]),
    index('jobs_tenant_idx').on(t.businessId, t.tenantPartyId),
    uniqueIndex('jobs_tenant_pick_token_key').on(t.businessId, t.tenantPickToken),
    index('jobs_property_idx').on(t.businessId, t.propertyId),
    index('jobs_customer_idx').on(t.businessId, t.customerPartyId),
    oneOf('jobs_stage_check', t.stage, JOB_STAGES),
    oneOf('jobs_progress_step_check', t.progressStep, PROGRESS_STEPS),
    oneOf('jobs_complexity_check', t.complexity, JOB_COMPLEXITIES),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    title: text('title').notNull(),
    trade: text('trade'),
    requiredSkills: text('required_skills')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    requiredAccreditations: text('required_accreditations')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The person doing it, once one is; `capability` says what kind of worker it needs. */
    assigneePartyId: uuid('assignee_party_id'),
    capability: text('capability', { enum: TASK_CAPABILITIES }),
    estimatedMinutes: integer('estimated_minutes'),
    verifiedMinutes: integer('verified_minutes'),
    status: text('status', { enum: TASK_STATUSES }).notNull().default('pending'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('tasks_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('tasks_assignee_party_fk', [t.businessId, t.assigneePartyId], [parties.businessId, parties.id]),
    index('tasks_job_idx').on(t.businessId, t.jobId),
    oneOf('tasks_capability_check', t.capability, TASK_CAPABILITIES),
    oneOf('tasks_status_check', t.status, TASK_STATUSES),
    check(
      'tasks_minutes_check',
      sql`(${t.estimatedMinutes} is null or ${t.estimatedMinutes} >= 0) and (${t.verifiedMinutes} is null or ${t.verifiedMinutes} >= 0)`,
    ),
  ],
);

/** A task that cannot start until another has finished (plaster before paint). */
export const taskDependencies = pgTable(
  'task_dependencies',
  {
    id: id(),
    businessId: businessId(),
    taskId: uuid('task_id').notNull(),
    dependsOnTaskId: uuid('depends_on_task_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('task_dependencies_task_fk', [t.businessId, t.taskId], [tasks.businessId, tasks.id]),
    within(
      'task_dependencies_depends_on_fk',
      [t.businessId, t.dependsOnTaskId],
      [tasks.businessId, tasks.id],
    ),
    unique('task_dependencies_pair_key').on(t.businessId, t.taskId, t.dependsOnTaskId),
    check('task_dependencies_not_self_check', sql`${t.taskId} <> ${t.dependsOnTaskId}`),
  ],
);

// ---------------------------------------------------------------- offers and assignments

/** One job put to one contractor. The chain is offers in rank order, each naming the next. */
export const offers = pgTable(
  'offers',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    /** The matcher's order, from 1. */
    rank: integer('rank').notNull(),
    /** Why this contractor: skills, distance, availability, tier. */
    reasons: jsonb('reasons').notNull().default({}),
    offeredAt: at('offered_at').notNull().defaultNow(),
    expiresAt: at('expires_at').notNull(),
    response: text('response', { enum: OFFER_RESPONSES }),
    respondedAt: at('responded_at'),
    nextOfferId: uuid('next_offer_id'),
    /**
     * True for an offer to a handyman who had opened no working days: it is sent like any other, and
     * he accepts it only by picking days inside the customer's window (the founder's decision of
     * 18 Nov 2026). Before that decision such an offer was held unsent instead, `expiresAt` being when
     * the hold ran out; a hold that ended unsent closed as `lapsed`, and only such a row lapses.
     */
    awaitingDays: boolean('awaiting_days').notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('offers_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'offers_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    within('offers_next_offer_fk', [t.businessId, t.nextOfferId], [t.businessId, t.id]),
    unique('offers_rank_key').on(t.businessId, t.jobId, t.rank),
    // A job is in front of one handyman at a time: the chain cannot fork.
    uniqueIndex('offers_open_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.response} is null`),
    oneOf('offers_response_check', t.response, OFFER_RESPONSES),
    check('offers_rank_check', sql`${t.rank} >= 1`),
    check('offers_expiry_check', sql`${t.expiresAt} > ${t.offeredAt}`),
    check('offers_responded_check', sql`(${t.response} is null) = (${t.respondedAt} is null)`),
    // Only an offer marked `awaitingDays` lapses: a hold from before 18 Nov 2026 that ended unsent.
    check('offers_awaiting_days_check', sql`${t.awaitingDays} or ${t.response} is distinct from 'lapsed'`),
  ],
);

/** An accepted offer made durable. The assigned handyman is the only contractor who may speak to that customer. */
export const assignments = pgTable(
  'assignments',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    /** The offer it came from; null when the operator assigned by hand. */
    offerId: uuid('offer_id'),
    role: text('role', { enum: ASSIGNMENT_ROLES }).notNull(),
    assignedAt: at('assigned_at').notNull().defaultNow(),
    releasedAt: at('released_at'),
    releasedReason: text('released_reason'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('assignments_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'assignments_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    within('assignments_offer_fk', [t.businessId, t.offerId], [offers.businessId, offers.id]),
    // A job has one lead at a time.
    uniqueIndex('assignments_live_lead_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.role} = 'lead' and ${t.releasedAt} is null`),
    oneOf('assignments_role_check', t.role, ASSIGNMENT_ROLES),
    check('assignments_released_check', sql`(${t.releasedAt} is null) = (${t.releasedReason} is null)`),
  ],
);

/**
 * The pay a handyman agreed to take a job at, written once when the job became his and again when
 * the customer approved a new quote version while he held it. Worked out fresh from the approved
 * version, never copied from another handyman's row. Released rows stay as history. The state
 * (owed, sending, paid) is read from the payout and the ledger, never stored here.
 * Pence and the version's own pay rule only: no hourly pay, and materials are repaid at cost outside it.
 */
export const agreedPay = pgTable(
  'agreed_pay',
  {
    id: id(),
    businessId: businessId(),
    assignmentId: uuid('assignment_id').notNull(),
    jobId: uuid('job_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    /** His pay for the work the customer kept, by the version's own rule, before the route band and the gift. */
    labourPence: integer('labour_pence').notNull(),
    /** Pick a Day's route band the booking charged, net of its VAT. */
    routeBandPence: integer('route_band_pence').notNull().default(0),
    /** His pay for the welcome gift's visit time. */
    giftPence: integer('gift_pence').notNull().default(0),
    basis: text('basis', { enum: AGREED_PAY_BASES }).notNull(),
    /** The order of the assignment's rows: 1, 2, 3. A clock can tie or step back; a return to an earlier amount is still the newer row. */
    revision: integer('revision').notNull(),
    /** Which rule of the version worked it out, and that rule's own version (the pay tiers' version; 0 for a card or a share). */
    payRule: text('pay_rule', { enum: PAY_RULES }).notNull(),
    payRuleVersion: integer('pay_rule_version').notNull().default(0),
    agreedAt: at('agreed_at').notNull(),
    // For the record only: the order of an assignment's rows is `revision`, never this clock, which can tie or step back.
    createdAt: at('created_at')
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'agreed_pay_assignment_fk',
      [t.businessId, t.assignmentId],
      [assignments.businessId, assignments.id],
    ),
    within('agreed_pay_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'agreed_pay_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    within(
      'agreed_pay_quote_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    index('agreed_pay_job_idx').on(t.businessId, t.jobId),
    uniqueIndex('agreed_pay_revision_uq').on(t.businessId, t.assignmentId, t.revision),
    oneOf('agreed_pay_basis_check', t.basis, AGREED_PAY_BASES),
    oneOf('agreed_pay_rule_check', t.payRule, PAY_RULES),
    check(
      'agreed_pay_pence_check',
      sql`${t.labourPence} >= 0 and ${t.routeBandPence} >= 0 and ${t.giftPence} >= 0 and ${t.payRuleVersion} >= 0 and ${t.revision} >= 1`,
    ),
  ],
);

// ---------------------------------------------------------------- contractors: what they do, where, and when

/** A wall-clock time of day as 'HH:MM'. Two of them compare as text. */
const isTimeOfDay = (name: string, column: AnyPgColumn) =>
  check(name, sql`${column} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`);

/** What a handyman can do and where: what the matcher reads for skills and area. */
export const contractorProfiles = pgTable(
  'contractor_profiles',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    skills: text('skills')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    accreditations: text('accreditations')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Where he sets out from. Null while nobody has said: he is then matched on skills alone. */
    baseLatitude: doublePrecision('base_latitude'),
    baseLongitude: doublePrecision('base_longitude'),
    /** His base's postcode as Ben gave it; the point above is what the matcher reads. */
    basePostcode: text('base_postcode'),
    /** How far from his base he takes work. */
    radiusMiles: doublePrecision('radius_miles').notNull(),
    /** The business's rating of his work, 1 to 5. Null until somebody rates him: the matcher reads the middle. */
    rating: doublePrecision('rating'),
    /**
     * His quote skin (ruling 45): the photo and the short introduction the customer's quote page
     * shows for him once he has accepted the job. Each null until the business sets it. The photo is
     * a `profile_photo` document in the one object store; whoever shows it signs a read URL.
     */
    photoDocumentId: uuid('photo_document_id'),
    /**
     * His quote-page scenes (`HANDYMAN_SCENE_SLOTS`): each slot he has, to the `profile_photo`
     * document that holds it. Empty until the business sets one.
     */
    sceneDocumentIds: jsonb('scene_document_ids')
      .$type<Partial<Record<HandymanSceneSlot, string>>>()
      .notNull()
      .default({}),
    intro: text('intro'),
    /**
     * The free extra he adds to every quote he sends from the Feed: one line of Handy's list
     * (`picks.free_extras`), as he chose it on his Me page. Null until he chooses, and read as not
     * chosen once the line is no longer on the list: the first on the list goes then.
     */
    freeExtra: text('free_extra'),
    /**
     * His masked number (PRD requirement 18): one of the business's pool numbers, E.164, that his
     * customers see and reach him on. The business's, never his: null until Ben gives him one, and
     * when Ben takes it back it is the business's again.
     */
    maskedNumber: text('masked_number'),
    /**
     * Customer picks (21 Nov 2026): Ben approved him to offer for and claim jobs, and his insurance
     * holds to this day. Null until Ben vets him; either missing, he is never put to a customer.
     */
    approvedAt: at('approved_at'),
    insuredUntil: date('insured_until'),
    updatedBy: text('updated_by').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('contractor_profiles_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('contractor_profiles_party_key').on(t.businessId, t.partyId),
    // A masked number is one handyman's at a time.
    unique('contractor_profiles_masked_number_key').on(t.businessId, t.maskedNumber),
    check(
      'contractor_profiles_masked_number_check',
      sql`${t.maskedNumber} is null or ${isE164(t.maskedNumber)}`,
    ),
    isActor('contractor_profiles_updated_by_check', t.updatedBy),
    check('contractor_profiles_radius_check', sql`${t.radiusMiles} > 0`),
    check(
      'contractor_profiles_rating_check',
      sql`${t.rating} is null or (${t.rating} >= 1 and ${t.rating} <= 5)`,
    ),
    check('contractor_profiles_base_check', sql`(${t.baseLatitude} is null) = (${t.baseLongitude} is null)`),
    within(
      'contractor_profiles_photo_fk',
      [t.businessId, t.photoDocumentId],
      [documents.businessId, documents.id],
    ),
    check('contractor_profiles_scenes_check', sql`jsonb_typeof(${t.sceneDocumentIds}) = 'object'`),
    check(
      'contractor_profiles_intro_check',
      sql`${t.intro} is null or char_length(${t.intro}) between 1 and 400`,
    ),
  ],
);

/**
 * A handyman's rates: what the price writer prices his quotes at (WP5, PRD requirement 17). His
 * labour per hour, the least a job is charged, and his markup on price-list materials. Nobody edits
 * them in a quote: the quote editor reads them from here. One row per handyman; a handyman with none
 * is priced at the business's default rate card (the `quoting.rate_card` setting).
 */
export const contractorRateCards = pgTable(
  'contractor_rate_cards',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    hourlyPence: integer('hourly_pence').notNull(),
    minimumChargePence: integer('minimum_charge_pence').notNull().default(0),
    /** His markup on a price-list material's cost, in basis points (1500 is 15%). */
    materialsMarkupBps: integer('materials_markup_bps').notNull(),
    updatedBy: text('updated_by').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('contractor_rate_cards_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('contractor_rate_cards_party_key').on(t.businessId, t.partyId),
    isActor('contractor_rate_cards_updated_by_check', t.updatedBy),
    check(
      'contractor_rate_cards_money_check',
      sql`${t.hourlyPence} > 0 and ${t.minimumChargePence} >= 0 and ${t.materialsMarkupBps} between 0 and 10000`,
    ),
  ],
);

/**
 * A handyman's standing week: one row per weekday he has said anything about. A day is offered only
 * when it is active and somebody vouched for it (`confirmed_by`, `confirmed_at`); every write is a
 * vouch by whoever made it, so who switched a day on or off, and when, is always on the row.
 */
export const availabilityPatterns = pgTable(
  'availability_patterns',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    /** 0 is Sunday, 6 is Saturday. */
    dayOfWeek: integer('day_of_week').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    isActive: boolean('is_active').notNull(),
    /** The weekday's evening, switched on apart from its daytime (`is_active`): either, or both. */
    evening: boolean('evening').notNull().default(false),
    /** Null only on a row nobody has vouched for (an import): it is not offered until someone does. */
    confirmedBy: text('confirmed_by'),
    confirmedAt: at('confirmed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('availability_patterns_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('availability_patterns_day_key').on(t.businessId, t.partyId, t.dayOfWeek),
    check('availability_patterns_day_check', sql`${t.dayOfWeek} between 0 and 6`),
    isTimeOfDay('availability_patterns_start_check', t.startTime),
    isTimeOfDay('availability_patterns_end_check', t.endTime),
    check('availability_patterns_window_check', sql`${t.startTime} < ${t.endTime}`),
    isActor('availability_patterns_confirmed_by_check', t.confirmedBy),
    check(
      'availability_patterns_confirmed_check',
      sql`(${t.confirmedAt} is null) = (${t.confirmedBy} is null)`,
    ),
  ],
);

/**
 * One day a handyman typed in by hand: a day off, a one-off day he can work, or its evening alone.
 * It always wins over the standing week, including when it says no.
 */
export const availabilityExceptions = pgTable(
  'availability_exceptions',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    /** The calendar day in the business's time zone. */
    day: date('day').notNull(),
    isAvailable: boolean('is_available').notNull(),
    /** That date's evening, apart from its daytime (`is_available`). */
    evening: boolean('evening').notNull().default(false),
    /** The hours he can work that day; null when the daytime is a no. */
    startTime: text('start_time'),
    endTime: text('end_time'),
    setBy: text('set_by').notNull(),
    setAt: at('set_at').notNull().defaultNow(),
    /** Set when the typed day is taken back: the standing week decides the day again. Rows are never deleted. */
    clearedBy: text('cleared_by'),
    clearedAt: at('cleared_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('availability_exceptions_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    isActor('availability_exceptions_cleared_by_check', t.clearedBy),
    check('availability_exceptions_cleared_check', sql`(${t.clearedAt} is null) = (${t.clearedBy} is null)`),
    unique('availability_exceptions_day_key').on(t.businessId, t.partyId, t.day),
    isTimeOfDay('availability_exceptions_start_check', t.startTime),
    isTimeOfDay('availability_exceptions_end_check', t.endTime),
    check(
      'availability_exceptions_window_check',
      sql`(${t.startTime} is null) = (${t.endTime} is null) and (${t.startTime} is null or ${t.startTime} < ${t.endTime})`,
    ),
    isActor('availability_exceptions_set_by_check', t.setBy),
  ],
);

/**
 * One night a handyman is on call for out-of-hours emergencies: the night that starts on `night`'s
 * evening and runs to the next morning, bank holidays included. Marking it is the handyman's own
 * choice (call-out pay only, no standby fee). Taking a mark back keeps the row, saying who and when.
 */
export const onCallNights = pgTable(
  'on_call_nights',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    /** The calendar day, in the business's time zone, the night begins on. */
    night: date('night').notNull(),
    setBy: text('set_by').notNull(),
    setAt: at('set_at').notNull().defaultNow(),
    clearedBy: text('cleared_by'),
    clearedAt: at('cleared_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('on_call_nights_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('on_call_nights_night_key').on(t.businessId, t.partyId, t.night),
    isActor('on_call_nights_set_by_check', t.setBy),
    isActor('on_call_nights_cleared_by_check', t.clearedBy),
    check('on_call_nights_cleared_check', sql`(${t.clearedAt} is null) = (${t.clearedBy} is null)`),
  ],
);

/**
 * A night make-safe visit: one for a tenant's danger-now emergency at a landlord-plan home when
 * someone is on call. It keeps the offer chain (who was asked, when each ask ends) and the four
 * moments the home's record holds: reported, accepted, reached and made safe. One per job.
 */
export const nightVisits = pgTable(
  'night_visits',
  {
    id: id(),
    businessId: businessId(),
    /** The tenant's repair the emergency was reported on. */
    jobId: uuid('job_id').notNull(),
    /** The visit's own job: priced, charged and done on its own, so the repair is untouched. */
    visitJobId: uuid('visit_job_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    planId: uuid('plan_id').notNull(),
    /** Opened when a handyman accepts: the make-safe charge. */
    checkoutId: uuid('checkout_id'),
    status: text('status', { enum: NIGHT_VISIT_STATUSES }).notNull(),
    /** The handymen to ask, in order: at most the first two on call. */
    chain: jsonb('chain').$type<string[]>().notNull(),
    /** Those already asked. */
    asked: jsonb('asked').$type<string[]>().notNull().default([]),
    /** The handyman asked now, and when that ask ends; the end of Ben's own minutes while with him. */
    offeredTo: uuid('offered_to'),
    offerExpiresAt: at('offer_expires_at'),
    benAlertedAt: at('ben_alerted_at'),
    /** A handyman who accepted while his charge is being settled, and the arrival time he gave. */
    pendingBy: uuid('pending_by'),
    pendingArrivalAt: at('pending_arrival_at'),
    handymanPartyId: uuid('handyman_party_id'),
    /** The arrival time the accepting handyman gave. */
    arrivalAt: at('arrival_at'),
    minutes: integer('minutes').notNull(),
    pricePence: integer('price_pence').notNull(),
    /** What the handyman is paid for the visit, at the labour share the price was approved with. */
    payPence: integer('pay_pence').notNull().default(0),
    reportedAt: at('reported_at').notNull(),
    acceptedAt: at('accepted_at'),
    reachedAt: at('reached_at'),
    safeAt: at('safe_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('night_visits_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('night_visits_visit_job_fk', [t.businessId, t.visitJobId], [jobs.businessId, jobs.id]),
    within('night_visits_pending_fk', [t.businessId, t.pendingBy], [parties.businessId, parties.id]),
    unique('night_visits_visit_job_key').on(t.businessId, t.visitJobId),
    within('night_visits_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('night_visits_plan_fk', [t.businessId, t.planId], [landlordPlans.businessId, landlordPlans.id]),
    within('night_visits_offered_fk', [t.businessId, t.offeredTo], [parties.businessId, parties.id]),
    within('night_visits_handyman_fk', [t.businessId, t.handymanPartyId], [parties.businessId, parties.id]),
    unique('night_visits_job_key').on(t.businessId, t.jobId),
    index('night_visits_home_idx').on(t.businessId, t.propertyId, t.reportedAt),
    oneOf('night_visits_status_check', t.status, NIGHT_VISIT_STATUSES),
    check(
      'night_visits_stage_check',
      sql`(${t.acceptedAt} is null) = (${t.handymanPartyId} is null) and (${t.acceptedAt} is null) = (${t.arrivalAt} is null) and (${t.reachedAt} is null or ${t.acceptedAt} is not null) and (${t.safeAt} is null or ${t.reachedAt} is not null)`,
    ),
    check('night_visits_price_check', sql`${t.minutes} > 0 and ${t.pricePence} > 0`),
  ],
);

/** A day the whole business takes no work, whoever is free. */
export const blockedDates = pgTable(
  'blocked_dates',
  {
    id: id(),
    businessId: businessId(),
    day: date('day').notNull(),
    reason: text('reason'),
    blockedBy: text('blocked_by').notNull(),
    blockedAt: at('blocked_at').notNull().defaultNow(),
    liftedBy: text('lifted_by'),
    liftedAt: at('lifted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    // A day is blocked at most once at a time; a lifted row stays as history.
    uniqueIndex('blocked_dates_live_key')
      .on(t.businessId, t.day)
      .where(sql`${t.liftedAt} is null`),
    isActor('blocked_dates_blocked_by_check', t.blockedBy),
    isActor('blocked_dates_lifted_by_check', t.liftedBy),
    check('blocked_dates_lifted_check', sql`(${t.liftedAt} is null) = (${t.liftedBy} is null)`),
  ],
);

// ---------------------------------------------------------------- conversations and documents

/** One case file per customer across channels. */
export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    jobId: uuid('job_id'),
    /** Per channel: the messaging window, what is switched on. */
    channelState: jsonb('channel_state').notNull().default({}),
    control: text('control', { enum: CONVERSATION_CONTROLS }).notNull().default('desk'),
    /**
     * A person has taken the thread (PRD.md section 7, non-negotiable 7): the lead agent is muted and
     * the gate sends nothing automated to this customer until they release it. Written only by
     * `takeThread` and `releaseThread` in @handy-os/desk, with `human.took_thread` or
     * `human.released_thread`.
     */
    humanHoldsThread: boolean('human_holds_thread').notNull().default(false),
    /** Who holds it, `party:<uuid>`; set exactly while the thread is held. */
    threadHeldBy: text('thread_held_by'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('conversations_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('conversations_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    index('conversations_party_idx').on(t.businessId, t.partyId),
    oneOf('conversations_control_check', t.control, CONVERSATION_CONTROLS),
    isActor('conversations_thread_held_by_check', t.threadHeldBy),
    check('conversations_thread_hold_check', sql`${t.humanHoldsThread} = (${t.threadHeldBy} IS NOT NULL)`),
  ],
);

/** One message or call on a conversation, in either direction. */
export const turns = pgTable(
  'turns',
  {
    id: id(),
    businessId: businessId(),
    conversationId: uuid('conversation_id').notNull(),
    direction: text('direction', { enum: TURN_DIRECTIONS }).notNull(),
    channel: text('channel', { enum: CHANNELS }).notNull(),
    /** The address it arrived from or went to. Null where there was none to read: a withheld number. */
    partyIdentifierId: uuid('party_identifier_id'),
    status: text('status', { enum: TURN_STATUSES }).notNull(),
    /** An email's subject line. */
    subject: text('subject'),
    body: text('body').notNull(),
    /** A call turn's one or two sentence summary of `body`. Cleared with it. */
    callSummary: text('call_summary'),
    recoveryDiagnostic: text('recovery_diagnostic'),
    /**
     * The questions the case router read in an inbound burst, in the customer's words, kept on the
     * turn its `router.decided` names. Its event carries only their count, and a pass that reads the
     * burst later (one postponed behind another, or one held until its job was picked) still has to
     * name them. Cleared with the body.
     */
    routerQuestions: jsonb('router_questions').$type<string[]>().notNull().default([]),
    /** Document ids and unopened attachment labels sent with it. */
    media: jsonb('media').notNull().default([]),
    /** The seasonal offer an inbound turn named (a form's field, or an offer button's words), only while it was live. */
    offerKey: text('offer_key'),
    /** The business's fixed lines an outbound turn's words carry, kept by the gate with the send. */
    lines: jsonb('lines').$type<SendLine[]>().notNull().default([]),
    /** Who stood behind an outbound turn. Nothing leaves without one. */
    approver: text('approver'),
    runId: text('run_id'),
    templateId: text('template_id'),
    /** The provider's id for the message: what it arrived as, or what it was sent as. */
    deliveryId: text('delivery_id'),
    /** Start of the current pending attempt, including an SMS replacing an older WhatsApp. */
    sendPendingAt: at('send_pending_at'),
    /** All provider receipts, including the original WhatsApp receipt after SMS fallback. */
    deliveryReceipts: jsonb('delivery_receipts')
      .$type<
        Array<{
          channel: 'whatsapp' | 'sms' | 'email';
          deliveryId: string;
          status: 'accepted' | 'delivered' | 'failed';
          bubble?: number;
        }>
      >()
      .notNull()
      .default([]),
    retentionClass: text('retention_class', { enum: RETENTION_CLASSES }).notNull(),
    /**
     * The job this turn is about. Null until that is known. A handyman's thread is these rows,
     * not whichever job the conversation was last linked to.
     */
    jobId: uuid('job_id'),
    /** Set when the words were removed, under erasure or because their retention period ran out. */
    redactedAt: at('redacted_at'),
    occurredAt: at('occurred_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'turns_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    within('turns_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'turns_party_identifier_fk',
      [t.businessId, t.partyIdentifierId],
      [partyIdentifiers.businessId, partyIdentifiers.id],
    ),
    index('turns_pending_send_idx')
      .on(t.businessId, t.sendPendingAt, t.id)
      .where(sql`${t.status} = 'pending' and ${t.direction} = 'outbound'`),
    index('turns_conversation_idx').on(t.businessId, t.conversationId, t.occurredAt),
    index('turns_job_idx').on(t.businessId, t.jobId),
    index('turns_party_identifier_idx').on(t.businessId, t.partyIdentifierId, t.occurredAt),
    // A provider's message is one turn: the same delivery handed over twice is refused.
    uniqueIndex('turns_delivery_key')
      .on(t.businessId, t.channel, t.deliveryId)
      .where(sql`${t.deliveryId} is not null`),
    oneOf('turns_direction_check', t.direction, TURN_DIRECTIONS),
    oneOf('turns_status_check', t.status, TURN_STATUSES),
    check('turns_status_direction_check', sql`(${t.status} = 'received') = (${t.direction} = 'inbound')`),
    oneOf('turns_channel_check', t.channel, CHANNELS),
    oneOf('turns_retention_class_check', t.retentionClass, RETENTION_CLASSES),
    isActor('turns_approver_check', t.approver),
    check('turns_outbound_approver_check', sql`${t.direction} = 'inbound' or ${t.approver} is not null`),
  ],
);

/**
 * A WhatsApp or SMS message whose intake failed after the provider delivered it, kept so the queue
 * can take it in again (@handy-os/comms, inbound-receipts.ts). Its content is here only while it is
 * not a turn: `pending`, or `failed` and waiting on Ben. Taken in or refused, it is removed.
 */
export const inboundReceipts = pgTable(
  'inbound_receipts',
  {
    id: id(),
    businessId: businessId(),
    channel: text('channel', { enum: INBOUND_RECEIPT_CHANNELS }).notNull(),
    providerMessageId: text('provider_message_id').notNull(),
    /** The sender's number in E.164. Null once the content is removed. */
    sender: text('sender'),
    /** The number it was sent to, as the provider gave it. */
    recipient: text('recipient').notNull(),
    body: text('body').notNull().default(''),
    profileName: text('profile_name'),
    media: jsonb('media').$type<Array<{ contentType: string; ref: string }>>().notNull().default([]),
    status: text('status', { enum: INBOUND_RECEIPT_STATUSES }).notNull().default('pending'),
    /** The name of the error intake last failed with, never its message. */
    failure: text('failure'),
    /** When it arrived: the time its turn is recorded at, however late. */
    receivedAt: at('received_at').notNull(),
    settledAt: at('settled_at'),
    redactedAt: at('redacted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('inbound_receipts_message_key').on(t.businessId, t.channel, t.providerMessageId),
    index('inbound_receipts_held_idx')
      .on(t.businessId, t.receivedAt)
      .where(sql`${t.redactedAt} is null`),
    oneOf('inbound_receipts_channel_check', t.channel, INBOUND_RECEIPT_CHANNELS),
    oneOf('inbound_receipts_status_check', t.status, INBOUND_RECEIPT_STATUSES),
    check('inbound_receipts_content_check', sql`(${t.redactedAt} is null) = (${t.sender} is not null)`),
    check('inbound_receipts_sender_check', isE164(t.sender)),
    check('inbound_receipts_settled_check', sql`(${t.status} = 'pending') = (${t.settledAt} is null)`),
  ],
);

/**
 * One email kept in the desk's email log: mail the provider received for a staff address such as
 * maintenance@. Read only: nothing here is forwarded, answered or turned into a conversation. The
 * addresses, subject and words are personal data and are removed (with `redactedAt` set) under
 * erasure or retention; the row stays so nothing pointing at it breaks.
 */
export const emailLog = pgTable(
  'email_log',
  {
    id: id(),
    businessId: businessId(),
    /** The provider's id for the received email: what makes a second delivery of it a replay. */
    providerEmailId: text('provider_email_id').notNull(),
    fromAddress: text('from_address'),
    fromName: text('from_name'),
    toAddresses: jsonb('to_addresses').$type<string[]>().notNull().default([]),
    ccAddresses: jsonb('cc_addresses').$type<string[]>().notNull().default([]),
    subject: text('subject'),
    bodyText: text('body_text'),
    messageId: text('message_id'),
    receivedAt: at('received_at').notNull(),
    /** The receiving server's result named neither SPF nor DKIM as passing: kept, and marked so a person is wary. */
    unverified: boolean('unverified').notNull().default(false),
    source: text('source', { enum: EMAIL_LOG_SOURCES }).notNull(),
    /** The customer whose address sent it, when one holds that address. */
    partyId: uuid('party_id'),
    /** The files: each a `documents` row of kind `email_attachment`, or with no document when too large to keep. */
    attachments: jsonb('attachments')
      .$type<
        Array<{ documentId: string | null; filename: string | null; contentType: string; size: number }>
      >()
      .notNull()
      .default([]),
    readAt: at('read_at'),
    redactedAt: at('redacted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('email_log_provider_email_key').on(t.businessId, t.providerEmailId),
    within('email_log_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    index('email_log_received_idx').on(t.businessId, t.receivedAt),
    oneOf('email_log_source_check', t.source, EMAIL_LOG_SOURCES),
  ],
);

/**
 * A handyman's answer to one sub-category: his own yes or no to "can I do this work". One row per
 * handyman and sub-category, present once he has answered; no row is unanswered. Ben may turn a yes
 * to no, which `answeredBy` records. Matching offers a job only where every line's sub-categories
 * are yes (`eligibleForJob` in @handy-os/scheduling).
 */
export const handymanAbilities = pgTable(
  'handyman_abilities',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    subcategory: text('subcategory', { enum: JOB_SUBCATEGORIES }).notNull(),
    answer: text('answer', { enum: ['yes', 'no'] }).notNull(),
    answeredBy: text('answered_by', { enum: ['handyman', 'desk'] }).notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('handyman_abilities_key').on(t.businessId, t.partyId, t.subcategory),
    within('handyman_abilities_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    oneOf('handyman_abilities_subcategory_check', t.subcategory, JOB_SUBCATEGORIES),
    oneOf('handyman_abilities_answer_check', t.answer, ['yes', 'no']),
    oneOf('handyman_abilities_by_check', t.answeredBy, ['handyman', 'desk']),
  ],
);

/**
 * A team day's second part (HAO-876, team days): the lines of a job the lead has no yes for, done by a
 * partner on the lead's first day. A job has one booking, the lead's, so this is a row of its own that
 * the resolver counts in the partner's diary while that booking stands (`heldTeamParts` in
 * @handy-os/scheduling); it is never confirmed or released itself. A new booking of the job, team or
 * not, leaves it behind uncounted. At most one per job: holding the job again moves it.
 */
export const jobParts = pgTable(
  'job_parts',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    /** The lead's booking this part was placed with: it stands only while that very booking does. */
    bookingId: uuid('booking_id').notNull(),
    leadPartyId: uuid('lead_party_id').notNull(),
    partnerPartyId: uuid('partner_party_id').notNull(),
    day: date('day').notNull(),
    slot: text('slot', { enum: DIARY_SLOTS }).notNull(),
    /** The partner's minutes on the day, as the diary counts them. */
    minutes: integer('minutes').notNull(),
    /** The quote lines the partner does; a line is never split between the two. */
    lineIds: jsonb('line_ids').$type<string[]>().notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('job_parts_job_key').on(t.businessId, t.jobId),
    within('job_parts_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('job_parts_booking_fk', [t.businessId, t.bookingId], [bookings.businessId, bookings.id]),
    within('job_parts_lead_fk', [t.businessId, t.leadPartyId], [parties.businessId, parties.id]),
    within('job_parts_partner_fk', [t.businessId, t.partnerPartyId], [parties.businessId, parties.id]),
    index('job_parts_partner_idx').on(t.businessId, t.partnerPartyId, t.day),
    oneOf('job_parts_slot_check', t.slot, DIARY_SLOTS),
    check('job_parts_team_check', sql`${t.leadPartyId} <> ${t.partnerPartyId}`),
    check('job_parts_minutes_check', sql`${t.minutes} > 0 and jsonb_array_length(${t.lineIds}) > 0`),
  ],
);

/**
 * The desk's record of one conversation about one job (@handy-os/desk, `CaseFile`): the turns as the
 * desk read them, the facts with their sources, the ask ledger, the held items, every run and every
 * send. One is open per person at a time; a booked or finished job closes it and the person's next
 * message opens another. Written only by the desk's store, whole, under its revision.
 */
export const caseFiles = pgTable(
  'case_files',
  {
    id: id(),
    businessId: businessId(),
    conversationId: uuid('conversation_id').notNull(),
    /** The party it was opened for. */
    partyId: uuid('party_id').notNull(),
    jobId: uuid('job_id'),
    /** The desk's stage, as the record carries it. */
    stage: text('stage').notNull(),
    /** False once the job is booked or done. */
    isOpen: boolean('is_open').notNull().default(true),
    /** The record itself. It holds the customer's words, so it is erased with the conversation. */
    record: jsonb('record').$type<Record<string, unknown>>().notNull(),
    /** One more on every write. A write that read an older one is refused, so two never overwrite each other. */
    revision: integer('revision').notNull().default(1),
    retentionClass: text('retention_class', { enum: RETENTION_CLASSES }).notNull().default('conversation'),
    /** Set when the record's words were removed, under erasure or retention. The file is closed then. */
    redactedAt: at('redacted_at'),
    openedAt: at('opened_at').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'case_files_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    within('case_files_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('case_files_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    uniqueIndex('case_files_open_job_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.isOpen}`),
    index('case_files_conversation_idx').on(t.businessId, t.conversationId),
    oneOf('case_files_retention_class_check', t.retentionClass, RETENTION_CLASSES),
    check('case_files_revision_check', sql`${t.revision} >= 1`),
  ],
);

export const documents = pgTable(
  'documents',
  {
    id: id(),
    businessId: businessId(),
    kind: text('kind', { enum: DOCUMENT_KINDS }).notNull(),
    /** Where the file is in the durable store. The store is the truth; this row points at it. */
    storageKey: text('storage_key').notNull(),
    durability: text('durability', { enum: DOCUMENT_DURABILITIES }).notNull(),
    contentHash: text('content_hash'),
    describedByRunId: text('described_by_run_id'),
    retentionClass: text('retention_class', { enum: RETENTION_CLASSES }).notNull(),
    jobId: uuid('job_id'),
    /** The task a before or after photo belongs to. Null for a photo of the job as a whole. */
    taskId: uuid('task_id'),
    /** Who it came from. */
    partyId: uuid('party_id'),
    /**
     * The web-sized copies of a photo made when it was confirmed (`ImageVariants` in
     * @handy-os/contracts), each stored beside the original. Null while none were made: a page then
     * shows the original.
     */
    imageVariants: jsonb('image_variants').$type<ImageVariants>(),
    /** Set when the stored file was deleted, under erasure or retention. The row stays as the record. */
    erasedAt: at('erased_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('documents_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('documents_task_fk', [t.businessId, t.taskId], [tasks.businessId, tasks.id]),
    within('documents_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('documents_storage_key').on(t.businessId, t.storageKey),
    oneOf('documents_kind_check', t.kind, DOCUMENT_KINDS),
    oneOf('documents_durability_check', t.durability, DOCUMENT_DURABILITIES),
    oneOf('documents_retention_class_check', t.retentionClass, RETENTION_CLASSES),
  ],
);

/**
 * A handyman's Gas Safe card as he sent it, and what Ben read off the register for it. The latest
 * checked one is the only source of his gas_safe accreditation (@handy-os/scheduling `gas-card.ts`).
 */
export const gasCards = pgTable(
  'gas_cards',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    /** Null only once erased. */
    licenceNumber: text('licence_number'),
    frontDocumentId: uuid('front_document_id').notNull(),
    backDocumentId: uuid('back_document_id').notNull(),
    status: text('status', { enum: GAS_CARD_STATUSES }).notNull(),
    sentAt: at('sent_at').notNull(),
    /** The last day of the registration, as the register shows it. Null until checked. */
    registrationEndsOn: date('registration_ends_on'),
    /** Each kind of gas work on the card (`GAS_WORK_KINDS`), to the last day it covers. */
    kindEnds: jsonb('kind_ends').$type<Partial<Record<GasWorkKind, string>>>().notNull().default({}),
    insuranceCoversGas: boolean('insurance_covers_gas').notNull().default(false),
    listedUnderHandy: boolean('listed_under_handy').notNull().default(false),
    /** Kept when the card later lapses: the latest by this is his current card. */
    checkedAt: at('checked_at'),
    decidedBy: text('decided_by'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('gas_cards_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('gas_cards_front_fk', [t.businessId, t.frontDocumentId], [documents.businessId, documents.id]),
    within('gas_cards_back_fk', [t.businessId, t.backDocumentId], [documents.businessId, documents.id]),
    index('gas_cards_party_idx').on(t.businessId, t.partyId),
    oneOf('gas_cards_status_check', t.status, GAS_CARD_STATUSES),
    check('gas_cards_licence_check', sql`${t.licenceNumber} is null or ${t.licenceNumber} ~ '^[0-9]{7}$'`),
    check('gas_cards_kinds_check', sql`jsonb_typeof(${t.kindEnds}) = 'object'`),
    check(
      'gas_cards_checked_check',
      sql`${t.status} not in ('checked', 'lapsed') or (${t.checkedAt} is not null and ${t.registrationEndsOn} is not null and ${t.insuranceCoversGas} and ${t.listedUnderHandy})`,
    ),
    isActor('gas_cards_decided_by_check', t.decidedBy),
  ],
);

// ---------------------------------------------------------------- channels

/**
 * An address the business sends from and is reached at: its number, its mailbox. A customer only
 * ever sees one of these; a handyman's own number is never shown. One live address per channel.
 */
export const senderIdentities = pgTable(
  'sender_identities',
  {
    id: id(),
    businessId: businessId(),
    channel: text('channel', { enum: SENDER_CHANNELS }).notNull(),
    /** Canonical: E.164 for a number, lower case for a mailbox. */
    address: text('address').notNull(),
    label: text('label').notNull(),
    retiredAt: at('retired_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    uniqueIndex('sender_identities_live_key')
      .on(t.businessId, t.channel)
      .where(sql`${t.retiredAt} is null`),
    oneOf('sender_identities_channel_check', t.channel, SENDER_CHANNELS),
    check(
      'sender_identities_address_check',
      sql`case when ${t.channel} = 'email' then ${isEmail(t.address)} else ${isE164(t.address)} end`,
    ),
  ],
);

/** One phone call, as the provider reported it. Its turn puts it on the conversation. */
export const calls = pgTable(
  'calls',
  {
    id: id(),
    businessId: businessId(),
    /** The provider's id for the call. */
    providerCallId: text('provider_call_id').notNull(),
    direction: text('direction', { enum: CALL_DIRECTIONS }).notNull(),
    status: text('status', { enum: CALL_STATUSES }).notNull(),
    /** Who was on the other end. Null when the number was withheld or could not be read. */
    partyId: uuid('party_id'),
    conversationId: uuid('conversation_id'),
    turnId: uuid('turn_id'),
    durationSeconds: integer('duration_seconds'),
    recordingDocumentId: uuid('recording_document_id'),
    occurredAt: at('occurred_at').notNull().defaultNow(),
    endedAt: at('ended_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('calls_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within(
      'calls_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    within('calls_turn_fk', [t.businessId, t.turnId], [turns.businessId, turns.id]),
    within(
      'calls_recording_document_fk',
      [t.businessId, t.recordingDocumentId],
      [documents.businessId, documents.id],
    ),
    unique('calls_provider_call_key').on(t.businessId, t.providerCallId),
    oneOf('calls_direction_check', t.direction, CALL_DIRECTIONS),
    oneOf('calls_status_check', t.status, CALL_STATUSES),
    check('calls_duration_check', sql`${t.durationSeconds} is null or ${t.durationSeconds} >= 0`),
  ],
);

/**
 * One bridged call: the customer and the assigned handyman, both legs from the business number.
 *
 * The provider's own call rows stay in `calls` (one sid each). This row is the bridge: who was
 * rung, where it got to, and which turn holds the transcript. A handyman has one open bridge at a
 * time. Phone numbers are not stored here; they are read from the parties when a leg is dialled.
 */
export const bridgeCalls = pgTable(
  'bridge_calls',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id'),
    conversationId: uuid('conversation_id'),
    customerPartyId: uuid('customer_party_id'),
    /** The assigned handyman this bridge rings. Null when an inbound call has nobody assigned. */
    contractorPartyId: uuid('contractor_party_id'),
    direction: text('direction', { enum: CALL_DIRECTIONS }).notNull(),
    status: text('status', { enum: BRIDGE_STATUSES }).notNull(),
    /** The provider's id for the leg it is driving: the call we placed, or the inbound call. */
    parentCallSid: text('parent_call_sid'),
    /** The provider's id for the customer's leg, once that leg exists. */
    customerCallSid: text('customer_call_sid'),
    /** What the assignee hears before the customer is connected. No phone number. */
    whisper: text('whisper').notNull(),
    recording: text('recording', { enum: BRIDGE_RECORDINGS }),
    recordingDocumentId: uuid('recording_document_id'),
    transcriptDocumentId: uuid('transcript_document_id'),
    /** The `calls` row for the leg the provider is driving, once its id is known. */
    callId: uuid('call_id'),
    /** The conversation turn the transcript landed on. */
    turnId: uuid('turn_id'),
    /** The turn of the one missed-call text, when one was sent. */
    missedTextTurnId: uuid('missed_text_turn_id'),
    /** The inbound ladder: the assignee's leg has been tried. */
    assigneeTried: boolean('assignee_tried').notNull().default(false),
    /** The inbound ladder: the business handset has been tried. */
    businessTried: boolean('business_tried').notNull().default(false),
    durationSeconds: integer('duration_seconds'),
    runId: text('run_id'),
    /** Why it did not connect. A code, never a phone number or words a person said. */
    error: text('error'),
    /** Set when the whisper was removed under erasure. */
    redactedAt: at('redacted_at'),
    occurredAt: at('occurred_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    endedAt: at('ended_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('bridge_calls_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'bridge_calls_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    within(
      'bridge_calls_customer_party_fk',
      [t.businessId, t.customerPartyId],
      [parties.businessId, parties.id],
    ),
    within(
      'bridge_calls_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    within(
      'bridge_calls_recording_document_fk',
      [t.businessId, t.recordingDocumentId],
      [documents.businessId, documents.id],
    ),
    within(
      'bridge_calls_transcript_document_fk',
      [t.businessId, t.transcriptDocumentId],
      [documents.businessId, documents.id],
    ),
    within('bridge_calls_call_fk', [t.businessId, t.callId], [calls.businessId, calls.id]),
    within('bridge_calls_turn_fk', [t.businessId, t.turnId], [turns.businessId, turns.id]),
    within(
      'bridge_calls_missed_text_turn_fk',
      [t.businessId, t.missedTextTurnId],
      [turns.businessId, turns.id],
    ),
    uniqueIndex('bridge_calls_parent_sid_key')
      .on(t.businessId, t.parentCallSid)
      .where(sql`${t.parentCallSid} is not null`),
    uniqueIndex('bridge_calls_run_key')
      .on(t.businessId, t.runId)
      .where(sql`${t.runId} is not null`),
    // One open bridge per handyman. A lost callback is closed before the next claim, so it cannot
    // hold this forever.
    uniqueIndex('bridge_calls_open_contractor_key')
      .on(t.businessId, t.contractorPartyId)
      .where(sql`${t.status} in ('ringing_assignee', 'ringing_business', 'connecting', 'connected')`),
    index('bridge_calls_customer_idx').on(t.businessId, t.customerPartyId),
    oneOf('bridge_calls_direction_check', t.direction, CALL_DIRECTIONS),
    oneOf('bridge_calls_status_check', t.status, BRIDGE_STATUSES),
    oneOf('bridge_calls_recording_check', t.recording, BRIDGE_RECORDINGS),
    check('bridge_calls_duration_check', sql`${t.durationSeconds} is null or ${t.durationSeconds} >= 0`),
  ],
);

/**
 * A masked session (TECHNICAL-DECISIONS 10, PRD requirement 18): one of the business's pool numbers
 * tied to one job's customer and its handyman, so each reaches the other through it and never sees
 * the other's own number. While open, a pool number belongs to a participant once: a text or a call
 * from him to it names exactly one session. `expires_at` is null while the job is live and set when
 * it ends; past it, the session no longer relays and is closed before its number is given again.
 */
export const maskedSessions = pgTable(
  'masked_sessions',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    /** The handyman's masked number, a pool number, E.164: the business's own, never a person's. */
    poolNumber: text('pool_number').notNull(),
    customerPartyId: uuid('customer_party_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    state: text('state', { enum: MASKED_SESSION_STATES }).notNull(),
    openedAt: at('opened_at').notNull().defaultNow(),
    /** When it stops relaying: null while the job is live, the end of its grace once the job is over. */
    expiresAt: at('expires_at'),
    closedAt: at('closed_at'),
    closedReason: text('closed_reason', { enum: MASKED_SESSION_CLOSE_REASONS }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('masked_sessions_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'masked_sessions_customer_party_fk',
      [t.businessId, t.customerPartyId],
      [parties.businessId, parties.id],
    ),
    within(
      'masked_sessions_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    // A handyman's number carries every live job of his: who wrote to it is found by the sender.
    index('masked_sessions_open_number_idx')
      .on(t.businessId, t.poolNumber, t.customerPartyId)
      .where(sql`${t.state} = 'open'`),
    // A job has one open session at a time.
    uniqueIndex('masked_sessions_open_job_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.state} = 'open'`),
    oneOf('masked_sessions_state_check', t.state, MASKED_SESSION_STATES),
    oneOf('masked_sessions_closed_reason_check', t.closedReason, MASKED_SESSION_CLOSE_REASONS),
    check('masked_sessions_pool_number_check', isE164(t.poolNumber)),
    check(
      'masked_sessions_closed_check',
      sql`(${t.state} = 'closed') = (${t.closedAt} is not null) and (${t.closedAt} is null) = (${t.closedReason} is null)`,
    ),
    check('masked_sessions_parties_check', sql`${t.customerPartyId} <> ${t.contractorPartyId}`),
  ],
);

// ---------------------------------------------------------------- the price list and quotes

/** One tier of a tiered service SKU. */
export interface SkuTier {
  label: string;
  pricePence: number;
  scheduleMinutes: number;
}

/**
 * THE ONE SKU TABLE: everything the business has a list price or a list cost for.
 *
 * A `service` is a piece of work the engine prices straight from this row (one price, a price per
 * unit, or a price per tier) and books for the row's minutes. A `material` is an item on the price
 * list at its trade cost; the engine adds the margin. A price-list material on a quote is a row of
 * this table, so nobody types that cost. A receipt material is not a row of this table.
 */
export const skus = pgTable(
  'skus',
  {
    id: id(),
    businessId: businessId(),
    /** The business's own code for it, e.g. TAP-MIXER-01. */
    code: text('code').notNull(),
    kind: text('kind', { enum: SKU_KINDS }).notNull(),
    name: text('name').notNull(),
    category: text('category', { enum: JOB_CATEGORIES }).notNull(),
    /** What the customer reads under the name. */
    customerDescription: text('customer_description'),
    /** What one unit is: a door, a shelf, a tube. */
    unitLabel: text('unit_label'),

    // A service: how it is priced. Null on a material.
    shape: text('shape', { enum: SKU_SHAPES }),
    /** `fixed`: the price and the minutes on site. */
    pricePence: integer('price_pence'),
    scheduleMinutes: integer('schedule_minutes'),
    /** `per_unit`: the price and minutes of one unit, the fewest units charged, and one setup. */
    pricePerUnitPence: integer('price_per_unit_pence'),
    minimumUnits: integer('minimum_units'),
    minutesPerUnit: integer('minutes_per_unit'),
    setupMinutes: integer('setup_minutes'),
    /** `tiered`: the tiers to choose between. */
    tiers: jsonb('tiers').$type<SkuTier[]>(),
    /** Added once to the price of a Saturday booking. */
    offPeakWeekendPremiumPence: integer('off_peak_weekend_premium_pence').notNull().default(0),

    // A material: what one unit costs the business, before VAT and before margin. Null on a service.
    unitCostPence: integer('unit_cost_pence'),
    supplier: text('supplier'),
    supplierItemNumber: text('supplier_item_number'),
    /**
     * An imported material's provenance: which route's group it is in, the supplier's own name for
     * its shelf, its brand, its page and picture, its counter price with VAT, and when the supplier
     * last stood behind `unit_cost_pence`. Null on an item a person entered: such an item never goes
     * stale.
     */
    materialGroup: text('material_group', { enum: MATERIAL_GROUPS }),
    supplierCategory: text('supplier_category'),
    brand: text('brand'),
    supplierUrl: text('supplier_url'),
    imageUrl: text('image_url'),
    priceIncVatPence: integer('price_inc_vat_pence'),
    priceCapturedAt: at('price_captured_at'),

    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('skus_code_key').on(t.businessId, t.code),
    // An import finds a supplier's item again by its number. NULLs are distinct: a hand-entered item
    // with no number never collides.
    unique('skus_supplier_item_key').on(t.businessId, t.supplier, t.supplierItemNumber),
    oneOf('skus_material_group_check', t.materialGroup, MATERIAL_GROUPS),
    check(
      'skus_import_check',
      sql`${t.priceCapturedAt} is null or (${t.kind} = 'material' and ${t.supplier} is not null and ${t.supplierItemNumber} is not null and ${t.materialGroup} is not null)`,
    ),
    check('skus_inc_vat_check', sql`${t.priceIncVatPence} is null or ${t.priceIncVatPence} >= 0`),
    index('skus_kind_idx').on(t.businessId, t.kind, t.category),
    oneOf('skus_kind_check', t.kind, SKU_KINDS),
    oneOf('skus_category_check', t.category, JOB_CATEGORIES),
    oneOf('skus_shape_check', t.shape, SKU_SHAPES),
    check(
      'skus_material_check',
      sql`${t.kind} <> 'material' or (${t.shape} is null and ${t.unitCostPence} is not null and ${t.unitCostPence} >= 0)`,
    ),
    check(
      'skus_service_check',
      sql`${t.kind} <> 'service' or (${t.unitCostPence} is null and case ${t.shape}
        when 'fixed' then ${t.pricePence} is not null and ${t.pricePence} >= 0 and ${t.scheduleMinutes} is not null and ${t.scheduleMinutes} >= 0
        when 'per_unit' then ${t.pricePerUnitPence} is not null and ${t.pricePerUnitPence} >= 0 and ${t.minutesPerUnit} is not null and ${t.minutesPerUnit} >= 0
        when 'tiered' then ${t.tiers} is not null and jsonb_typeof(${t.tiers}) = 'array' and jsonb_array_length(${t.tiers}) > 0
        else false end)`,
    ),
    check('skus_premium_check', sql`${t.offPeakWeekendPremiumPence} >= 0`),
  ],
);

/**
 * One run of the materials import: a supplier's items brought onto the price list, from Apify's
 * Screwfix crawl or a merchant's trade price list. Counts only; each item's own change is its
 * `sku.added` or `sku.priced` event; `sku.priced` names this run.
 *
 * A crawl is `running` while its steps (an actor run per allowlisted category or top-up keyword)
 * are read in, a page at a time: `step` and `items_read` say how far, so an interrupted crawl
 * carries on from there. It has no `finished_at` until it ends.
 */
export const materialImports = pgTable(
  'material_imports',
  {
    id: id(),
    businessId: businessId(),
    supplier: text('supplier', { enum: MATERIAL_SUPPLIERS }).notNull(),
    source: text('source', { enum: MATERIAL_IMPORT_SOURCES }).notNull(),
    outcome: text('outcome', { enum: MATERIAL_IMPORT_OUTCOMES }).notNull(),
    /** Items added to the price list, items whose price was confirmed or changed, rows left out. */
    added: integer('added').notNull().default(0),
    priced: integer('priced').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    /**
     * Why rows were left out, counted by reason; why a failed run failed; a crawl's plan and spend.
     * No item is named.
     */
    detail: jsonb('detail').notNull().default({}),
    /** A scheduled run's own name, `screwfix:<run day>`: the one run of that day. Null on a price list. */
    runKey: text('run_key'),
    /** The crawl step being read, and the actor's run and dataset for it at Apify once started. */
    step: integer('step').notNull().default(0),
    sourceRunId: text('source_run_id'),
    sourceDatasetId: text('source_dataset_id'),
    /** How many of that dataset's items have been read in. */
    itemsRead: integer('items_read').notNull().default(0),
    startedAt: at('started_at').notNull(),
    finishedAt: at('finished_at'),
    startedBy: text('started_by').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    index('material_imports_supplier_idx').on(t.businessId, t.supplier, t.finishedAt),
    unique('material_imports_run_key').on(t.businessId, t.runKey),
    oneOf('material_imports_supplier_check', t.supplier, MATERIAL_SUPPLIERS),
    oneOf('material_imports_source_check', t.source, MATERIAL_IMPORT_SOURCES),
    oneOf('material_imports_outcome_check', t.outcome, MATERIAL_IMPORT_OUTCOMES),
    isActor('material_imports_started_by_check', t.startedBy),
    check(
      'material_imports_counts_check',
      sql`${t.added} >= 0 and ${t.priced} >= 0 and ${t.skipped} >= 0 and ${t.step} >= 0 and ${t.itemsRead} >= 0 and ${t.finishedAt} >= ${t.startedAt}`,
    ),
    check('material_imports_running_check', sql`(${t.outcome} = 'running') = (${t.finishedAt} is null)`),
  ],
);

/**
 * A branch of a merchant where a handyman can collect a job's parts, kept by Ben on the desk. The
 * point is what the nearest-branch choice reads; `opens_at` is the hour its counter opens on a
 * working day, as the handyman's own start is read against.
 */
export const merchantBranches = pgTable(
  'merchant_branches',
  {
    id: id(),
    businessId: businessId(),
    merchant: text('merchant', { enum: MATERIAL_SUPPLIERS }).notNull(),
    name: text('name').notNull(),
    postcode: text('postcode').notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    opensAt: text('opens_at').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('merchant_branches_name_key').on(t.businessId, t.merchant, t.name),
    oneOf('merchant_branches_merchant_check', t.merchant, MATERIAL_SUPPLIERS),
    isTimeOfDay('merchant_branches_opens_check', t.opensAt),
    check(
      'merchant_branches_point_check',
      sql`${t.latitude} between -90 and 90 and ${t.longitude} between -180 and 180`,
    ),
  ],
);

/**
 * A job's parts for one merchant, listed by code for the day and lead that hold the job. Nothing is
 * issued, bought or posted from it: it is what the handyman is shown he collects, and what Ben
 * compares with the quote's allowance. A job has one prepared order for each merchant at a time; a
 * new list replaces the old, which stays here withdrawn.
 */
export const supplierOrders = pgTable(
  'supplier_orders',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    /** The lead assignment the list was made for. */
    assignmentId: uuid('assignment_id').notNull(),
    /** The agreed quote version the list was read from, or the latest of those it was read from. */
    quoteVersionId: uuid('quote_version_id').notNull(),
    merchant: text('merchant', { enum: MATERIAL_SUPPLIERS }).notNull(),
    /** Null when no branch of the merchant is open by his start. */
    branchId: uuid('branch_id'),
    /** The working day he collects them. */
    day: date('day').notNull(),
    state: text('state', { enum: SUPPLIER_ORDER_STATES }).notNull().default('prepared'),
    withdrawnReason: text('withdrawn_reason', { enum: SUPPLIER_ORDER_WITHDRAWALS }),
    withdrawnAt: at('withdrawn_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('supplier_orders_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'supplier_orders_assignment_fk',
      [t.businessId, t.assignmentId],
      [assignments.businessId, assignments.id],
    ),
    within(
      'supplier_orders_quote_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    within(
      'supplier_orders_branch_fk',
      [t.businessId, t.branchId],
      [merchantBranches.businessId, merchantBranches.id],
    ),
    uniqueIndex('supplier_orders_live_key')
      .on(t.businessId, t.jobId, t.merchant)
      .where(sql`${t.state} = 'prepared'`),
    index('supplier_orders_job_idx').on(t.businessId, t.jobId),
    oneOf('supplier_orders_merchant_check', t.merchant, MATERIAL_SUPPLIERS),
    oneOf('supplier_orders_state_check', t.state, SUPPLIER_ORDER_STATES),
    oneOf('supplier_orders_withdrawn_reason_check', t.withdrawnReason, SUPPLIER_ORDER_WITHDRAWALS),
    check(
      'supplier_orders_withdrawn_check',
      sql`(${t.state} = 'withdrawn') = (${t.withdrawnAt} is not null) and (${t.state} = 'withdrawn') = (${t.withdrawnReason} is not null)`,
    ),
  ],
);

/**
 * One price-list material on a supplier order: the SKU, how many, its supplier's item number, and
 * its cost before VAT when the list was made, beside what the quote allowed for the same parts.
 * Never edited: a new list is a new order.
 */
export const supplierOrderLines = pgTable(
  'supplier_order_lines',
  {
    id: id(),
    businessId: businessId(),
    orderId: uuid('order_id').notNull(),
    skuId: uuid('sku_id').notNull(),
    /** The SKU's name and the supplier's number for it, as they stood when the list was made. */
    name: text('name').notNull(),
    supplierItemNumber: text('supplier_item_number').notNull(),
    quantity: integer('quantity').notNull(),
    unitCostPence: integer('unit_cost_pence').notNull(),
    /** What the quote's materials for this SKU cost the business at its own prices, `lineMaterialsCost`. */
    allowancePence: integer('allowance_pence').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'supplier_order_lines_order_fk',
      [t.businessId, t.orderId],
      [supplierOrders.businessId, supplierOrders.id],
    ),
    within('supplier_order_lines_sku_fk', [t.businessId, t.skuId], [skus.businessId, skus.id]),
    unique('supplier_order_lines_sku_key').on(t.businessId, t.orderId, t.skuId),
    check('supplier_order_lines_quantity_check', sql`${t.quantity} >= 1`),
    check('supplier_order_lines_pence_check', sql`${t.unitCostPence} >= 0 and ${t.allowancePence} >= 0`),
  ],
);

/** A job's quote. Its content is its versions; this row is what they hang from. */
export const quotes = pgTable(
  'quotes',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    /**
     * Customer picks: the quote agent's verdict on whether the scope is confident enough to sell
     * Handy's price at once as the first available handyman, its reason, and the agent's words for
     * Ben (never shown to the customer). It holds for the scope version it judged and no other.
     */
    instantJudged: boolean('instant_judged'),
    instantReason: text('instant_reason', { enum: INSTANT_JUDGED_REASONS }),
    instantNote: text('instant_note'),
    instantScopeVersion: integer('instant_scope_version'),
    /** Ben's override for this job, on the scope version he made it on: true sells at once, false never. */
    instantOverride: boolean('instant_override'),
    instantOverrideBy: text('instant_override_by'),
    instantOverrideAt: at('instant_override_at'),
    instantOverrideScopeVersion: integer('instant_override_scope_version'),
    /**
     * Fast-track (22 Nov 2026): the premium, in basis points of Handy's price, the job is sold at,
     * fixed when its price was first sold at once with fast-track on. Null: not sold fast-track. Set
     * once and never changed, so the price does not move between visits or with a later setting.
     */
    fastTrackPremiumBps: integer('fast_track_premium_bps'),
    /**
     * The retired fixed-price guarantee (22 Nov 2026, dropped Dec 2026): kept for history only. Nothing
     * reads or writes it now, so a job it was set on is priced without it.
     */
    fixedPriceCoverPence: integer('fixed_price_cover_pence'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('quotes_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    unique('quotes_job_key').on(t.businessId, t.jobId),
    oneOf('quotes_instant_reason_check', t.instantReason, INSTANT_JUDGED_REASONS),
    check(
      'quotes_instant_judged_check',
      sql`(${t.instantJudged} is null) = (${t.instantReason} is null) and (${t.instantJudged} is null) = (${t.instantScopeVersion} is null)`,
    ),
    check(
      'quotes_instant_override_check',
      sql`(${t.instantOverride} is null) = (${t.instantOverrideBy} is null) and (${t.instantOverride} is null) = (${t.instantOverrideAt} is null) and (${t.instantOverride} is null) = (${t.instantOverrideScopeVersion} is null)`,
    ),
    isActor('quotes_instant_override_by_check', t.instantOverrideBy),
    check(
      'quotes_fast_track_check',
      sql`${t.fastTrackPremiumBps} is null or ${t.fastTrackPremiumBps} between 0 and 5000`,
    ),
    check(
      'quotes_fixed_price_cover_check',
      sql`${t.fixedPriceCoverPence} is null or ${t.fixedPriceCoverPence} >= 0`,
    ),
  ],
);

/**
 * One priced state of a quote. A version's prices are never edited: a change of time, materials or
 * lines is a new version the engine prices, which supersedes this one.
 *
 * Written only by the one price writer (packages/quoting/src/price-writer.ts).
 */
export const quoteVersions = pgTable(
  'quote_versions',
  {
    id: id(),
    businessId: businessId(),
    quoteId: uuid('quote_id').notNull(),
    /** From 1, in the order the versions were written. */
    versionNo: integer('version_no').notNull(),
    status: text('status', { enum: QUOTE_VERSION_STATUSES }).notNull(),
    /** The version this one was made from by an edit. Null on the engine's own draft. */
    supersedesVersionId: uuid('supersedes_version_id'),
    /** The job's scope version this was priced from. */
    scopeVersion: integer('scope_version').notNull(),
    /** Who caused this version: the engine's draft names the agent, an edit names the person. */
    createdBy: text('created_by').notNull(),
    /** The handyman, operator, or the narrowly authorized SKU auto-send actor. */
    approvedBy: text('approved_by'),
    approvedAt: at('approved_at'),
    declinedBy: text('declined_by'),
    declinedAt: at('declined_at'),
    /** Null on the engine's own draft; otherwise where the edit sat. */
    envelopeCheck: text('envelope_check', { enum: ENVELOPE_CHECKS }),
    /** What was outside, line by line (packages/domain `EnvelopeBreach`). Empty when inside. */
    envelopeBreaches: jsonb('envelope_breaches').notNull().default([]),
    /** The total of the engine's own draft: what the job envelope is measured from. */
    engineTotalPence: integer('engine_total_pence').notNull(),
    /** Labour before the batch discount. */
    labourPence: integer('labour_pence').notNull(),
    batchDiscountPercent: doublePrecision('batch_discount_percent').notNull().default(0),
    discountPence: integer('discount_pence').notNull().default(0),
    /** Materials at margin: what the customer pays for them. */
    materialsPence: integer('materials_pence').notNull().default(0),
    /** The structural cost buckets added to the total, before the cap and the rounding; 0 when decomposed pricing is off. */
    structuralPence: integer('structural_pence').notNull().default(0),
    totalPence: integer('total_pence').notNull(),
    depositPence: integer('deposit_pence').notNull(),
    /** What the total would be at the low and the high end of the estimated time. */
    bandLowPence: integer('band_low_pence'),
    bandHighPence: integer('band_high_pence'),
    /** What the engine was asked and what it did: signals, visit and travel, allowances, adjustments. */
    pricing: jsonb('pricing').notNull().default({}),
    /** The words the engine wrote for the customer alongside the price. Nothing here is sent by being stored. */
    messaging: jsonb('messaging'),
    /**
     * Set on a version that reissues one whose price lock lapsed: what the reissue did to the price.
     * Null on every version the engine priced from its inputs.
     */
    reissueKind: text('reissue_kind', { enum: QUOTE_REISSUE_KINDS }),
    /**
     * The quote agent's draft (WP5): what it could not settle, each with its impact on the price, and
     * the plain-English explanation the quote page leads with (PRD requirements 13 and 20). Words for
     * a person to read, kept on the row because the event record cannot be erased.
     */
    openQuestions: jsonb('open_questions').notNull().default([]),
    explanation: text('explanation'),
    /** The handyman whose rate card priced this version. Null on the engine's own pricing. */
    pricedFor: text('priced_for'),
    /**
     * The date tiers on offer (Pick a Day, Flex, Relax): each tier's discount and total as the price
     * writer computed them from config, and the days `suggest_slots` gave with their route reason.
     * Null where the version offers no tiers.
     */
    flexOptions: jsonb('flex_options'),
    /**
     * What the handyman said when he sent the draft back for a redraft: the answer to its open
     * questions, in his words (WP5, PRD requirement 14). The redraft reads it as the prior attempt.
     */
    clarification: text('clarification'),
    clarifiedBy: text('clarified_by'),
    /** What changed against the version this one supersedes, line by line (packages/domain `QuoteDiff`). Null on a first version. */
    diff: jsonb('diff'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('quote_versions_quote_fk', [t.businessId, t.quoteId], [quotes.businessId, quotes.id]),
    within('quote_versions_supersedes_fk', [t.businessId, t.supersedesVersionId], [t.businessId, t.id]),
    unique('quote_versions_number_key').on(t.businessId, t.quoteId, t.versionNo),
    // A quote has one current version (the draft, or the approved one), and at most one waiting for the operator.
    uniqueIndex('quote_versions_current_key')
      .on(t.businessId, t.quoteId)
      .where(sql`${t.status} in ('draft', 'approved')`),
    uniqueIndex('quote_versions_held_key')
      .on(t.businessId, t.quoteId)
      .where(sql`${t.status} = 'held'`),
    // A handyman has one own price standing on a quote at a time (customer picks).
    uniqueIndex('quote_versions_proposed_key')
      .on(t.businessId, t.quoteId, t.pricedFor)
      .where(sql`${t.status} = 'proposed'`),
    check(
      'quote_versions_proposed_check',
      sql`${t.status} <> 'proposed' or (${t.pricedFor} is not null and ${t.approvedBy} is not null and ${t.pricing} ? 'ownPrice')`,
    ),
    // One extra-work offer at a time. It is not the version that stands.
    uniqueIndex('quote_versions_offered_key')
      .on(t.businessId, t.quoteId)
      .where(sql`${t.status} = 'offered'`),
    // One revision waiting for the handyman at a time; the approved version stands beside it.
    uniqueIndex('quote_versions_revision_key')
      .on(t.businessId, t.quoteId)
      .where(sql`${t.status} = 'revision'`),
    oneOf('quote_versions_status_check', t.status, QUOTE_VERSION_STATUSES),
    oneOf('quote_versions_envelope_check', t.envelopeCheck, ENVELOPE_CHECKS),
    oneOf('quote_versions_reissue_kind_check', t.reissueKind, QUOTE_REISSUE_KINDS),
    check(
      'quote_versions_reissue_check',
      sql`${t.reissueKind} is null or ${t.supersedesVersionId} is not null`,
    ),
    isActor('quote_versions_created_by_check', t.createdBy),
    isActor('quote_versions_approved_by_check', t.approvedBy),
    isActor('quote_versions_declined_by_check', t.declinedBy),
    check('quote_versions_clarified_check', sql`(${t.clarification} is null) = (${t.clarifiedBy} is null)`),
    isActor('quote_versions_clarified_by_check', t.clarifiedBy),
    check('quote_versions_priced_for_check', sql`${t.pricedFor} is null or ${t.pricedFor} like 'party:%'`),
    check('quote_versions_number_check', sql`${t.versionNo} >= 1`),
    check('quote_versions_approved_check', sql`(${t.approvedAt} is null) = (${t.approvedBy} is null)`),
    check('quote_versions_declined_check', sql`(${t.declinedAt} is null) = (${t.declinedBy} is null)`),
    // Only the SKU auto-send actor, customer picks' system approval and the system's approval of extra
    // work may bypass a person, each with its recorded authorization.
    check(
      'quote_versions_approver_check',
      sql`${t.approvedBy} is null or ${t.approvedBy} like 'party:%' or (${t.approvedBy} = 'agent:sku-auto-send' and coalesce(${t.pricing}->>'autoSend', 'false') = 'true') or (${t.approvedBy} = 'agent:picks' and coalesce(${t.pricing}->>'picksSend', 'false') = 'true') or (${t.approvedBy} = 'agent:extra-work' and coalesce(${t.pricing}->>'extraWork', 'false') = 'true')`,
    ),
    check(
      'quote_versions_status_approver_check',
      sql`(${t.status} <> 'approved' or ${t.approvedBy} is not null) and (${t.status} <> 'declined' or ${t.declinedBy} is not null) and (${t.status} not in ('draft', 'held', 'revision') or ${t.approvedBy} is null)`,
    ),
    // A held quote records a time-envelope breach or a failed final contribution check, or is Handy's
    // price for extra work a handyman described, which waits for his send or the operator.
    check(
      'quote_versions_held_check',
      sql`${t.status} <> 'held' or (${t.envelopeCheck} = 'outside' and jsonb_array_length(${t.envelopeBreaches}) > 0) or coalesce((${t.pricing}->'economics' is not null and ${t.pricing}->'marginCheckPassed' = 'false'::jsonb), false) or coalesce(${t.pricing}->>'foundWork' = 'true', false)`,
    ),
    // An offer has somebody behind it: the handyman inside his time steps, or the operator outside them.
    check('quote_versions_offered_check', sql`${t.status} <> 'offered' or ${t.approvedBy} is not null`),
    check(
      'quote_versions_money_check',
      sql`${t.labourPence} >= 0 and ${t.discountPence} >= 0 and ${t.materialsPence} >= 0 and ${t.structuralPence} >= 0 and ${t.totalPence} >= 0 and ${t.depositPence} >= 0 and ${t.depositPence} <= ${t.totalPence} and ${t.engineTotalPence} >= 0`,
    ),
  ],
);

/**
 * One line of a quote version, with the engine's guardrails stored beside its price so the envelope
 * is auditable from the row. There is no column a typed price could go in: `labour_pence` is what
 * the engine made of the line's inputs, and `price_basis` says how.
 */
export const quoteLines = pgTable(
  'quote_lines',
  {
    id: id(),
    businessId: businessId(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    position: integer('position').notNull(),
    /** The line's identity across the versions of one quote. */
    lineKey: text('line_key').notNull(),
    /** The pair of an either-or choice, of which the customer keeps one: both lines carry the first offered line's key. Null for an ordinary line. */
    eitherOr: text('either_or'),
    /** The option of its pair the version does not count: in no total, booking or charge until the customer keeps it. */
    spare: boolean('spare').notNull().default(false),
    /** Where the line stands: proposed, approved with its version, or accepted or declined by the customer. */
    status: text('status', { enum: QUOTE_LINE_STATUSES }).notNull().default('proposed'),
    description: text('description').notNull(),
    category: text('category', { enum: JOB_CATEGORIES }).notNull(),
    /**
     * The skills inside the category the work needs, from the closed list in contracts. Empty means
     * the whole category. A moved-over line may carry several. Price never reads it.
     */
    subcategories: text('subcategories')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    priceBasis: text('price_basis', { enum: PRICE_BASES }).notNull(),
    /** The service SKU the line was priced from, with the units or the tier chosen. */
    skuId: uuid('sku_id'),
    unitCount: integer('unit_count'),
    selectedTier: text('selected_tier'),
    /** The tier of a fixed-fee category (a van load), when the line is priced by one. */
    fixedTier: text('fixed_tier'),

    /** Time on site, as it stands on this version. */
    minutes: integer('minutes').notNull(),
    /** The reviewed baseline: AI, catalogue or operator time. The handyman's band is measured from it; timeSource records provenance. Null with no estimate. */
    aiMinutes: integer('ai_minutes'),
    minutesLow: integer('minutes_low'),
    minutesHigh: integer('minutes_high'),
    /** This line's share of the job's one setup and one cleanup allowance. */
    allowanceMinutes: integer('allowance_minutes').notNull().default(0),
    timeSource: text('time_source', { enum: TIME_SOURCES }).notNull(),
    confidence: text('confidence', { enum: ESTIMATE_CONFIDENCES }),
    /** A line someone should look at twice, and why. */
    checkThis: boolean('check_this').notNull().default(false),
    checkReason: text('check_reason'),
    flags: text('flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    assumptions: jsonb('assumptions').notNull().default([]),
    notIncluded: jsonb('not_included').notNull().default([]),
    /** What the work is, in three to five short steps for the customer; empty when none was drafted. */
    scopeSteps: jsonb('scope_steps').notNull().default([]),
    /** What the estimator could not resolve for this line, for a person to source. */
    unresolved: text('unresolved'),
    requiresMaterialCollection: boolean('requires_material_collection').notNull().default(false),

    /** The category's reference price for the line's time. */
    referencePence: integer('reference_pence').notNull(),
    /** What went into the guardrails: the model's suggestion, or the rate applied to the time. */
    suggestedPence: integer('suggested_pence').notNull(),
    /** The engine's labour at the AI's time: the rate an edited time is priced at. Null where time does not move the price. */
    aiLabourPence: integer('ai_labour_pence'),
    /** Labour, after the guardrails. Whole pounds. */
    labourPence: integer('labour_pence').notNull(),
    /** The guardrails this line was held to. Null where the catalogue set the price. */
    floorPence: integer('floor_pence'),
    ceilingPence: integer('ceiling_pence'),
    /** Materials at cost, and at margin (what the customer pays). */
    materialsCostPence: integer('materials_cost_pence').notNull().default(0),
    materialsPence: integer('materials_pence').notNull().default(0),
    /**
     * What the line displays beyond its labour and materials: its share of the structural costs,
     * less its share of the batch discount, the returning-customer cap and the rounding. The lines'
     * labour, materials and adjustment add up to the version's total.
     */
    adjustmentPence: integer('adjustment_pence').notNull().default(0),
    /**
     * The VAT rate the line was priced under, in basis points (2000 is 20%; 0 while the business is
     * not registered). The price is what the customer pays, so the VAT is inside it. The money
     * package will take this over when it is built; until then the rate is recorded here.
     */
    vatRateBps: integer('vat_rate_bps').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'quote_lines_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    within('quote_lines_sku_fk', [t.businessId, t.skuId], [skus.businessId, skus.id]),
    unique('quote_lines_position_key').on(t.businessId, t.quoteVersionId, t.position),
    unique('quote_lines_line_key').on(t.businessId, t.quoteVersionId, t.lineKey),
    uniqueIndex('quote_lines_either_or_counted')
      .on(t.businessId, t.quoteVersionId, t.eitherOr)
      .where(sql`${t.eitherOr} is not null and not ${t.spare}`),
    check('quote_lines_spare_check', sql`not ${t.spare} or ${t.eitherOr} is not null`),
    oneOf('quote_lines_category_check', t.category, JOB_CATEGORIES),
    check(
      'quote_lines_subcategories_check',
      sql`${t.subcategories} <@ array[${sql.raw(quoted(JOB_SUBCATEGORIES))}]::text[]`,
    ),
    oneOf('quote_lines_price_basis_check', t.priceBasis, PRICE_BASES),
    oneOf('quote_lines_status_check', t.status, QUOTE_LINE_STATUSES),
    oneOf('quote_lines_time_source_check', t.timeSource, TIME_SOURCES),
    oneOf('quote_lines_confidence_check', t.confidence, ESTIMATE_CONFIDENCES),
    check(
      'quote_lines_minutes_check',
      sql`${t.minutes} >= 0 and ${t.allowanceMinutes} >= 0 and (${t.aiMinutes} is null or ${t.aiMinutes} >= 0)`,
    ),
    check(
      'quote_lines_money_check',
      sql`${t.labourPence} >= 0 and ${t.materialsCostPence} >= 0 and ${t.materialsPence} >= 0 and ${t.labourPence} + ${t.materialsPence} + ${t.adjustmentPence} >= 0 and ${t.referencePence} >= 0 and ${t.suggestedPence} >= 0`,
    ),
    // The price sits inside the guardrails stored beside it.
    check(
      'quote_lines_guardrail_check',
      sql`(${t.floorPence} is null) = (${t.ceilingPence} is null) and (${t.floorPence} is null or (${t.floorPence} <= ${t.ceilingPence} and ${t.labourPence} between ${t.floorPence} and ${t.ceilingPence}))`,
    ),
    check('quote_lines_catalogue_check', sql`${t.priceBasis} <> 'catalogue' or ${t.skuId} is not null`),
    check('quote_lines_vat_check', sql`${t.vatRateBps} >= 0 and ${t.vatRateBps} <= 10000`),
  ],
);

/**
 * A material on a quote line. A price-list row points at a SKU and carries the list's cost that
 * day. A receipt row points at the photo, carries the cost on the receipt, and is flagged for a
 * check afterwards; it does not hold the quote. An allowance row is an estimate for a part the price
 * list does not hold: a name and an estimated unit cost, charged like a price-list item and shown as
 * an estimate until the handyman confirms the real part.
 */
export const quoteLineMaterials = pgTable(
  'quote_line_materials',
  {
    id: id(),
    businessId: businessId(),
    quoteLineId: uuid('quote_line_id').notNull(),
    source: text('source', { enum: MATERIAL_SOURCES }).notNull().default('price_list'),
    /** The price-list row. Null on a receipt and on an allowance. */
    skuId: uuid('sku_id'),
    /** The name of a receipt material or an allowance. Null on a price-list row, whose name is the SKU's. */
    name: text('name'),
    /** The customer supplies it: it stays on the line, and nothing is charged for it. Never a receipt. */
    customerSupplies: boolean('customer_supplies').notNull().default(false),
    /** The receipt photo. Null on a price-list row. */
    receiptDocumentId: uuid('receipt_document_id'),
    /** A receipt waits for Ben's check. A price-list row does not. */
    needsCheck: boolean('needs_check').notNull().default(false),
    quantity: integer('quantity').notNull(),
    /** The price list's unit cost, or the cost on the receipt. */
    unitCostPence: integer('unit_cost_pence').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'quote_line_materials_line_fk',
      [t.businessId, t.quoteLineId],
      [quoteLines.businessId, quoteLines.id],
    ),
    within('quote_line_materials_sku_fk', [t.businessId, t.skuId], [skus.businessId, skus.id]),
    within(
      'quote_line_materials_receipt_fk',
      [t.businessId, t.receiptDocumentId],
      [documents.businessId, documents.id],
    ),
    unique('quote_line_materials_sku_key').on(t.businessId, t.quoteLineId, t.skuId),
    uniqueIndex('quote_line_materials_receipt_key')
      .on(t.businessId, t.quoteLineId, t.receiptDocumentId)
      .where(sql`${t.receiptDocumentId} is not null`),
    oneOf('quote_line_materials_source_check', t.source, MATERIAL_SOURCES),
    check('quote_line_materials_quantity_check', sql`${t.quantity} >= 1 and ${t.quantity} <= 500`),
    check(
      'quote_line_materials_shape_check',
      sql`(${t.source} = 'price_list' and ${t.skuId} is not null and ${t.receiptDocumentId} is null and ${t.needsCheck} = false and ${t.name} is null and ${t.unitCostPence} >= 0) or (${t.source} = 'receipt' and ${t.skuId} is null and ${t.name} is not null and ${t.receiptDocumentId} is not null and ${t.needsCheck} = true and ${t.unitCostPence} > 0 and ${t.customerSupplies} = false) or (${t.source} = 'allowance' and ${t.skuId} is null and ${t.name} is not null and ${t.receiptDocumentId} is null and ${t.needsCheck} = false and (${t.unitCostPence} > 0 or (${t.customerSupplies} and ${t.unitCostPence} >= 0)))`,
    ),
  ],
);

/**
 * One line whose time moved when a quote was edited, kept against the job's category so later
 * estimates can be calibrated. It is a log: the standing quote is the version, not this row.
 */
export const estimateAdjustments = pgTable(
  'estimate_adjustments',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    lineKey: text('line_key').notNull(),
    category: text('category', { enum: JOB_CATEGORIES }).notNull(),
    aiMinutes: integer('ai_minutes').notNull(),
    minutes: integer('minutes').notNull(),
    stepMinutes: integer('step_minutes').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('estimate_adjustments_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'estimate_adjustments_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    oneOf('estimate_adjustments_category_check', t.category, JOB_CATEGORIES),
    check(
      'estimate_adjustments_minutes_check',
      sql`${t.aiMinutes} >= 0 and ${t.minutes} >= 1 and ${t.stepMinutes} >= 1 and char_length(${t.lineKey}) between 1 and 80`,
    ),
  ],
);

/**
 * The address a customer opens their quote at. One per quote, for the life of the quote: the page
 * behind it always shows the version that stands. The token is the whole credential, so it is long,
 * random, and names nothing.
 */
export const quoteLinks = pgTable(
  'quote_links',
  {
    id: id(),
    businessId: businessId(),
    quoteId: uuid('quote_id').notNull(),
    token: text('token').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('quote_links_quote_fk', [t.businessId, t.quoteId], [quotes.businessId, quotes.id]),
    unique('quote_links_quote_key').on(t.businessId, t.quoteId),
    unique('quote_links_token_key').on(t.businessId, t.token),
    isActor('quote_links_created_by_check', t.createdBy),
    check('quote_links_token_check', sql`length(${t.token}) >= 32`),
  ],
);

/**
 * The price lock of one quote version: the customer first opened it at `opened_at`, and its price
 * is held until `locked_until`. A version nobody has opened has no row and does not lapse.
 */
export const quotePriceLocks = pgTable(
  'quote_price_locks',
  {
    id: id(),
    businessId: businessId(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    openedAt: at('opened_at').notNull(),
    lockedUntil: at('locked_until').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'quote_price_locks_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    // A version's lock starts once.
    unique('quote_price_locks_version_key').on(t.businessId, t.quoteVersionId),
    check('quote_price_locks_window_check', sql`${t.lockedUntil} > ${t.openedAt}`),
  ],
);

// ---------------------------------------------------------------- the diary

/**
 * The customer's express request to start inside the 14-day cancellation period (CCR reg 36), as
 * Priority books it: the version and the words shown, and when she made it. `how` says how it came;
 * a request kept before that was recorded has none.
 */
export interface EarlyStartRequest {
  version: number;
  wording: string;
  requestedAt: string;
  how?: EarlyStartHow;
}

/**
 * A place in a handyman's diary for a job: the days it takes and the part of each day. `held` keeps
 * it until `hold_expires_at` (what for: `BOOKING_STATUSES`); `confirmed` is booked. The one resolver
 * (packages/scheduling) takes both off what his days can offer.
 */
export const bookings = pgTable(
  'bookings',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    /** A proposed move holds another slot while the original booking remains confirmed. */
    changeOfBookingId: uuid('change_of_booking_id'),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    status: text('status', { enum: BOOKING_STATUSES }).notNull(),
    slot: text('slot', { enum: DIARY_SLOTS }).notNull(),
    /** The working days the job takes, in order. One for a job that fits a day. */
    days: date('days').array().notNull(),
    firstDay: date('first_day').notNull(),
    lastDay: date('last_day').notNull(),
    /** The minutes it takes of a half day; a full day takes both halves whole. */
    minutes: integer('minutes').notNull(),
    heldBy: text('held_by').notNull(),
    heldAt: at('held_at').notNull(),
    /** When an unpaid hold stops counting. */
    holdExpiresAt: at('hold_expires_at').notNull(),
    /**
     * When the visit starts: the morning, afternoon or full day of his own hours on its first day,
     * kept when the place is given (held, moved, imported) so a later change to his diary cannot
     * move it. Older rows are backfilled through the resolver; unresolved starts remain null.
     * Legacy fallback policy belongs to packages/scheduling/README.md.
     */
    startsAt: at('starts_at'),
    confirmedAt: at('confirmed_at'),
    releasedAt: at('released_at'),
    releasedReason: text('released_reason', { enum: BOOKING_RELEASE_REASONS }),
    /**
     * The customer's express request to start inside the 14-day cancellation period (CCR reg 36), as
     * the customer's yes (or an older page's tick) records it: the version, the words, when and how it
     * came. Null until she says it.
     */
    earlyStartRequest: jsonb('early_start_request').$type<EarlyStartRequest>(),
    /**
     * A move the desk has asked for and that is still open: to another handyman on the same day, or
     * to another day the customer picks. All four are set together and cleared together when the
     * move ends. While one is open the booking stands exactly as it was.
     */
    moveKind: text('move_kind', { enum: BOOKING_MOVE_KINDS }),
    moveReason: text('move_reason', { enum: BOOKING_MOVE_REASONS }),
    moveRequestedAt: at('move_requested_at'),
    moveRequestedBy: text('move_requested_by'),
    /**
     * A day held in his diary for his offer on the job, from before offers were retired: not the
     * job's own place. It counts against his diary until it ends.
     */
    offerHold: boolean('offer_hold').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    check(
      'bookings_offer_hold_check',
      sql`not ${t.offerHold} or (${t.status} <> 'confirmed' and ${t.changeOfBookingId} is null)`,
    ),
    oneOf('bookings_move_kind_check', t.moveKind, BOOKING_MOVE_KINDS),
    oneOf('bookings_move_reason_check', t.moveReason, BOOKING_MOVE_REASONS),
    isActor('bookings_move_requested_by_check', t.moveRequestedBy),
    // A move is asked for by somebody, at a time, for a reason, on a booking that is confirmed.
    check(
      'bookings_move_check',
      sql`(${t.moveKind} is null) = (${t.moveReason} is null) and (${t.moveKind} is null) = (${t.moveRequestedAt} is null) and (${t.moveKind} is null) = (${t.moveRequestedBy} is null) and (${t.moveKind} is null or ${t.status} = 'confirmed')`,
    ),
    within('bookings_change_fk', [t.businessId, t.changeOfBookingId], [t.businessId, t.id]),
    check(
      'bookings_change_check',
      sql`${t.changeOfBookingId} is null or (${t.changeOfBookingId} <> ${t.id} and ${t.status} <> 'confirmed')`,
    ),
    within('bookings_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'bookings_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    // A job has one place in the diary at a time.
    uniqueIndex('bookings_live_job_key')
      .on(t.businessId, t.jobId)
      .where(
        sql`${t.status} in ('held', 'confirmed') and ${t.changeOfBookingId} is null and not ${t.offerHold}`,
      ),
    uniqueIndex('bookings_live_change_key')
      .on(t.businessId, t.changeOfBookingId)
      .where(sql`${t.status} = 'held'`),
    index('bookings_contractor_idx').on(t.businessId, t.contractorPartyId, t.firstDay, t.lastDay),
    oneOf('bookings_status_check', t.status, BOOKING_STATUSES),
    oneOf('bookings_slot_check', t.slot, DIARY_SLOTS),
    oneOf('bookings_released_reason_check', t.releasedReason, BOOKING_RELEASE_REASONS),
    isActor('bookings_held_by_check', t.heldBy),
    check(
      'bookings_days_check',
      sql`cardinality(${t.days}) >= 1 and ${t.firstDay} = ${t.days}[1] and ${t.lastDay} = ${t.days}[cardinality(${t.days})] and ${t.firstDay} <= ${t.lastDay}`,
    ),
    check('bookings_minutes_check', sql`${t.minutes} > 0`),
    check('bookings_hold_check', sql`${t.holdExpiresAt} > ${t.heldAt}`),
    check('bookings_confirmed_check', sql`(${t.status} = 'confirmed') = (${t.confirmedAt} is not null)`),
    check(
      'bookings_released_check',
      sql`(${t.status} = 'released') = (${t.releasedAt} is not null) and (${t.releasedAt} is null) = (${t.releasedReason} is null)`,
    ),
  ],
);

/**
 * The handyman's completion record, followed by an independent customer sign-off and thin validation.
 * Personal reasons and leftover notes stay here; events carry only ids and verdicts.
 */
export const jobCompletions = pgTable(
  'job_completions',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    verdict: text('verdict', { enum: SIGN_OFF_VERDICTS }),
    /** Set when the verdict is not_happy. The customer's words; not copied onto the event. */
    reason: text('reason'),
    signatureDocumentId: uuid('signature_document_id'),
    nothingToReport: boolean('nothing_to_report').notNull().default(false),
    snags: text('snags'),
    extras: text('extras'),
    accessNotes: text('access_notes'),
    completedBy: text('completed_by').notNull(),
    completedAt: at('completed_at').notNull(),
    /** Independently confirmed by the job's customer; a handyman's verdict is not this signature. */
    customerSignedBy: text('customer_signed_by'),
    customerSignedAt: at('customer_signed_at'),
    validationStatus: text('validation_status', { enum: ['awaiting_customer', 'passed', 'failed'] })
      .notNull()
      .default('awaiting_customer'),
    validationFailures: jsonb('validation_failures').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('job_completions_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'job_completions_signature_fk',
      [t.businessId, t.signatureDocumentId],
      [documents.businessId, documents.id],
    ),
    unique('job_completions_job_key').on(t.businessId, t.jobId),
    oneOf('job_completions_verdict_check', t.verdict, SIGN_OFF_VERDICTS),
    isActor('job_completions_completed_by_check', t.completedBy),
    isActor('job_completions_customer_signed_by_check', t.customerSignedBy),
    oneOf('job_completions_validation_status_check', t.validationStatus, [
      'awaiting_customer',
      'passed',
      'failed',
    ]),
    check(
      'job_completions_customer_signed_check',
      sql`(${t.customerSignedBy} is null) = (${t.customerSignedAt} is null)`,
    ),
    check(
      'job_completions_validation_signed_check',
      sql`${t.validationStatus} <> 'passed' or ${t.customerSignedAt} is not null`,
    ),
    check(
      'job_completions_sign_off_check',
      sql`${t.signatureDocumentId} is not null or ${t.verdict} is not null`,
    ),
    check(
      'job_completions_reason_check',
      sql`${t.verdict} is distinct from 'not_happy' or (${t.reason} is not null and length(btrim(${t.reason})) > 0)`,
    ),
    check(
      'job_completions_leftover_check',
      sql`${t.nothingToReport} or (${t.snags} is not null and length(btrim(${t.snags})) > 0) or (${t.extras} is not null and length(btrim(${t.extras})) > 0) or (${t.accessNotes} is not null and length(btrim(${t.accessNotes})) > 0)`,
    ),
  ],
);

/**
 * Extra work the handyman found on site, or agreed work he found must change or come off. He films
 * it, and it has no quote version until it is priced. The price is a quote version (`held` while it waits for him to send it or for the operator,
 * `offered` while it waits for the customer). Accepting it is what replaces the quote that stands, and
 * only then are its tasks created and those of work taken off cancelled. Extra materials raised from
 * a receipt carry no description.
 */
/**
 * A quote a handyman makes from site (HandyCam's New quote) for the customer of a job he is with: the
 * new job's own record, made in the same transaction as the job and Ben's card. It holds the words he
 * typed and whether they name gas or asbestos; it holds no quote, which Ben prices by hand.
 */
export const siteQuotes = pgTable(
  'site_quotes',
  {
    id: id(),
    businessId: businessId(),
    /** The new job the quote is for. One site quote per job. */
    jobId: uuid('job_id').notNull(),
    /** The job of his that named the customer, for the record only. */
    fromJobId: uuid('from_job_id').notNull(),
    /** The handyman who is with the customer. */
    byPartyId: uuid('by_party_id').notNull(),
    /** The handyman's typed words, or the erased marker after an erasure. */
    description: text('description').notNull(),
    /** Gas or asbestos named in the note: Ben reads it and the job is never priced by hand (K6). */
    regulated: text('regulated', { enum: SITE_QUOTE_REGULATED }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('site_quotes_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('site_quotes_from_job_fk', [t.businessId, t.fromJobId], [jobs.businessId, jobs.id]),
    within('site_quotes_by_party_fk', [t.businessId, t.byPartyId], [parties.businessId, parties.id]),
    uniqueIndex('site_quotes_job_key').on(t.businessId, t.jobId),
    oneOf('site_quotes_regulated_check', t.regulated, SITE_QUOTE_REGULATED),
  ],
);

export const extraWork = pgTable(
  'extra_work',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    quoteVersionId: uuid('quote_version_id'),
    status: text('status', { enum: EXTRA_WORK_STATUSES }).notNull(),
    /** The line key of the find's first new line on that quote version, else of the first it takes off. */
    lineKey: text('line_key'),
    /** The minutes the extra's own lines were priced at; 0 before it is priced. */
    minutes: integer('minutes').notNull().default(0),
    /** What the handyman typed about it; empty when he sent only his video. */
    description: text('description'),
    /** The document of his video of it. */
    videoId: uuid('video_id'),
    /** His voice note, when he sent one in place of a video. */
    voiceId: uuid('voice_id'),
    /** How long that voice note runs, as his phone counted it: what its reading is metered by. */
    voiceSeconds: integer('voice_seconds'),
    /** What Handy heard said (and saw, of a video): the record of what was priced from. */
    videoWords: text('video_words'),
    /** What Handy asked him about the work, and what he answered. */
    questions: jsonb('questions')
      .$type<{ question: string; answer: string | null }[]>()
      .notNull()
      .default([]),
    /** The priced lines that redo agreed ones: new line key to the key it replaces. */
    replacedLines: jsonb('replaced_lines').$type<Record<string, string>>().notNull().default({}),
    /** The documents of the photos he sent with it. */
    photoIds: jsonb('photo_ids').$type<string[]>().notNull().default([]),
    /**
     * What the customer was shown when they answered, kept for their record: the version it changed
     * has been replaced by then, so it cannot be worked out again. Null until they answer.
     */
    answer: jsonb('answer').$type<{
      at: string;
      title: string;
      pricePence: number;
      changes: { change: 'added' | 'changed' | 'removed'; title: string; was?: string; pricePence: number }[];
    }>(),
    foundBy: uuid('found_by'),
    /** How many times he has said Handy's reading was not right. */
    corrections: integer('corrections').notNull().default(0),
    /** Why the operator was asked to price it. Null while he has not been. */
    benReason: text('ben_reason', { enum: FOUND_WORK_BEN_REASONS }),
    /** The booking's minutes when this was proposed. */
    bookedMinutes: integer('booked_minutes').notNull(),
    taskId: uuid('task_id'),
    acceptedBy: uuid('accepted_by'),
    /**
     * The later visit accepted extra work was given because the visit under way could not take it:
     * the job's own handyman, these days. All three are null when it stays with an earlier visit.
     * It counts against his diary only while the job's own booking stands.
     */
    visitDays: date('visit_days').array(),
    visitSlot: text('visit_slot', { enum: DIARY_SLOTS }),
    visitMinutes: integer('visit_minutes'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('extra_work_visit_slot_check', t.visitSlot, DIARY_SLOTS),
    check(
      'extra_work_visit_check',
      sql`(${t.visitDays} is null) = (${t.visitSlot} is null) and (${t.visitDays} is null) = (${t.visitMinutes} is null) and (${t.visitDays} is null or (${t.status} = 'accepted' and cardinality(${t.visitDays}) >= 1 and ${t.visitMinutes} > 0))`,
    ),
    within('extra_work_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'extra_work_quote_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    within('extra_work_task_fk', [t.businessId, t.taskId], [tasks.businessId, tasks.id]),
    within('extra_work_accepted_by_fk', [t.businessId, t.acceptedBy], [parties.businessId, parties.id]),
    within('extra_work_found_by_fk', [t.businessId, t.foundBy], [parties.businessId, parties.id]),
    uniqueIndex('extra_work_open_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.status} in ('pricing', 'asking', 'checking', 'proposed', 'held')`),
    oneOf('extra_work_status_check', t.status, EXTRA_WORK_STATUSES),
    oneOf('extra_work_ben_reason_check', t.benReason, FOUND_WORK_BEN_REASONS),
    // Only work somebody described may be without a price, and only before it reaches the customer.
    check(
      'extra_work_priced_check',
      sql`(${t.quoteVersionId} is null) = (${t.lineKey} is null) and (${t.quoteVersionId} is not null or (${t.description} is not null and ${t.status} in ('pricing', 'asking', 'held', 'declined', 'withdrawn')))`,
    ),
    check(
      'extra_work_found_check',
      sql`(${t.description} is null) = (${t.foundBy} is null) and (${t.description} is not null or ${t.status} not in ('pricing', 'asking', 'checking')) and (${t.description} is not null or ${t.videoId} is null) and ${t.corrections} between 0 and 1`,
    ),
    check(
      'extra_work_voice_check',
      sql`(${t.voiceId} is null) = (${t.voiceSeconds} is null) and ${t.voiceSeconds} between 1 and 180`,
    ),
    // No minutes at all only on extra work that is materials alone: a receipt above what the quote allowed.
    check('extra_work_minutes_check', sql`${t.minutes} >= 0 and ${t.bookedMinutes} > 0`),
    check(
      'extra_work_accepted_check',
      // Work that only comes off makes no task.
      sql`(${t.status} = 'accepted') = (${t.acceptedBy} is not null) and (${t.taskId} is null or ${t.status} = 'accepted')`,
    ),
  ],
);

// ---------------------------------------------------------------- settings

/** Typed rows, not a JSON bag: one row per key, and every change is an event. */
export const settings = pgTable(
  'settings',
  {
    id: id(),
    businessId: businessId(),
    key: text('key').notNull(),
    kind: text('kind', { enum: SETTING_KINDS }).notNull().default('value'),
    value: jsonb('value').notNull(),
    changedBy: text('changed_by').notNull(),
    changedAt: at('changed_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('settings_key').on(t.businessId, t.key),
    oneOf('settings_kind_check', t.kind, SETTING_KINDS),
    isActor('settings_changed_by_check', t.changedBy),
  ],
);

/**
 * Every value a setting has held, in order: written by the one settings writer (`writeSetting`) with
 * the change itself, never updated, so who set what and when, and why, can always be read back.
 */
export const settingVersions = pgTable(
  'setting_versions',
  {
    id: id(),
    businessId: businessId(),
    settingId: uuid('setting_id').notNull(),
    key: text('key').notNull(),
    version: integer('version').notNull(),
    value: jsonb('value').notNull(),
    reason: text('reason'),
    changedBy: text('changed_by').notNull(),
    /** Who co-signed the change, where it needed a co-sign (`setting_proposals`); null otherwise. */
    cosignedBy: text('cosigned_by'),
    changedAt: at('changed_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('setting_versions_setting_fk', [t.businessId, t.settingId], [settings.businessId, settings.id]),
    unique('setting_versions_number').on(t.businessId, t.settingId, t.version),
    check('setting_versions_version_check', sql`${t.version} > 0`),
    check('setting_versions_reason_check', sql`${t.reason} is null or length(${t.reason}) between 1 and 500`),
    isActor('setting_versions_changed_by_check', t.changedBy),
    check(
      'setting_versions_cosigned_by_check',
      sql`${t.cosignedBy} is null or (${t.cosignedBy} ~ '^party:' and ${t.cosignedBy} <> ${t.changedBy})`,
    ),
  ],
);

/**
 * A founder setting change waiting for its co-sign (the captain's answer D8): the value asked for in
 * the settings page's terms, the value it replaces, and what its preview showed. One waits per setting
 * at a time; a newer one withdraws it. It goes live only when someone other than the person who asked
 * co-signs it, and only while the setting still holds the value it replaces.
 */
export const settingProposals = pgTable(
  'setting_proposals',
  {
    id: id(),
    businessId: businessId(),
    /** The founder setting (`FOUNDER_SETTINGS` in @handy-os/contracts). */
    settingId: text('setting_id').notNull(),
    signer: text('signer', { enum: ['ben', 'second_signer'] }).notNull(),
    edit: jsonb('edit').notNull(),
    base: jsonb('base').notNull(),
    preview: jsonb('preview').notNull(),
    reason: text('reason'),
    status: text('status', { enum: SETTING_PROPOSAL_STATUSES }).notNull().default('pending'),
    proposedBy: text('proposed_by').notNull(),
    proposedAt: at('proposed_at').notNull().defaultNow(),
    decidedBy: text('decided_by'),
    decidedAt: at('decided_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    uniqueIndex('setting_proposals_pending_key')
      .on(t.businessId, t.settingId)
      .where(sql`${t.status} = 'pending'`),
    oneOf('setting_proposals_status_check', t.status, SETTING_PROPOSAL_STATUSES),
    oneOf('setting_proposals_signer_check', t.signer, ['ben', 'second_signer']),
    isActor('setting_proposals_proposed_by_check', t.proposedBy),
    check(
      'setting_proposals_reason_check',
      sql`${t.reason} is null or length(${t.reason}) between 1 and 500`,
    ),
    check('setting_proposals_decided_check', sql`(${t.status} = 'pending') = (${t.decidedAt} is null)`),
  ],
);

/**
 * The lead agent's state config (@handy-os/desk, `putStateConfig`): one row per lead state, holding
 * the instruction block, the tools mounted, the budgets and the nudge schedule the agent works under
 * in that state. The entries are written in the repository and reviewed like code, then synced here;
 * the turn loop reads them from this table. The version rises on every change, so the decision log
 * can name the version a turn ran under.
 */
export const stateConfig = pgTable(
  'state_config',
  {
    id: id(),
    businessId: businessId(),
    state: text('state', { enum: LEAD_STATES }).notNull(),
    version: integer('version').notNull(),
    instructions: text('instructions').notNull(),
    tools: jsonb('tools').$type<string[]>().notNull(),
    toolBudget: integer('tool_budget').notNull(),
    questionBudget: integer('question_budget').notNull(),
    nudges: jsonb('nudges').$type<LeadNudge[]>().notNull(),
    changedBy: text('changed_by').notNull(),
    changedAt: at('changed_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('state_config_state').on(t.businessId, t.state),
    oneOf('state_config_state_check', t.state, LEAD_STATES),
    check('state_config_version_check', sql`${t.version} >= 1`),
    check('state_config_tool_budget_check', sql`${t.toolBudget} between 1 and 20`),
    check('state_config_question_budget_check', sql`${t.questionBudget} between 0 and 20`),
    isActor('state_config_changed_by_check', t.changedBy),
  ],
);

// ---------------------------------------------------------------- knowledge base

/**
 * The knowledge base (@handy-os/desk `knowledge-base.ts`; rulings 11, 182, 267): one row per question
 * the business answers about itself. Its words are its versions; the entry carries what it answers,
 * its topic (which decides who signs it) and whether the agents read it at all.
 */
export const knowledgeBaseEntries = pgTable(
  'knowledge_base_entries',
  {
    id: id(),
    businessId: businessId(),
    /** The short id an agent cites for a fact it took from this entry. */
    key: text('key').notNull(),
    topic: text('topic', { enum: KB_TOPICS }).notNull(),
    /** The customer's question the entry answers, as Ben wrote it. */
    question: text('question').notNull(),
    status: text('status', { enum: KB_ENTRY_STATUSES }).notNull(),
    /** Where the entry came from: the rulings, the website, or the desk. */
    source: text('source').notNull(),
    /** A seeded draft's facts must be checked before it can be approved. */
    factCheck: text('fact_check', { enum: KB_FACT_CHECKS }).notNull().default('not_needed'),
    /** What to check: where the entry's sources disagree. */
    factCheckNote: text('fact_check_note'),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    changedBy: text('changed_by').notNull(),
    changedAt: at('changed_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('knowledge_base_entries_key').on(t.businessId, t.key),
    oneOf('knowledge_base_entries_topic_check', t.topic, KB_TOPICS),
    oneOf('knowledge_base_entries_status_check', t.status, KB_ENTRY_STATUSES),
    oneOf('knowledge_base_entries_fact_check_check', t.factCheck, KB_FACT_CHECKS),
    // Approved words always passed their fact check, when they needed one.
    check(
      'knowledge_base_entries_checked_check',
      sql`not (${t.status} = 'approved' and ${t.factCheck} = 'needed')`,
    ),
    check('knowledge_base_entries_key_check', sql`${t.key} ~ '^[a-z][a-z0-9_]{1,47}$'`),
    isActor('knowledge_base_entries_created_by_check', t.createdBy),
    isActor('knowledge_base_entries_changed_by_check', t.changedBy),
  ],
);

/**
 * One version of an entry's words. At most one draft waits and at most one is approved at a time;
 * approving a draft supersedes the approved words, which stay as history.
 */
export const knowledgeBaseVersions = pgTable(
  'knowledge_base_versions',
  {
    id: id(),
    businessId: businessId(),
    entryId: uuid('entry_id').notNull(),
    /** From 1, in the order the versions were written. */
    version: integer('version').notNull(),
    question: text('question').notNull(),
    words: text('words').notNull(),
    status: text('status', { enum: KB_VERSION_STATUSES }).notNull(),
    writtenBy: text('written_by').notNull(),
    writtenAt: at('written_at').notNull().defaultNow(),
    approvedBy: text('approved_by'),
    approvedAt: at('approved_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'knowledge_base_versions_entry_fk',
      [t.businessId, t.entryId],
      [knowledgeBaseEntries.businessId, knowledgeBaseEntries.id],
    ),
    unique('knowledge_base_versions_version').on(t.businessId, t.entryId, t.version),
    uniqueIndex('knowledge_base_versions_one_draft')
      .on(t.businessId, t.entryId)
      .where(sql`${t.status} = 'draft'`),
    uniqueIndex('knowledge_base_versions_one_approved')
      .on(t.businessId, t.entryId)
      .where(sql`${t.status} = 'approved'`),
    oneOf('knowledge_base_versions_status_check', t.status, KB_VERSION_STATUSES),
    check('knowledge_base_versions_version_check', sql`${t.version} >= 1`),
    isActor('knowledge_base_versions_written_by_check', t.writtenBy),
    isActor('knowledge_base_versions_approved_by_check', t.approvedBy),
    // A draft has no approver; approved words, current or superseded, always have one.
    check(
      'knowledge_base_versions_approval_check',
      sql`(${t.status} = 'draft') = (${t.approvedBy} is null) and (${t.approvedBy} is null) = (${t.approvedAt} is null)`,
    ),
  ],
);

// ---------------------------------------------------------------- the handyman Feed

/** One part of a post to guess: a line of the job as it was sold, or the whole of a staged job. */
export interface FeedPostPart {
  title: string;
  /** What Handy estimated for this part when it was quoted, in minutes: shown beside the handymen's times. */
  estimateMinutes?: number;
  /**
   * Set on an either-or option: the place of the part it would replace. It is timed like any part and
   * left out of every total, since one of the two is done.
   */
  insteadOf?: number;
  /** On both parts of an either-or pair: the quote line it was made from, read to follow the customer's pick. */
  lineKey?: string;
}

/** One photo or video on a post: a document of the one object store. */
export interface FeedPostMedia {
  documentId: string;
  media: 'photo' | 'video';
}

/**
 * A post in the handymen's Feed (@handy-os/orchestration `feed.ts`). A job's post holds what the
 * Feed may show of it, copied when it was posted: the title, the lines as sold, the postcode
 * district and the time from arrived to complete. Never the street, the customer's name, a price or
 * the customer's own words. Its parts and media are held here, in order, so a post is one row.
 */
export const feedPosts = pgTable(
  'feed_posts',
  {
    id: id(),
    businessId: businessId(),
    kind: text('kind', { enum: FEED_POST_KINDS }).notNull(),
    /** The finished job a `job` post is of; one post per job. */
    jobId: uuid('job_id'),
    /** That job's customer, so their erasure finds the post. */
    customerPartyId: uuid('customer_party_id'),
    /** The handyman who did the job, once it is finished: he sees it revealed and cannot guess it. */
    doneByPartyId: uuid('done_by_party_id'),
    title: text('title').notNull(),
    /** A tip's words, or Handy's note on a staged job. */
    body: text('body'),
    district: text('district'),
    /** A `past` post's reference in the records it was brought in from: imported once, and found again by it. */
    sourceRef: text('source_ref'),
    parts: jsonb('parts').$type<FeedPostPart[]>().notNull().default([]),
    media: jsonb('media').$type<FeedPostMedia[]>().notNull().default([]),
    /** The real time: arrived to complete on a job (null until it is finished), Handy's timing on a staged job. Null on a tip. */
    actualMinutes: integer('actual_minutes'),
    status: text('status', { enum: FEED_POST_STATUSES }).notNull().default('live'),
    takenDownReason: text('taken_down_reason', { enum: FEED_TAKE_DOWN_REASONS }),
    takenDownBy: text('taken_down_by'),
    takenDownAt: at('taken_down_at'),
    /** Set when erasure removed the customer's job words and media from the post. */
    redactedAt: at('redacted_at'),
    postedBy: text('posted_by').notNull(),
    postedAt: at('posted_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('feed_posts_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('feed_posts_customer_fk', [t.businessId, t.customerPartyId], [parties.businessId, parties.id]),
    within('feed_posts_done_by_fk', [t.businessId, t.doneByPartyId], [parties.businessId, parties.id]),
    unique('feed_posts_job_key').on(t.businessId, t.jobId),
    unique('feed_posts_source_ref_key').on(t.businessId, t.sourceRef),
    check('feed_posts_source_ref_check', sql`(${t.kind} = 'past') = (${t.sourceRef} is not null)`),
    index('feed_posts_feed_idx').on(t.businessId, t.postedAt),
    index('feed_posts_customer_idx').on(t.businessId, t.customerPartyId),
    oneOf('feed_posts_kind_check', t.kind, FEED_POST_KINDS),
    oneOf('feed_posts_status_check', t.status, FEED_POST_STATUSES),
    oneOf('feed_posts_taken_down_reason_check', t.takenDownReason, FEED_TAKE_DOWN_REASONS),
    isActor('feed_posts_posted_by_check', t.postedBy),
    isActor('feed_posts_taken_down_by_check', t.takenDownBy),
    check('feed_posts_parts_check', sql`jsonb_typeof(${t.parts}) = 'array'`),
    check('feed_posts_media_check', sql`jsonb_typeof(${t.media}) = 'array'`),
    check('feed_posts_actual_check', sql`${t.actualMinutes} is null or ${t.actualMinutes} > 0`),
    // A job's post is of a job and its customer; Handy's own are of neither. A tip never has a time,
    // a staged job always has one, and a job has one once it is finished.
    check(
      'feed_posts_kind_shape_check',
      sql`(${t.kind} = 'job') = (${t.jobId} is not null) and (${t.kind} = 'job') = (${t.customerPartyId} is not null) and (${t.kind} <> 'tip' or ${t.actualMinutes} is null) and (${t.kind} <> 'staged' or ${t.actualMinutes} is not null)`,
    ),
    // Taken down says why, by whom and when; live says none of them.
    check(
      'feed_posts_taken_down_check',
      sql`(${t.status} = 'taken_down') = (${t.takenDownReason} is not null) and (${t.takenDownReason} is null) = (${t.takenDownAt} is null) and (${t.takenDownReason} is null) = (${t.takenDownBy} is null)`,
    ),
  ],
);

/**
 * A handyman's time for one part of a post, blind, locked once set. Kept as data for estimates
 * later; nothing prices from it.
 */
export const feedGuesses = pgTable(
  'feed_guesses',
  {
    id: id(),
    businessId: businessId(),
    postId: uuid('post_id').notNull(),
    part: integer('part').notNull(),
    partyId: uuid('party_id').notNull(),
    minutes: integer('minutes').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('feed_guesses_post_fk', [t.businessId, t.postId], [feedPosts.businessId, feedPosts.id]),
    within('feed_guesses_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('feed_guesses_one_key').on(t.businessId, t.postId, t.part, t.partyId),
    check('feed_guesses_part_check', sql`${t.part} >= 0`),
    check('feed_guesses_minutes_check', sql`${t.minutes} > 0`),
  ],
);

/** A handyman's one reaction to a post; null once he took it back. */
export const feedReactions = pgTable(
  'feed_reactions',
  {
    id: id(),
    businessId: businessId(),
    postId: uuid('post_id').notNull(),
    partyId: uuid('party_id').notNull(),
    kind: text('kind', { enum: FEED_REACTIONS }),
    changedAt: at('changed_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('feed_reactions_post_fk', [t.businessId, t.postId], [feedPosts.businessId, feedPosts.id]),
    within('feed_reactions_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('feed_reactions_one_key').on(t.businessId, t.postId, t.partyId),
    oneOf('feed_reactions_kind_check', t.kind, FEED_REACTIONS),
  ],
);

/** A comment on a post, in a handyman's (or Ben's) own words. */
export const feedComments = pgTable(
  'feed_comments',
  {
    id: id(),
    businessId: businessId(),
    postId: uuid('post_id').notNull(),
    partyId: uuid('party_id').notNull(),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('feed_comments_post_fk', [t.businessId, t.postId], [feedPosts.businessId, feedPosts.id]),
    within('feed_comments_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    index('feed_comments_post_idx').on(t.businessId, t.postId, t.createdAt),
    check('feed_comments_body_check', sql`length(${t.body}) between 1 and 500`),
  ],
);

// ---------------------------------------------------------------- travel times

/**
 * A drive we have already worked out, kept so a day can be planned without asking again.
 * The key is a postcode sector (`NG1 1`) or a coordinate cell of about a kilometre, never a full
 * postcode. Directed: the way back is its own row.
 */
export const travelTimes = pgTable(
  'travel_times',
  {
    id: id(),
    businessId: businessId(),
    fromKey: text('from_key').notNull(),
    toKey: text('to_key').notNull(),
    minutes: integer('minutes').notNull(),
    metres: integer('metres').notNull(),
    source: text('source', { enum: TRAVEL_TIME_SOURCES }).notNull(),
    recordedAt: at('recorded_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('travel_times_leg_key').on(t.businessId, t.fromKey, t.toKey),
    oneOf('travel_times_source_check', t.source, TRAVEL_TIME_SOURCES),
    check(
      'travel_times_keys_check',
      sql`char_length(${t.fromKey}) between 1 and 32 and char_length(${t.toKey}) between 1 and 32 and ${t.fromKey} <> ${t.toKey}`,
    ),
    check('travel_times_minutes_check', sql`${t.minutes} >= 0 and ${t.minutes} <= 1440`),
    check('travel_times_metres_check', sql`${t.metres} >= 0`),
  ],
);

// ---------------------------------------------------------------- money

const pence = (name: string) => integer(name).notNull();
const notNegative = (name: string, ...columns: AnyPgColumn[]) =>
  check(
    name,
    sql.join(
      columns.map((column) => sql`${column} >= 0`),
      sql` and `,
    ),
  );

/**
 * One movement of money: a header whose postings balance. THE ONE LEDGER: written only by
 * `postEntry` in @handy-os/money, never changed afterwards, and the database refuses to commit an
 * entry whose debits and credits differ (migrations: guard_money).
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: id(),
    businessId: businessId(),
    kind: text('kind', { enum: LEDGER_ENTRY_KINDS }).notNull(),
    /** The job the money is for; null only for money that belongs to no job (a payment to HMRC). */
    jobId: uuid('job_id'),
    occurredAt: at('occurred_at').notNull(),
    /** The date of the VAT tax point, when the entry creates one. */
    taxPoint: date('tax_point'),
    recordedBy: text('recorded_by').notNull(),
    /** The transaction that wrote it: how the database holds the postings to the entry they came with. */
    txid: bigint('txid', { mode: 'bigint' })
      .notNull()
      .default(sql`txid_current()`),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('ledger_entries_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    index('ledger_entries_job_idx').on(t.businessId, t.jobId),
    oneOf('ledger_entries_kind_check', t.kind, LEDGER_ENTRY_KINDS),
    isActor('ledger_entries_recorded_by_check', t.recordedBy),
  ],
);

/** One side of an entry: an account debited or credited a whole number of pence. */
export const ledgerPostings = pgTable(
  'ledger_postings',
  {
    id: id(),
    businessId: businessId(),
    entryId: uuid('entry_id').notNull(),
    account: text('account', { enum: LEDGER_ACCOUNTS }).notNull(),
    direction: text('direction', { enum: POSTING_DIRECTIONS }).notNull(),
    amountPence: pence('amount_pence'),
    jobId: uuid('job_id'),
    /** Whose money it is, where the account is held per person (what a handyman is owed). */
    partyId: uuid('party_id'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'ledger_postings_entry_fk',
      [t.businessId, t.entryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    within('ledger_postings_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('ledger_postings_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    index('ledger_postings_entry_idx').on(t.businessId, t.entryId),
    index('ledger_postings_account_idx').on(t.businessId, t.account),
    index('ledger_postings_job_idx').on(t.businessId, t.jobId),
    oneOf('ledger_postings_account_check', t.account, LEDGER_ACCOUNTS),
    oneOf('ledger_postings_direction_check', t.direction, POSTING_DIRECTIONS),
    check('ledger_postings_amount_check', sql`${t.amountPence} > 0`),
  ],
);

/**
 * A landlord's monthly plan (contracts' `landlord-plan.ts`). A landlord has one that has not ended.
 * The card is held by the payment provider: only its references, brand and last four digits are here.
 */
export const landlordPlans = pgTable(
  'landlord_plans',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    status: text('status', { enum: LANDLORD_PLAN_STATUSES }).notNull().default('joining'),
    agreementVersion: integer('agreement_version').notNull(),
    agreedAt: at('agreed_at').notNull(),
    agreedBy: text('agreed_by').notNull(),
    /** The UK day the first payment arrived, which every later period is counted from. */
    joinedOn: date('joined_on'),
    cardCustomer: text('card_customer'),
    cardMethod: text('card_method'),
    cardBrand: text('card_brand'),
    cardLast4: text('card_last4'),
    /** The provider's card page waiting to be completed, if one is. */
    cardPage: text('card_page'),
    cardPageExpiresAt: at('card_page_expires_at'),
    spendingLimitPence: integer('spending_limit_pence').notNull(),
    emergencyLimitPence: integer('emergency_limit_pence').notNull(),
    /** False for a property manager's plan without visits: its homes join at less and get none booked. */
    visits: boolean('visits').notNull().default(true),
    /** The first day the plan no longer covers: set when the landlord asks to leave. */
    endsOn: date('ends_on'),
    endReason: text('end_reason', { enum: LANDLORD_PLAN_END_REASONS }),
    endedAt: at('ended_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('landlord_plans_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    uniqueIndex('landlord_plans_live_key')
      .on(t.businessId, t.landlordId)
      .where(sql`${t.status} <> 'ended'`),
    index('landlord_plans_landlord_idx').on(t.businessId, t.landlordId),
    oneOf('landlord_plans_status_check', t.status, LANDLORD_PLAN_STATUSES),
    oneOf('landlord_plans_end_reason_check', t.endReason, LANDLORD_PLAN_END_REASONS),
    isActor('landlord_plans_agreed_by_check', t.agreedBy),
    check(
      'landlord_plans_state_check',
      sql`(${t.status} <> 'active' or ${t.joinedOn} is not null) and (${t.status} <> 'joining' or ${t.joinedOn} is null) and (${t.status} = 'ended') = (${t.endedAt} is not null) and (${t.endedAt} is null) = (${t.endReason} is null)`,
    ),
    check('landlord_plans_limits_check', sql`${t.spendingLimitPence} >= 0 and ${t.emergencyLimitPence} >= 0`),
  ],
);

/** A time-bounded, read-only recap link and the figures it carried when issued. */
export const landlordRecaps = pgTable(
  'landlord_recaps',
  {
    id: id(),
    businessId: businessId(),
    landlordId: uuid('landlord_id').notNull(),
    planId: uuid('plan_id').notNull(),
    fromAt: at('from_at').notNull(),
    untilAt: at('until_at').notNull(),
    snapshot: jsonb('snapshot').$type<HomeRecapSnapshot[]>().notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('landlord_recaps_landlord_fk', [t.businessId, t.landlordId], [landlords.businessId, landlords.id]),
    within('landlord_recaps_plan_fk', [t.businessId, t.planId], [landlordPlans.businessId, landlordPlans.id]),
    unique('landlord_recaps_token_key').on(t.businessId, t.tokenHash),
    check('landlord_recaps_period_check', sql`${t.fromAt} < ${t.untilAt}`),
  ],
);

/** One home on a plan. Taking it off ends the row; putting it back is a new one. */
export const landlordPlanHomes = pgTable(
  'landlord_plan_homes',
  {
    id: id(),
    businessId: businessId(),
    planId: uuid('plan_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    addedAt: at('added_at').notNull(),
    removedAt: at('removed_at'),
    /** The founding offer made this home's first month free: its plan's first charge leaves it out, and the home never gets that month free again. */
    freeMonth: boolean('free_month').notNull().default(false),
    /** The monthly price this home joined at, before any room fee: what every later month charges for it. Homes put on before this column existed joined at £30. */
    joinedPence: integer('joined_pence').notNull(),
    /** The fee for each let room after the first that this home joined under. Homes put on before the room fee existed pay none, so a shared house already on the plan keeps £30. */
    joinedRoomFeePence: integer('joined_room_fee_pence').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    check('landlord_plan_homes_joined_check', sql`${t.joinedPence} > 0 and ${t.joinedRoomFeePence} >= 0`),
    within(
      'landlord_plan_homes_plan_fk',
      [t.businessId, t.planId],
      [landlordPlans.businessId, landlordPlans.id],
    ),
    within(
      'landlord_plan_homes_property_fk',
      [t.businessId, t.propertyId],
      [properties.businessId, properties.id],
    ),
    uniqueIndex('landlord_plan_homes_live_key')
      .on(t.businessId, t.planId, t.propertyId)
      .where(sql`${t.removedAt} is null`),
  ],
);

/**
 * One month of a plan and the homes it charges for. A plan has one row for a month, which is what
 * keeps a home from being charged for it twice.
 */
export const landlordCharges = pgTable(
  'landlord_charges',
  {
    id: id(),
    businessId: businessId(),
    planId: uuid('plan_id').notNull(),
    /** Months after joining: 0 is the one paid on joining. */
    periodNumber: integer('period_number').notNull(),
    periodStart: date('period_start').notNull(),
    pence: pence('pence'),
    homes: uuid('homes').array().notNull(),
    /** What each of `homes` was charged, in the same order, so a month can be explained later. Months raised before this column have none. */
    homePence: integer('home_pence').array().notNull(),
    status: text('status', { enum: LANDLORD_CHARGE_STATUSES }).notNull().default('due'),
    /** Tries of the saved card that were declined. */
    declines: integer('declines').notNull().default(0),
    firstDeclinedOn: date('first_declined_on'),
    /** The day the saved card is next tried, while the charge is due. */
    tryOn: date('try_on'),
    /** Set while a try is at the provider: a second worker leaves it alone, a crashed one is retaken. */
    tryingSince: at('trying_since'),
    provider: text('provider'),
    providerReference: text('provider_reference'),
    paidAt: at('paid_at'),
    ledgerEntryId: uuid('ledger_entry_id'),
    refundReference: text('refund_reference'),
    refundedAt: at('refunded_at'),
    refundEntryId: uuid('refund_entry_id'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'landlord_charges_plan_fk',
      [t.businessId, t.planId],
      [landlordPlans.businessId, landlordPlans.id],
    ),
    within(
      'landlord_charges_entry_fk',
      [t.businessId, t.ledgerEntryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    within(
      'landlord_charges_refund_entry_fk',
      [t.businessId, t.refundEntryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    unique('landlord_charges_period_key').on(t.businessId, t.planId, t.periodNumber),
    unique('landlord_charges_payment_key').on(t.businessId, t.provider, t.providerReference),
    oneOf('landlord_charges_status_check', t.status, LANDLORD_CHARGE_STATUSES),
    check('landlord_charges_pence_check', sql`${t.pence} > 0`),
    check(
      'landlord_charges_paid_check',
      sql`(${t.status} in ('paid', 'refunded')) = (${t.paidAt} is not null) and (${t.paidAt} is null) = (${t.ledgerEntryId} is null) and (${t.paidAt} is null) = (${t.providerReference} is null) and (${t.status} = 'refunded') = (${t.refundedAt} is not null)`,
    ),
  ],
);

/** What the customer owes for a job: the quote they accepted, extended when they accept extra work. */
export const invoices = pgTable(
  'invoices',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    customerPartyId: uuid('customer_party_id').notNull(),
    /** The invoice number: one unbroken sequence per business. */
    number: integer('number').notNull(),
    /**
     * The lines as charged, each with its VAT rate. Issued with the pay-in-full discount when one
     * applies; accepted extra work replaces them with the accepted quote's lines.
     */
    lines: jsonb('lines').$type<PricedLine[]>().notNull(),
    paymentOption: text('payment_option', { enum: PAYMENT_OPTIONS }).notNull(),
    totalGrossPence: pence('total_gross_pence'),
    /** The VAT inside the total at the lines' rates; nothing while the business is not registered. */
    vatPence: pence('vat_pence'),
    discountPence: pence('discount_pence').default(0),
    /** The deposit, or the whole total when paying in full. */
    dueOnAcceptancePence: pence('due_on_acceptance_pence'),
    /** Whether the job is within the Construction Industry Scheme: one construction line brings all of it in. */
    cisInScope: boolean('cis_in_scope').notNull(),
    status: text('status', { enum: INVOICE_STATUSES }).notNull().default('open'),
    issuedAt: at('issued_at').notNull().defaultNow(),
    /**
     * When the balance was presented to the customer. Null until the work is finished. The balance
     * is this invoice's outstanding amount, not a second invoice row.
     */
    balancePresentedAt: at('balance_presented_at'),
    /** The UK date the balance falls due, counted from presentation. */
    balanceDueOn: date('balance_due_on'),
    /** The provider asked for the balance, and its reference and pay link. All set, or none. */
    balanceProvider: text('balance_provider'),
    balanceProviderReference: text('balance_provider_reference'),
    balancePayUrl: text('balance_pay_url'),
    /**
     * When the invoice or a reminder reached the customer on no channel it was meant for. It stays
     * while the balance is unpaid, so the operator keeps seeing it.
     */
    balanceUndeliveredAt: at('balance_undelivered_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('invoices_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('invoices_customer_party_fk', [t.businessId, t.customerPartyId], [parties.businessId, parties.id]),
    unique('invoices_number_key').on(t.businessId, t.number),
    // A job has one invoice at a time.
    uniqueIndex('invoices_live_job_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.status} <> 'void'`),
    oneOf('invoices_payment_option_check', t.paymentOption, PAYMENT_OPTIONS),
    oneOf('invoices_status_check', t.status, INVOICE_STATUSES),
    notNegative(
      'invoices_amounts_check',
      t.totalGrossPence,
      t.vatPence,
      t.discountPence,
      t.dueOnAcceptancePence,
    ),
    check(
      'invoices_within_total_check',
      sql`${t.vatPence} <= ${t.totalGrossPence} and ${t.dueOnAcceptancePence} <= ${t.totalGrossPence}`,
    ),
    check('invoices_number_check', sql`${t.number} >= 1`),
    check(
      'invoices_balance_presented_check',
      sql`(${t.balancePresentedAt} is null) = (${t.balanceDueOn} is null)`,
    ),
    check(
      'invoices_balance_provider_check',
      sql`(${t.balanceProvider} is null) = (${t.balanceProviderReference} is null) and (${t.balanceProvider} is null) = (${t.balancePayUrl} is null)`,
    ),
  ],
);

/** Money received from a customer against an invoice. Each one is a VAT tax point. */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    businessId: businessId(),
    invoiceId: uuid('invoice_id').notNull(),
    jobId: uuid('job_id').notNull(),
    kind: text('kind', { enum: PAYMENT_KINDS }).notNull(),
    amountPence: pence('amount_pence'),
    /** The UK date the money was received: the tax point for the VAT in it. */
    taxPoint: date('tax_point').notNull(),
    /** The VAT inside the payment at the invoice's rates: what the customer's paperwork shows. */
    vatPence: pence('vat_pence'),
    /** What the business owes HMRC for it under its scheme on that date. */
    vatDuePence: pence('vat_due_pence'),
    vatScheme: text('vat_scheme', { enum: VAT_SCHEMES }).notNull(),
    provider: text('provider').notNull(),
    /** The provider's own reference for the payment. */
    providerReference: text('provider_reference').notNull(),
    ledgerEntryId: uuid('ledger_entry_id').notNull(),
    receivedAt: at('received_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('payments_invoice_fk', [t.businessId, t.invoiceId], [invoices.businessId, invoices.id]),
    within('payments_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'payments_ledger_entry_fk',
      [t.businessId, t.ledgerEntryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    // One payment at the provider is one row here, however often its webhook arrives.
    unique('payments_provider_reference_key').on(t.businessId, t.provider, t.providerReference),
    index('payments_invoice_idx').on(t.businessId, t.invoiceId),
    oneOf('payments_kind_check', t.kind, PAYMENT_KINDS),
    oneOf('payments_vat_scheme_check', t.vatScheme, VAT_SCHEMES),
    check('payments_amount_check', sql`${t.amountPence} > 0`),
    notNegative('payments_vat_check', t.vatPence, t.vatDuePence),
  ],
);

/** The deposit and pay-in-full rules a checkout was opened under, in basis points. */
export interface CheckoutTerms {
  depositMaterialsBps: number;
  depositLabourBps: number;
  payInFullDiscountBps: number;
  /** The tier the checkout was opened at (null: none), kept so a reopened payment reads back its own price. */
  tier?: FlexTier | null;
  /** What the checkout agreed beyond its lines, as charged: a reopened payment shows exactly this. */
  price?: SavedCheckoutPrice;
}

/**
 * A customer's book-and-pay: the quote version they accepted, the date they chose and how they chose
 * to pay, waiting on one payment at the provider. The lines are kept as they stood when the customer
 * pressed pay, so the invoice issued when the money arrives is for the price they saw.
 */
export const checkouts = pgTable(
  'checkouts',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    /**
     * The held place this payment books. Null for an instant booking at Handy's price (customer
     * picks): the day is on its `job_claims` row, and a handyman's place is booked only once the money
     * has arrived, or later by whoever claims the job.
     */
    bookingId: uuid('booking_id'),
    paymentOption: text('payment_option', { enum: PAYMENT_OPTIONS }).notNull(),
    /** The quote's lines as money sees them, before any pay-in-full discount. */
    lines: jsonb('lines').$type<PricedLine[]>().notNull(),
    /** The deposit and pay-in-full rules in force when the customer pressed pay: the invoice is issued under the same ones. */
    terms: jsonb('terms').$type<CheckoutTerms>().notNull(),
    /** What the one payment is for: the deposit, or the discounted total when paying in full. */
    amountPence: pence('amount_pence'),
    /** The welcome gift the customer picked, done free on the visit this payment books. Null for none. */
    welcomeGift: jsonb('welcome_gift').$type<WelcomeGiftGrant>(),
    /**
     * What the customer was told to expect of the time of the visit this payment books: the part of
     * the day they picked, the day only, or the two hours they paid for. Null on a checkout opened
     * before this was kept: the visit's messages then name the part of the day it holds.
     */
    arrival: jsonb('arrival').$type<ArrivalTold>(),
    /** When its payment window ends, with the held date and never after the price lock: the provider takes no payment for it after this. */
    expiresAt: at('expires_at').notNull(),
    status: text('status', { enum: CHECKOUT_STATUSES }).notNull().default('open'),
    /** The provider asked for the payment, its own reference for it, and where the customer pays. */
    provider: text('provider'),
    providerReference: text('provider_reference'),
    payUrl: text('pay_url'),
    /** Set when the money arrived. */
    invoiceId: uuid('invoice_id'),
    paymentId: uuid('payment_id'),
    paidAt: at('paid_at'),
    closedAt: at('closed_at'),
    /** Set when money arrived after the checkout stopped standing: held on the ledger, paying for nothing. */
    unallocatedEntryId: uuid('unallocated_entry_id'),
    unallocatedAt: at('unallocated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('checkouts_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'checkouts_quote_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    within('checkouts_booking_fk', [t.businessId, t.bookingId], [bookings.businessId, bookings.id]),
    within('checkouts_invoice_fk', [t.businessId, t.invoiceId], [invoices.businessId, invoices.id]),
    within('checkouts_payment_fk', [t.businessId, t.paymentId], [payments.businessId, payments.id]),
    within(
      'checkouts_unallocated_entry_fk',
      [t.businessId, t.unallocatedEntryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    // A job is being paid for one way at a time.
    uniqueIndex('checkouts_open_job_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.status} = 'open'`),
    // One payment at the provider is one checkout.
    uniqueIndex('checkouts_provider_reference_key')
      .on(t.businessId, t.provider, t.providerReference)
      .where(sql`${t.providerReference} is not null`),
    oneOf('checkouts_payment_option_check', t.paymentOption, PAYMENT_OPTIONS),
    oneOf('checkouts_status_check', t.status, CHECKOUT_STATUSES),
    check('checkouts_amount_check', sql`${t.amountPence} > 0`),
    check(
      'checkouts_provider_check',
      sql`(${t.provider} is null) = (${t.providerReference} is null) and (${t.provider} is null) = (${t.payUrl} is null)`,
    ),
    check(
      'checkouts_paid_check',
      sql`(${t.status} = 'paid') = (${t.paidAt} is not null) and (${t.paidAt} is null) = (${t.invoiceId} is null) and (${t.paidAt} is null) = (${t.paymentId} is null)`,
    ),
    check(
      'checkouts_closed_check',
      sql`(${t.status} in ('abandoned', 'failed', 'expired', 'superseded')) = (${t.closedAt} is not null)`,
    ),
    check(
      'checkouts_unallocated_check',
      sql`(${t.unallocatedAt} is null) = (${t.unallocatedEntryId} is null) and (${t.unallocatedAt} is null or ${t.closedAt} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------- customer picks (21 Nov 2026)

/**
 * A handyman's offer on a job: his own price (a `proposed` quote version, written by the price
 * writer), the day his diary holds for it, and one free extra from Handy's list at his cost. It binds
 * for 24 hours. The customer's pick closes every offer on the job: one `won`, the rest `not_picked`
 * with the word he is told; one nobody picked in time `lapsed`.
 */
export const jobOffers = pgTable(
  'job_offers',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    /** His day held in his diary for this offer (`bookings.offer_hold`). */
    bookingId: uuid('booking_id').notNull(),
    pricePence: integer('price_pence').notNull(),
    payPence: integer('pay_pence').notNull(),
    /** Handy's price when he made it: what his price is compared with. */
    handyPricePence: integer('handy_price_pence').notNull(),
    day: date('day').notNull(),
    slot: text('slot', { enum: DIARY_SLOTS }).notNull(),
    /** One of Handy's free extras, as the list named it when he offered. */
    extra: text('extra').notNull(),
    status: text('status', { enum: JOB_OFFER_STATUSES }).notNull().default('standing'),
    outcome: text('outcome', { enum: JOB_OFFER_OUTCOMES }),
    wonByOfferId: uuid('won_by_offer_id'),
    madeAt: at('made_at').notNull(),
    expiresAt: at('expires_at').notNull(),
    closedAt: at('closed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('job_offers_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('job_offers_contractor_fk', [t.businessId, t.contractorPartyId], [parties.businessId, parties.id]),
    within(
      'job_offers_version_fk',
      [t.businessId, t.quoteVersionId],
      [quoteVersions.businessId, quoteVersions.id],
    ),
    within('job_offers_booking_fk', [t.businessId, t.bookingId], [bookings.businessId, bookings.id]),
    within('job_offers_won_by_fk', [t.businessId, t.wonByOfferId], [t.businessId, t.id]),
    // One standing offer per handyman per job.
    uniqueIndex('job_offers_standing_key')
      .on(t.businessId, t.jobId, t.contractorPartyId)
      .where(sql`${t.status} = 'standing'`),
    index('job_offers_contractor_idx').on(t.businessId, t.contractorPartyId, t.madeAt),
    oneOf('job_offers_status_check', t.status, JOB_OFFER_STATUSES),
    oneOf('job_offers_outcome_check', t.outcome, JOB_OFFER_OUTCOMES),
    oneOf('job_offers_slot_check', t.slot, DIARY_SLOTS),
    check(
      'job_offers_price_check',
      sql`${t.pricePence} > 0 and ${t.payPence} >= 0 and ${t.handyPricePence} > 0`,
    ),
    check('job_offers_expiry_check', sql`${t.expiresAt} > ${t.madeAt}`),
    check('job_offers_extra_check', sql`char_length(${t.extra}) between 1 and 120`),
    // Standing has no outcome; closed has one and a time.
    check(
      'job_offers_closed_check',
      sql`(${t.status} = 'standing') = (${t.outcome} is null) and (${t.status} = 'standing') = (${t.closedAt} is null) and (${t.status} <> 'won' or ${t.outcome} = 'won') and (${t.status} <> 'lapsed' or ${t.outcome} = 'lapsed') and (${t.status} <> 'not_picked' or ${t.outcome} in ('sooner_date', 'price', 'rating'))`,
    ),
  ],
);

/**
 * Who has a paid job at Handy's price. The customer picked the day; payment books it to the handyman
 * whose diary holds it, or it goes up on the Feed for the first eligible handyman to claim. Giving it
 * back closes the row (`dropped`, with any bar it earned) and a new `open` one follows.
 */
export const jobClaims = pgTable(
  'job_claims',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    status: text('status', { enum: JOB_CLAIM_STATUSES }).notNull(),
    day: date('day').notNull(),
    slot: text('slot', { enum: DIARY_SLOTS }).notNull(),
    /** The work's minutes, as the customer booked it. */
    minutes: integer('minutes').notNull(),
    /** The checkout that pays for it; null on a repost after a drop. */
    checkoutId: uuid('checkout_id'),
    /** The way (tier) of the quote version the customer was sold, so a payment recovers the day's priced handyman. */
    soldTier: text('sold_tier'),
    /**
     * Her express request to start inside the cancellation period, kept on the claim once she says it
     * (an older page's tick at checkout, else her yes after paying). Null until then.
     */
    earlyStartRequest: jsonb('early_start_request').$type<EarlyStartRequest>(),
    /**
     * The last day Priority was sold for: a paid, unclaimed day moves only up to it. Null for any
     * booking that is not Priority with no day picked.
     */
    priorityThrough: date('priority_through'),
    /**
     * A flexible booking she picked no day for: the last day it is to be done by, with `day` the one
     * held for it until a handyman picks. Null on a booked day, a repost after a drop included.
     */
    flexThrough: date('flex_through'),
    /** The days she crossed out of a flexible booking: none of them is held or picked. */
    excludedDays: jsonb('excluded_days').$type<string[]>(),
    /** When a handyman picked a flexible job's day. */
    pickedAt: at('picked_at'),
    urgent: boolean('urgent').notNull().default(false),
    /** When it was paid for, or reposted to claim. Null while the customer is paying. */
    openedAt: at('opened_at'),
    contractorPartyId: uuid('contractor_party_id'),
    claimedAt: at('claimed_at'),
    bookingId: uuid('booking_id'),
    /**
     * The diary hold this press of book made for its own day. A later press replaces the job's hold, so
     * a payment owns the hold it finds only while this is still that hold.
     */
    holdBookingId: uuid('hold_booking_id'),
    /**
     * Set when payment booked him the job without his claiming it: until then he may hand it back
     * with no bar. Kept on the row so a later change to the setting leaves his time as he was told it.
     */
    handBackUntil: at('hand_back_until'),
    droppedAt: at('dropped_at'),
    /** A drop inside 48 hours of the job: he may not claim again until then. */
    barsUntil: at('bars_until'),
    closedAt: at('closed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('job_claims_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('job_claims_checkout_fk', [t.businessId, t.checkoutId], [checkouts.businessId, checkouts.id]),
    within('job_claims_contractor_fk', [t.businessId, t.contractorPartyId], [parties.businessId, parties.id]),
    within('job_claims_booking_fk', [t.businessId, t.bookingId], [bookings.businessId, bookings.id]),
    within('job_claims_hold_booking_fk', [t.businessId, t.holdBookingId], [bookings.businessId, bookings.id]),
    // A job is up to claim, or held from a claim, once at a time.
    uniqueIndex('job_claims_live_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.status} in ('awaiting_payment', 'open', 'claimed')`),
    index('job_claims_contractor_idx').on(t.businessId, t.contractorPartyId, t.barsUntil),
    oneOf('job_claims_status_check', t.status, JOB_CLAIM_STATUSES),
    oneOf('job_claims_slot_check', t.slot, DIARY_SLOTS),
    check('job_claims_minutes_check', sql`${t.minutes} > 0`),
    check(
      'job_claims_opened_check',
      sql`${t.status} = 'awaiting_payment' or ${t.status} = 'cancelled' or ${t.openedAt} is not null`,
    ),
    check(
      'job_claims_holder_check',
      sql`(${t.contractorPartyId} is null) = (${t.claimedAt} is null) and (${t.contractorPartyId} is null) = (${t.bookingId} is null) and (${t.status} not in ('claimed', 'dropped') or ${t.contractorPartyId} is not null)`,
    ),
    check(
      'job_claims_dropped_check',
      sql`(${t.status} = 'dropped') = (${t.droppedAt} is not null) and (${t.barsUntil} is null or ${t.droppedAt} is not null)`,
    ),
  ],
);

/**
 * A free time of a handyman's that starts soon, offered to a flexible booking's customer: asked, and
 * what became of it. The time is held in his diary while they decide (`hold_booking_id`), and
 * nothing of their booking changes unless they take it. A job is asked about once a UK day.
 */
export const gapOffers = pgTable(
  'gap_offers',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    claimId: uuid('claim_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    holdBookingId: uuid('hold_booking_id').notNull(),
    day: date('day').notNull(),
    slot: text('slot', { enum: DIARY_SLOTS }).notNull(),
    /** The UK day they were asked on. */
    askedDay: date('asked_day').notNull(),
    askedAt: at('asked_at').notNull(),
    /** The last moment a yes counts. */
    expiresAt: at('expires_at').notNull(),
    status: text('status', { enum: GAP_OFFER_STATUSES }).notNull(),
    closedAt: at('closed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('gap_offers_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('gap_offers_claim_fk', [t.businessId, t.claimId], [jobClaims.businessId, jobClaims.id]),
    within('gap_offers_contractor_fk', [t.businessId, t.contractorPartyId], [parties.businessId, parties.id]),
    within('gap_offers_hold_fk', [t.businessId, t.holdBookingId], [bookings.businessId, bookings.id]),
    // An ask that never reached them does not use up the day.
    uniqueIndex('gap_offers_once_a_day_key')
      .on(t.businessId, t.jobId, t.askedDay)
      .where(sql`${t.status} <> 'unsent'`),
    uniqueIndex('gap_offers_pending_key')
      .on(t.businessId, t.jobId)
      .where(sql`${t.status} = 'pending'`),
    oneOf('gap_offers_status_check', t.status, GAP_OFFER_STATUSES),
    oneOf('gap_offers_slot_check', t.slot, DIARY_SLOTS),
    check('gap_offers_closed_check', sql`(${t.status} = 'pending') = (${t.closedAt} is null)`),
  ],
);

/**
 * A handyman chosen for a WhatsApp alert about a job on the Feed (customer picks): a paid job to claim
 * (`subject_id` is the claim) or a job open for offers (`subject_id` is the job). One row per handyman
 * per alert, so a retry chooses nobody twice; `day` is the UK day it was chosen on, which the daily cap
 * on offers alerts counts. The words and the delivery are the outbound gate's turn.
 */
export const picksAlerts = pgTable(
  'picks_alerts',
  {
    id: id(),
    businessId: businessId(),
    jobId: uuid('job_id').notNull(),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    kind: text('kind', { enum: PICKS_ALERT_KINDS }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    day: date('day').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('picks_alerts_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'picks_alerts_contractor_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    uniqueIndex('picks_alerts_once_key').on(t.businessId, t.kind, t.subjectId, t.contractorPartyId),
    index('picks_alerts_daily_idx').on(t.businessId, t.contractorPartyId, t.day, t.kind),
    oneOf('picks_alerts_kind_check', t.kind, PICKS_ALERT_KINDS),
  ],
);

// ---------------------------------------------------------------- handymen: tax standing, agreements, payouts

/** A handyman's standing for tax: who he is on paperwork, his scheme status and his VAT status. */
export const contractorTaxProfiles = pgTable(
  'contractor_tax_profiles',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    legalName: text('legal_name').notNull(),
    /** Structured: line1, line2, town, postcode. */
    address: jsonb('address').$type<PostalAddress>().notNull(),
    /** His Unique Taxpayer Reference; the monthly statement must show it. */
    utr: text('utr'),
    cisStatus: text('cis_status', { enum: CIS_STATUSES }).notNull().default('unverified'),
    /** The number HMRC gave when he was verified. */
    cisVerificationReference: text('cis_verification_reference'),
    cisVerifiedAt: at('cis_verified_at'),
    vatRegistered: boolean('vat_registered').notNull().default(false),
    vatNumber: text('vat_number'),
    updatedBy: text('updated_by').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('contractor_tax_profiles_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('contractor_tax_profiles_party_key').on(t.businessId, t.partyId),
    oneOf('contractor_tax_profiles_cis_status_check', t.cisStatus, CIS_STATUSES),
    isActor('contractor_tax_profiles_updated_by_check', t.updatedBy),
    check('contractor_tax_profiles_vat_check', sql`${t.vatRegistered} = (${t.vatNumber} is not null)`),
    // Only a verification on record takes a handyman off the 30% rate.
    check(
      'contractor_tax_profiles_verified_check',
      sql`${t.cisStatus} = 'unverified' or (${t.cisVerificationReference} is not null and ${t.cisVerifiedAt} is not null)`,
    ),
  ],
);

/**
 * A VAT-registered handyman's agreement that the business raises his invoices for him. No self-billed
 * invoice is issued without one in force. `endsOn` null is "for the life of the contract".
 */
export const selfBillingAgreements = pgTable(
  'self_billing_agreements',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on'),
    /** When the agreement is next due a review: about every twelve months. */
    reviewDueOn: date('review_due_on').notNull(),
    agreedAt: at('agreed_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('self_billing_agreements_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    // A handyman has one open-ended agreement at a time.
    uniqueIndex('self_billing_agreements_live_key')
      .on(t.businessId, t.partyId)
      .where(sql`${t.endsOn} is null`),
    check(
      'self_billing_agreements_dates_check',
      sql`${t.reviewDueOn} > ${t.startsOn} and (${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn})`,
    ),
  ],
);

/** A handyman's acceptance of one version of the contractor agreement, with the clauses that version carried. */
export const contractorAgreements = pgTable(
  'contractor_agreements',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    version: integer('version').notNull(),
    clauses: text('clauses').array().notNull(),
    acceptedAt: at('accepted_at').notNull(),
    reviewDueOn: date('review_due_on').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('contractor_agreements_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('contractor_agreements_version_key').on(t.businessId, t.partyId, t.version),
    check('contractor_agreements_version_check', sql`${t.version} >= 1`),
    check('contractor_agreements_clauses_check', sql`cardinality(${t.clauses}) >= 1`),
  ],
);

/**
 * What a handyman is paid for a job, with everything his paperwork is built from: the per-job
 * statement (or self-billed invoice), the monthly scheme statement, the year summary and the
 * threshold watch. The tax facts are a snapshot of the day it was approved.
 */
/**
 * One weekly payout run (PRD requirement 25): every approved payout goes to the bank through the
 * one `sendPayout` seam, and what the bank confirmed is reconciled against what the ledger posted.
 * One run per week; a run interrupted mid-way is resumed, not repeated.
 */
export const payoutRuns = pgTable(
  'payout_runs',
  {
    id: id(),
    businessId: businessId(),
    provider: text('provider', { enum: BANK_PAYOUT_PROVIDERS }).notNull(),
    /** The UK date the week ends on: the run's own name. */
    weekEndingOn: date('week_ending_on').notNull(),
    startedAt: at('started_at').notNull(),
    finishedAt: at('finished_at'),
    status: text('status', { enum: PAYOUT_RUN_STATUSES }).notNull().default('running'),
    payoutsSent: integer('payouts_sent').notNull().default(0),
    payoutsFailed: integer('payouts_failed').notNull().default(0),
    /** What the bank confirmed it sent, and what the ledger posted for the same payouts. Equal on a reconciled run. */
    sentPence: integer('sent_pence').notNull().default(0),
    postedPence: integer('posted_pence').notNull().default(0),
    startedBy: text('started_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('payout_runs_week_key').on(t.businessId, t.weekEndingOn),
    oneOf('payout_runs_provider_check', t.provider, BANK_PAYOUT_PROVIDERS),
    oneOf('payout_runs_status_check', t.status, PAYOUT_RUN_STATUSES),
    isActor('payout_runs_started_by_check', t.startedBy),
    notNegative('payout_runs_counts_check', t.payoutsSent, t.payoutsFailed, t.sentPence, t.postedPence),
    check('payout_runs_finished_check', sql`(${t.status} = 'running') = (${t.finishedAt} is null)`),
  ],
);

export const payouts = pgTable(
  'payouts',
  {
    id: id(),
    businessId: businessId(),
    /** What is paid for: a job, or a home visit, which is not a job. Exactly one of the two. */
    jobId: uuid('job_id'),
    homeVisitId: uuid('home_visit_id'),
    contractorPartyId: uuid('contractor_party_id').notNull(),
    /** The number on his statement or self-billed invoice: one unbroken sequence per business. */
    statementNumber: integer('statement_number').notNull(),
    labourPence: pence('labour_pence'),
    /** Materials he paid for himself, repaid at cost. */
    materialsPence: pence('materials_pence'),
    cisInScope: boolean('cis_in_scope').notNull(),
    cisStatus: text('cis_status', { enum: CIS_STATUSES }).notNull(),
    cisDeductionBps: integer('cis_deduction_bps').notNull(),
    cisDeductionPence: pence('cis_deduction_pence'),
    /** The statement is a self-billed VAT invoice: he and the business are VAT registered and he has agreed to it. */
    selfBilled: boolean('self_billed').notNull(),
    /** VAT he charges the business, paid to him with the rest. */
    vatPence: pence('vat_pence'),
    /** The construction reverse charge applies: he charges no VAT and the business accounts for it. */
    reverseCharge: boolean('reverse_charge').notNull(),
    reverseChargeVatPence: pence('reverse_charge_vat_pence'),
    netPence: pence('net_pence'),
    /** The standard VAT rate his VAT was worked at. */
    vatRateBps: integer('vat_rate_bps').notNull(),
    /** The business and the handyman as his documents name them, as they stood on the day it was approved. */
    issuer: jsonb('issuer').$type<DocumentIssuer>().notNull(),
    subcontractor: jsonb('subcontractor').$type<DocumentSubcontractor>().notNull(),
    signedOffAt: at('signed_off_at').notNull(),
    dueEntryId: uuid('due_entry_id').notNull(),
    status: text('status', { enum: PAYOUT_STATUSES }).notNull().default('due'),
    paidAt: at('paid_at'),
    /** The UK date it was paid: which tax month and tax year it falls in. */
    paidOn: date('paid_on'),
    paidEntryId: uuid('paid_entry_id'),
    provider: text('provider'),
    providerReference: text('provider_reference'),
    /** The weekly run that last tried to send it. Null until a run picks it up, and on a manual transfer. */
    runId: uuid('run_id'),
    /** How many runs have asked the bank for it. Each asks with its own idempotency key. */
    sendAttempts: integer('send_attempts').notNull().default(0),
    /** The bank's word for its last refusal. Null unless the last attempt failed. */
    lastFailure: text('last_failure'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('payouts_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('payouts_home_visit_fk', [t.businessId, t.homeVisitId], [homeVisits.businessId, homeVisits.id]),
    check('payouts_about_check', sql`(${t.jobId} is null) <> (${t.homeVisitId} is null)`),
    within('payouts_run_fk', [t.businessId, t.runId], [payoutRuns.businessId, payoutRuns.id]),
    within(
      'payouts_contractor_party_fk',
      [t.businessId, t.contractorPartyId],
      [parties.businessId, parties.id],
    ),
    within(
      'payouts_due_entry_fk',
      [t.businessId, t.dueEntryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    within(
      'payouts_paid_entry_fk',
      [t.businessId, t.paidEntryId],
      [ledgerEntries.businessId, ledgerEntries.id],
    ),
    unique('payouts_statement_number_key').on(t.businessId, t.statementNumber),
    // One payout per handyman per job, after sign-off.
    unique('payouts_job_contractor_key').on(t.businessId, t.jobId, t.contractorPartyId),
    // A visit has one handyman, the one who finished it, and is paid for once.
    unique('payouts_home_visit_key').on(t.businessId, t.homeVisitId),
    index('payouts_contractor_idx').on(t.businessId, t.contractorPartyId, t.paidOn),
    oneOf('payouts_cis_status_check', t.cisStatus, CIS_STATUSES),
    oneOf('payouts_status_check', t.status, PAYOUT_STATUSES),
    notNegative(
      'payouts_amounts_check',
      t.labourPence,
      t.materialsPence,
      t.cisDeductionBps,
      t.cisDeductionPence,
      t.vatPence,
      t.reverseChargeVatPence,
      t.netPence,
      t.vatRateBps,
    ),
    // The scheme deduction comes out of labour, never materials, and only on a job within the scheme.
    check(
      'payouts_deduction_check',
      sql`${t.cisDeductionPence} <= ${t.labourPence} and (${t.cisInScope} or ${t.cisDeductionPence} = 0)`,
    ),
    check(
      'payouts_net_check',
      sql`${t.netPence} = ${t.labourPence} + ${t.materialsPence} + ${t.vatPence} - ${t.cisDeductionPence}`,
    ),
    check(
      'payouts_vat_check',
      sql`(not ${t.reverseCharge} or (${t.selfBilled} and ${t.vatPence} = 0)) and (${t.reverseCharge} or ${t.reverseChargeVatPence} = 0)`,
    ),
    check(
      'payouts_paid_check',
      sql`(${t.status} = 'paid') = (${t.paidAt} is not null) and (${t.paidAt} is null) = (${t.paidOn} is null) and (${t.paidAt} is null) = (${t.paidEntryId} is null)`,
    ),
    check('payouts_statement_number_check', sql`${t.statementNumber} >= 1`),
    // A payout the bank has been asked for, or refused, names the run that asked.
    check(
      'payouts_run_check',
      sql`(${t.status} not in ('sending', 'failed') or ${t.runId} is not null) and ${t.sendAttempts} >= 0 and (${t.status} = 'failed') = (${t.lastFailure} is not null)`,
    ),
  ],
);

/**
 * The handyman as the bank knows him: the provider's own reference for him as a counterparty, so a
 * payout can be sent to him without this system holding his account number. One open row per
 * provider; ending one and recording another is how a changed account is handled.
 */
export const payoutRecipients = pgTable(
  'payout_recipients',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    provider: text('provider', { enum: BANK_PAYOUT_PROVIDERS }).notNull(),
    recipientReference: text('recipient_reference').notNull(),
    setBy: text('set_by').notNull(),
    createdAt: createdAt(),
    endedAt: at('ended_at'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('payout_recipients_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    uniqueIndex('payout_recipients_live_key')
      .on(t.businessId, t.partyId, t.provider)
      .where(sql`${t.endedAt} is null`),
    oneOf('payout_recipients_provider_check', t.provider, BANK_PAYOUT_PROVIDERS),
    isActor('payout_recipients_set_by_check', t.setBy),
    check('payout_recipients_reference_check', sql`length(${t.recipientReference}) > 0`),
  ],
);

/**
 * The verification record (PRD requirement 24): HMRC's answer each time a handyman was verified
 * under the Construction Industry Scheme. Append-only history; the tax profile holds his current
 * standing. No payout is approved for a handyman without one.
 */
export const cisVerifications = pgTable(
  'cis_verifications',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    utr: text('utr').notNull(),
    cisStatus: text('cis_status', { enum: CIS_STATUSES }).notNull(),
    /** The deduction rate HMRC's answer sets: 3000, 2000 or 0. */
    rateBps: integer('rate_bps').notNull(),
    /** HMRC's verification number; one ending in letters marks a handyman it could not match. */
    verificationReference: text('verification_reference').notNull(),
    verifiedOn: date('verified_on').notNull(),
    source: text('source', { enum: CIS_VERIFICATION_SOURCES }).notNull(),
    recordedBy: text('recorded_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('cis_verifications_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    index('cis_verifications_party_idx').on(t.businessId, t.partyId, t.verifiedOn),
    oneOf('cis_verifications_status_check', t.cisStatus, CIS_STATUSES),
    oneOf('cis_verifications_source_check', t.source, CIS_VERIFICATION_SOURCES),
    isActor('cis_verifications_recorded_by_check', t.recordedBy),
    check('cis_verifications_utr_check', sql`${t.utr} ~ '^[0-9]{10}$'`),
    check('cis_verifications_reference_check', sql`length(${t.verificationReference}) > 0`),
    // The rate is HMRC's answer, never a choice: it follows the status.
    check(
      'cis_verifications_rate_check',
      sql`(${t.cisStatus} = 'unverified' and ${t.rateBps} = 3000) or (${t.cisStatus} = 'registered_net' and ${t.rateBps} = 2000) or (${t.cisStatus} = 'registered_gross' and ${t.rateBps} = 0)`,
    ),
  ],
);

/**
 * A payment and deduction statement issued to a handyman for a tax month (the 6th to the 5th),
 * due by the 19th: fourteen days after the month ends (CIS 340 para 3.15). The document is kept
 * as it was issued, so it says the same thing when read again.
 */
export const cisStatements = pgTable(
  'cis_statements',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    version: integer('version').notNull().default(1),
    taxMonthStartsOn: date('tax_month_starts_on').notNull(),
    taxMonthEndsOn: date('tax_month_ends_on').notNull(),
    dueOn: date('due_on').notNull(),
    issuedAt: at('issued_at').notNull(),
    grossPence: pence('gross_pence'),
    materialsPence: pence('materials_pence'),
    deductedPence: pence('deducted_pence'),
    payablePence: pence('payable_pence'),
    payments: integer('payments').notNull(),
    document: jsonb('document').$type<MonthlyCisStatementDocument>().notNull(),
    /** The statement as the words he reads. */
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('cis_statements_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('cis_statements_month_key').on(t.businessId, t.partyId, t.taxMonthStartsOn, t.version),
    notNegative(
      'cis_statements_amounts_check',
      t.grossPence,
      t.materialsPence,
      t.deductedPence,
      t.payablePence,
      t.payments,
    ),
    check('cis_statements_version_check', sql`${t.version} > 0`),
    check('cis_statements_payable_check', sql`${t.payablePence} = ${t.grossPence} - ${t.deductedPence}`),
    check('cis_statements_due_check', sql`${t.dueOn} = ${t.taxMonthEndsOn} + 14`),
    check('cis_statements_issued_check', sql`${t.issuedAt} is not null`),
  ],
);

// ---------------------------------------------------------------- Ben's exceptions

/**
 * A number or email address tagged as spam, by the desk or by Ben. While a row is `tagged` or
 * `checked` nothing of theirs is answered. An `untagged` row stays, so the desk never tags that
 * address again over Ben's word.
 */
export const spamTags = pgTable(
  'spam_tags',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    /** Canonical, as `supplierAddress` writes it: E.164 or a lower-case email. */
    address: text('address').notNull(),
    /** The message or call that was read as spam. */
    turnId: uuid('turn_id'),
    taggedBy: text('tagged_by').notNull(),
    /** The router's confidence in per cent; null where Ben tagged it. */
    confidence: integer('confidence'),
    status: text('status', { enum: SPAM_TAG_STATUSES }).notNull(),
    taggedAt: at('tagged_at').notNull(),
    /** Who last checked or unticked it, and when. */
    checkedBy: text('checked_by'),
    checkedAt: at('checked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('spam_tags_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('spam_tags_turn_fk', [t.businessId, t.turnId], [turns.businessId, turns.id]),
    unique('spam_tags_address_key').on(t.businessId, t.address),
    oneOf('spam_tags_status_check', t.status, SPAM_TAG_STATUSES),
    check('spam_tags_confidence_check', sql`${t.confidence} between 0 and 100`),
  ],
);

/**
 * One night's counts over the desk's real chats for one UTC day (@handy-os/orchestration,
 * `recordDeskScore`). Numbers only: no message, name or id of a customer is kept, so erasure has
 * nothing to reach and retention does not apply.
 */
export const deskScoreDays = pgTable(
  'desk_score_days',
  {
    id: id(),
    businessId: businessId(),
    /** The UTC day counted, `YYYY-MM-DD`. */
    day: text('day').notNull(),
    /** `DeskScoreCounts` (@handy-os/contracts): one number per count. */
    counts: jsonb('counts').$type<Record<string, number>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('desk_score_days_day_key').on(t.businessId, t.day),
    check('desk_score_days_day_check', sql`${t.day} ~ '^\\d{4}-\\d{2}-\\d{2}$'`),
  ],
);

/**
 * One chat drawn for Ben to mark good or not good in a month (@handy-os/orchestration, `drawChatMarks`):
 * 30 a month, to check the model judge. Holds the chat's id and two verdicts, never its words.
 */
export const deskChatMarks = pgTable(
  'desk_chat_marks',
  {
    id: id(),
    businessId: businessId(),
    /** The month drawn for, `YYYY-MM`. */
    month: text('month').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    /** Ben's verdict and who gave it. Both null until he marks it. */
    mark: text('mark', { enum: ['good', 'not_good'] }),
    markedBy: text('marked_by'),
    markedAt: at('marked_at'),
    /** The judge's verdict on the same chat. Null until one is stored. */
    judge: text('judge', { enum: ['good', 'not_good'] }),
    judgedAt: at('judged_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'desk_chat_marks_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    unique('desk_chat_marks_chat_key').on(t.businessId, t.month, t.conversationId),
    check('desk_chat_marks_month_check', sql`${t.month} ~ '^\\d{4}-\\d{2}$'`),
    oneOf('desk_chat_marks_mark_check', t.mark, ['good', 'not_good']),
    oneOf('desk_chat_marks_judge_check', t.judge, ['good', 'not_good']),
    isActor('desk_chat_marks_marked_by_check', t.markedBy),
    check('desk_chat_marks_marked_check', sql`(${t.mark} is null) = (${t.markedAt} is null)`),
  ],
);

/**
 * One thing that needs a person (@handy-os/desk, `raiseException`). Open rows are Ben's queue,
 * ranked by urgency and then by age. Resolving closes the row; the same public key may be raised
 * again afterwards. A refund Ben chooses to give that takes a job past £250 has assignee `founder`:
 * Ben sees it and does not decide it. A refund the Handy Guarantee owes is his at any amount.
 */
export const exceptions = pgTable(
  'exceptions',
  {
    id: id(),
    businessId: businessId(),
    /** The job it is about. Null before there is one: then it is about `conversation_id`. */
    jobId: uuid('job_id'),
    /** The customer's conversation, for a card raised before there is a job (an enquiry's failed message or call). */
    conversationId: uuid('conversation_id'),
    /** The home visit it is about, for a visit's payout: a visit is not a job. */
    homeVisitId: uuid('home_visit_id'),
    /** The kept Google review a complaints-seat card is about; its words are in that row. */
    googleReviewId: uuid('google_review_id'),
    kind: text('kind', { enum: EXCEPTION_KINDS }).notNull(),
    /** A word (`offers_ran_out`), never a sentence someone wrote. */
    reason: text('reason').notNull(),
    /** How much is at stake, 0 to 100. The queue ranks on this, then on `raised_at`. */
    urgency: integer('urgency').notNull(),
    /** Ids and numbers the card needs. No person's words, no customer price. */
    context: jsonb('context').$type<Record<string, unknown>>().notNull(),
    /** Stable while it is open: `unassigned:<job id>`, and the same shape for every kind. */
    publicKey: text('public_key').notNull(),
    raisedAt: at('raised_at').notNull(),
    raisedBy: text('raised_by').notNull(),
    assignee: text('assignee', { enum: EXCEPTION_ASSIGNEES }).notNull().default('desk'),
    resolvedAt: at('resolved_at'),
    resolvedBy: text('resolved_by'),
    resolution: text('resolution', { enum: EXCEPTION_RESOLUTIONS }),
    /** What the person who closed it wrote about how. A person's words: never in an event. */
    resolutionNote: text('resolution_note'),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('exceptions_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('exceptions_home_visit_fk', [t.businessId, t.homeVisitId], [homeVisits.businessId, homeVisits.id]),
    within(
      'exceptions_google_review_fk',
      [t.businessId, t.googleReviewId],
      [googleReviews.businessId, googleReviews.id],
    ),
    within(
      'exceptions_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    check(
      'exceptions_about_check',
      sql`${t.jobId} is not null or ${t.conversationId} is not null or ${t.homeVisitId} is not null or ${t.googleReviewId} is not null`,
    ),
    // One open exception per public key. A resolved one leaves the key free to be raised again.
    uniqueIndex('exceptions_open_key')
      .on(t.businessId, t.publicKey)
      .where(sql`${t.resolvedAt} is null`),
    index('exceptions_open_idx')
      .on(t.businessId, t.urgency, t.raisedAt)
      .where(sql`${t.resolvedAt} is null`),
    oneOf('exceptions_kind_check', t.kind, EXCEPTION_KINDS),
    oneOf('exceptions_assignee_check', t.assignee, EXCEPTION_ASSIGNEES),
    oneOf('exceptions_resolution_check', t.resolution, EXCEPTION_RESOLUTIONS),
    check('exceptions_reason_check', sql`${t.reason} ~ ${sql.raw("'^[a-z][a-z0-9_]*$'")}`),
    check('exceptions_urgency_check', sql`${t.urgency} between 0 and 100`),
    check('exceptions_public_key_check', sql`length(${t.publicKey}) > 0`),
    isActor('exceptions_raised_by_check', t.raisedBy),
    isActor('exceptions_resolved_by_check', t.resolvedBy),
    check(
      'exceptions_resolved_check',
      sql`(${t.resolvedAt} is null) = (${t.resolvedBy} is null) and (${t.resolvedAt} is null) = (${t.resolution} is null)`,
    ),
  ],
);

/**
 * A promise or duty somebody must keep (@handy-os/orchestration, `openCommitment`): who holds it now,
 * the role accountable for it, when it is due, what happens next, and the evidence that closed it.
 * The fields are those of `ScreenObligation`. A card of Ben's queue has one (`source_key` names it),
 * so the queue and the commitments are one list, not two. `holder` speaks the job owners' vocabulary;
 * a person who took it is `holder_party_id`. `original_due_at` never moves: a later `due_at` shows
 * a promise that slipped. Only orchestration writes it.
 */
export const commitments = pgTable(
  'commitments',
  {
    id: id(),
    businessId: businessId(),
    kind: text('kind', { enum: COMMITMENT_KINDS }).notNull(),
    /** What it was opened from, stable: `card:<exception id>`. One commitment per source. */
    sourceKey: text('source_key').notNull(),
    /** One booked callback and every card that replaces it after a miss are one promise: `callback:<first card id>`. Null for any other kind. */
    callbackKey: text('callback_key'),
    jobId: uuid('job_id'),
    conversationId: uuid('conversation_id'),
    homeVisitId: uuid('home_visit_id'),
    accountableRole: text('accountable_role', { enum: ROLES }).notNull(),
    holder: text('holder', { enum: JOB_OWNERS }).notNull(),
    holderPartyId: uuid('holder_party_id'),
    originalDueAt: at('original_due_at').notNull(),
    dueAt: at('due_at').notNull(),
    /** Whether `due_at` was promised (`agreed`) or is only the desk's own `review_target`. */
    dueBasis: text('due_basis', { enum: COMMITMENT_DUE_BASES }).notNull(),
    nextActionId: text('next_action_id', { enum: COMMITMENT_NEXT_ACTION_IDS }).notNull(),
    /** What closed it: a named record such as `card:resolved:approved`. Null while it is open. */
    closingEvidence: text('closing_evidence'),
    acknowledgement: text('acknowledgement', { enum: COMMITMENT_ACKNOWLEDGEMENTS }).notNull().default('none'),
    acknowledgedBy: text('acknowledged_by'),
    acknowledgedAt: at('acknowledged_at'),
    state: text('state', { enum: COMMITMENT_STATES }).notNull().default('open'),
    openedBy: text('opened_by').notNull(),
    openedAt: at('opened_at').notNull(),
    closedAt: at('closed_at'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('commitments_source_key').on(t.businessId, t.sourceKey),
    unique('commitments_callback_key').on(t.businessId, t.callbackKey),
    check('commitments_callback_key_check', sql`(${t.kind} = 'callback') = (${t.callbackKey} is not null)`),
    within('commitments_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within(
      'commitments_conversation_fk',
      [t.businessId, t.conversationId],
      [conversations.businessId, conversations.id],
    ),
    within(
      'commitments_home_visit_fk',
      [t.businessId, t.homeVisitId],
      [homeVisits.businessId, homeVisits.id],
    ),
    within('commitments_holder_party_fk', [t.businessId, t.holderPartyId], [parties.businessId, parties.id]),
    index('commitments_open_idx')
      .on(t.businessId, t.dueAt)
      .where(sql`${t.state} <> 'closed'`),
    oneOf('commitments_kind_check', t.kind, COMMITMENT_KINDS),
    oneOf('commitments_role_check', t.accountableRole, ROLES),
    oneOf('commitments_holder_check', t.holder, JOB_OWNERS),
    oneOf('commitments_due_basis_check', t.dueBasis, COMMITMENT_DUE_BASES),
    oneOf('commitments_next_action_check', t.nextActionId, COMMITMENT_NEXT_ACTION_IDS),
    oneOf('commitments_ack_check', t.acknowledgement, COMMITMENT_ACKNOWLEDGEMENTS),
    oneOf('commitments_state_check', t.state, COMMITMENT_STATES),
    check(
      'commitments_about_check',
      sql`${t.jobId} is not null or ${t.conversationId} is not null or ${t.homeVisitId} is not null`,
    ),
    // The source and the evidence are record references, as the events carry them; a blank is no evidence.
    check(
      'commitments_source_check',
      sql`${t.sourceKey} ~ ${sql.raw(`'${COMMITMENT_SOURCE_PATTERN.source}'`)}`,
    ),
    check(
      'commitments_evidence_check',
      sql`${t.closingEvidence} is null or ${t.closingEvidence} ~ ${sql.raw(`'${COMMITMENT_EVIDENCE_PATTERN.source}'`)}`,
    ),
    // A commitment closed has its evidence and its time; one open has neither.
    check(
      'commitments_closed_check',
      sql`(${t.state} = 'closed') = (${t.closingEvidence} is not null) and (${t.state} = 'closed') = (${t.closedAt} is not null)`,
    ),
    check(
      'commitments_ack_by_check',
      sql`(${t.acknowledgement} = 'acknowledged') = (${t.acknowledgedBy} is not null and ${t.acknowledgedAt} is not null)`,
    ),
    isActor('commitments_opened_by_check', t.openedBy),
    isActor('commitments_acknowledged_by_check', t.acknowledgedBy),
  ],
);

/**
 * One outside effect, a message, a charge or a refund, recorded before it is sent (`recordEffect`,
 * packages/db/src/effect-intents.ts, its only writer). `effect_key` is the same however often the effect is
 * retried, so a second claim of it finds the first. `submissions` counts the times the provider was asked;
 * it is never more than 1. A state of `submitted_unknown` is a held effect: nobody asks the provider
 * again, and a receipt settles it. `receipts` keeps a provider's receipt that contradicted the outcome.
 */
export const effectIntents = pgTable(
  'effect_intents',
  {
    id: id(),
    businessId: businessId(),
    effectKey: text('effect_key').notNull(),
    kind: text('kind', { enum: EFFECT_KINDS }).notNull(),
    /** What the effect is for, in the owner's words: a sender, `night_visit_charge`, `guarantee_refund`. */
    operation: text('operation').notNull(),
    /** The record it is about, named by its kind and id: `turn:<id>`, `checkout:<id>`, `exception:<id>`. */
    subjectRef: text('subject_ref').notNull(),
    amountPence: integer('amount_pence'),
    /** Who it is for: the payer of a charge or refund, the person a message goes to. */
    destinationPartyId: uuid('destination_party_id'),
    provider: text('provider').notNull(),
    state: text('state', { enum: EFFECT_STATES }).notNull().default('intent'),
    submissions: integer('submissions').notNull().default(0),
    providerReference: text('provider_reference'),
    localReceipt: text('local_receipt'),
    /** When the provider says it took or gave the money; null until a charge or refund has settled. */
    providerSettledAt: at('provider_settled_at'),
    receipts: jsonb('receipts').$type<Record<string, unknown>[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    unique('effect_intents_key').on(t.businessId, t.effectKey),
    within(
      'effect_intents_destination_fk',
      [t.businessId, t.destinationPartyId],
      [parties.businessId, parties.id],
    ),
    index('effect_intents_held_idx')
      .on(t.businessId, t.updatedAt)
      .where(sql`${t.state} in ('submitting', 'submitted_unknown')`),
    oneOf('effect_intents_kind_check', t.kind, EFFECT_KINDS),
    oneOf('effect_intents_state_check', t.state, EFFECT_STATES),
    check('effect_intents_key_check', sql`btrim(${t.effectKey}) <> ''`),
    check('effect_intents_once_check', sql`${t.submissions} between 0 and 1`),
    check(
      'effect_intents_amount_check',
      sql`(${t.kind} = 'message') = (${t.amountPence} is null) and (${t.amountPence} is null or ${t.amountPence} > 0)`,
    ),
    check('effect_intents_state_submissions_check', sql`(${t.state} = 'intent') = (${t.submissions} = 0)`),
  ],
);

/**
 * A scoped grant: one holder may do named operations on named records for a window (`grantScoped`,
 * packages/identity/src/grants.ts, its only writer). Never a role: `can` reads a scoped request from
 * these rows alone. A revoked grant stays as history, one version higher.
 */
export const accessGrants = pgTable(
  'access_grants',
  {
    id: id(),
    businessId: businessId(),
    holderPartyId: uuid('holder_party_id').notNull(),
    /** The ids of the records it covers; never empty, never a wildcard. */
    subjects: jsonb('subjects').$type<string[]>().notNull(),
    operations: jsonb('operations').$type<string[]>().notNull(),
    version: integer('version').notNull().default(1),
    validFrom: at('valid_from').notNull(),
    /** Null for a grant that holds until it is revoked. */
    validUntil: at('valid_until'),
    /** Words that say what the grant is for. Read by people; `can` does not interpret them. */
    scope: text('scope'),
    grantedBy: text('granted_by').notNull(),
    revokedAt: at('revoked_at'),
    revokedBy: text('revoked_by'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('access_grants_holder_fk', [t.businessId, t.holderPartyId], [parties.businessId, parties.id]),
    index('access_grants_holder_idx').on(t.businessId, t.holderPartyId),
    isActor('access_grants_granted_by_check', t.grantedBy),
    isActor('access_grants_revoked_by_check', t.revokedBy),
    check(
      'access_grants_shape_check',
      sql`jsonb_typeof(${t.subjects}) = 'array' and jsonb_array_length(${t.subjects}) >= 1 and jsonb_typeof(${t.operations}) = 'array' and jsonb_array_length(${t.operations}) >= 1 and ${t.version} >= 1`,
    ),
    check(
      'access_grants_window_check',
      sql`(${t.validUntil} is null or ${t.validUntil} > ${t.validFrom}) and (${t.revokedAt} is null) = (${t.revokedBy} is null)`,
    ),
  ],
);

// ---------------------------------------------------------------- the decision log's words

/**
 * The one-line rationale of an agent decision (@handy-os/desk, `recordAgentDecision`). The id is the
 * decision's: its `agent.decided` event names it as `decisionId`. A model wrote it about a case, so it
 * may name the person or repeat what they said; that is why it is a row and not part of the event,
 * and erasure empties it (@handy-os/compliance).
 */
export const decisionRationales = pgTable(
  'decision_rationales',
  {
    id: id(),
    businessId: businessId(),
    /** The case the decision was about, the same as its event's subject. */
    caseFileId: uuid('case_file_id'),
    turnId: uuid('turn_id'),
    /** The growth draft the founder's verdict was about, in place of a case or a turn. */
    growthDraftId: uuid('growth_draft_id'),
    /** One line. Empty once redacted. */
    rationale: text('rationale').notNull(),
    /** Set when the words were removed under erasure. */
    redactedAt: at('redacted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within(
      'decision_rationales_case_file_fk',
      [t.businessId, t.caseFileId],
      [caseFiles.businessId, caseFiles.id],
    ),
    within('decision_rationales_turn_fk', [t.businessId, t.turnId], [turns.businessId, turns.id]),
    within(
      'decision_rationales_growth_draft_fk',
      [t.businessId, t.growthDraftId],
      [growthDrafts.businessId, growthDrafts.id],
    ),
    check(
      'decision_rationales_subject_check',
      sql`(${t.caseFileId} is not null)::int + (${t.turnId} is not null)::int + (${t.growthDraftId} is not null)::int = 1`,
    ),
    index('decision_rationales_turn_idx').on(t.businessId, t.turnId),
    index('decision_rationales_case_file_idx').on(t.businessId, t.caseFileId),
    check(
      'decision_rationales_rationale_check',
      sql`case when ${t.redactedAt} is null then length(${t.rationale}) between 1 and 300 and ${t.rationale} !~ ${sql.raw("'[\\n\\r]'")} else ${t.rationale} = '' end`,
    ),
  ],
);

/**
 * A page or an offer the Handy agent drafted for the founder's yes (HAO-1300). `fields` is the
 * draft in the closed shape of its kind and `reason` the figures that chose it with the job ids
 * behind each, both checked in @handy-os/contracts on every save. A waiting draft lapses at
 * `lapsesAt`; at most three wait at once. The founder's reason for a verdict is in the decision
 * record's erasable `decision_rationales` row, once. `originalFields` is what the agent wrote, kept when
 * the founder changed it before approving.
 */
export const growthDrafts = pgTable(
  'growth_drafts',
  {
    id: id(),
    businessId: businessId(),
    kind: text('kind', { enum: GROWTH_DRAFT_KINDS }).notNull(),
    fields: jsonb('fields').notNull(),
    originalFields: jsonb('original_fields'),
    /** The founder's unsaved words behind the newest preview link: `{ hash, fields, expiresAt }`, used until `expiresAt`. */
    previewEdit: jsonb('preview_edit'),
    reason: jsonb('reason').notNull(),
    state: text('state', { enum: GROWTH_DRAFT_STATES }).notNull().default('waiting'),
    decidedBy: text('decided_by'),
    decidedAt: at('decided_at'),
    createdAt: createdAt(),
    lapsesAt: at('lapses_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('growth_drafts_kind_check', t.kind, GROWTH_DRAFT_KINDS),
    oneOf('growth_drafts_state_check', t.state, GROWTH_DRAFT_STATES),
    isActor('growth_drafts_decided_by_check', t.decidedBy),
    check('growth_drafts_lapse_check', sql`${t.lapsesAt} > ${t.createdAt}`),
    check('growth_drafts_decided_check', sql`(${t.state} = 'waiting') = (${t.decidedAt} is null)`),
    check('growth_drafts_original_check', sql`(${t.state} = 'changed') = (${t.originalFields} is not null)`),
    index('growth_drafts_state_idx').on(t.businessId, t.state, t.createdAt),
  ],
);

/**
 * A Google review of the business's own profile that had no answer when it was read (HAO-2130, part
 * review-drafts): its id at Google, stars, date, the reviewer's display name and words, and where its reply
 * went. The name, the words and the seat's draft are personal data: they are deleted, with the reply's words
 * on the growth draft, a retention period after the reply posts or is declined (`closed_at`), and the row
 * stays as ids and state. A 4 or 5 star review's reply is a `growth_drafts` row of kind `review_reply`; a 1 to
 * 3 star review's is `reply` here, on a card of the complaints seat that names this row.
 */
export const googleReviews = pgTable(
  'google_reviews',
  {
    id: id(),
    businessId: businessId(),
    /** Google's id for the review, which a second read of it does not repeat. */
    reviewKey: text('review_key').notNull(),
    stars: integer('stars').notNull(),
    reviewedOn: date('reviewed_on').notNull(),
    reviewerName: text('reviewer_name'),
    words: text('words'),
    state: text('state', { enum: GOOGLE_REVIEW_STATES }).notNull().default('new'),
    growthDraftId: uuid('growth_draft_id'),
    /** The drafted reply of a review that went to the complaints seat. */
    reply: text('reply'),
    /** When the reply posted or was declined, or the review was answered elsewhere; starts the retention period. */
    closedAt: at('closed_at'),
    redactedAt: at('redacted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('google_reviews_state_check', t.state, GOOGLE_REVIEW_STATES),
    check('google_reviews_stars_check', sql`${t.stars} between 1 and 5`),
    check(
      'google_reviews_closed_check',
      sql`(${t.state} in ('posted', 'declined', 'answered')) = (${t.closedAt} is not null)`,
    ),
    check(
      'google_reviews_redacted_check',
      sql`${t.redactedAt} is null or (${t.closedAt} is not null and ${t.reviewerName} is null and ${t.words} is null and ${t.reply} is null)`,
    ),
    within(
      'google_reviews_growth_draft_fk',
      [t.businessId, t.growthDraftId],
      [growthDrafts.businessId, growthDrafts.id],
    ),
    uniqueIndex('google_reviews_key_idx').on(t.businessId, t.reviewKey),
    index('google_reviews_state_idx').on(t.businessId, t.state),
  ],
);

/**
 * A page the founder approved, drawn by the web service with the website's renderer (HAO-1300). `fields`
 * is the approved draft's page fields (the founder's edit included) and `path` the address they are
 * served at, derived from them. At most one record is `published` and one `held` (a revision, version B
 * of a page test) per address: a newer approval takes the older one's place. The words of a record are
 * the founder's own approved page copy, not personal data.
 */
export const pageRecords = pgTable(
  'page_records',
  {
    id: id(),
    businessId: businessId(),
    growthDraftId: uuid('growth_draft_id').notNull(),
    path: text('path').notNull(),
    fields: jsonb('fields').notNull(),
    state: text('state', { enum: PAGE_RECORD_STATES }).notNull(),
    publishedBy: text('published_by').notNull(),
    unpublishedBy: text('unpublished_by'),
    unpublishedAt: at('unpublished_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('page_records_state_check', t.state, PAGE_RECORD_STATES),
    isActor('page_records_published_by_check', t.publishedBy),
    isActor('page_records_unpublished_by_check', t.unpublishedBy),
    check(
      'page_records_unpublished_check',
      sql`(${t.state} = 'unpublished') = (${t.unpublishedAt} is not null)`,
    ),
    within(
      'page_records_growth_draft_fk',
      [t.businessId, t.growthDraftId],
      [growthDrafts.businessId, growthDrafts.id],
    ),
    uniqueIndex('page_records_one_published_idx')
      .on(t.businessId, t.path)
      .where(sql`${t.state} = 'published'`),
    uniqueIndex('page_records_one_held_idx')
      .on(t.businessId, t.path)
      .where(sql`${t.state} = 'held'`),
    index('page_records_state_idx').on(t.businessId, t.state),
  ],
);

/**
 * One weekly read of Google Search Console for the growth skill (HAO-1300): the 28 days ending
 * `window_end`. `figures` holds clicks, impressions and average position by website page and query,
 * checked in @handy-os/contracts (`SearchConsoleFigures`) and free of personal data; a refused read has none.
 * `shown_at` is when the founder's panel told them Google refused the key; it is set once.
 */
export const searchConsoleReads = pgTable(
  'search_console_reads',
  {
    id: id(),
    businessId: businessId(),
    runOn: date('run_on').notNull(),
    windowStart: date('window_start').notNull(),
    windowEnd: date('window_end').notNull(),
    state: text('state', { enum: SEARCH_CONSOLE_STATES }).notNull(),
    figures: jsonb('figures')
      .notNull()
      .default(sql`'[]'::jsonb`),
    shownAt: at('shown_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('search_console_reads_state_check', t.state, SEARCH_CONSOLE_STATES),
    check('search_console_reads_window_check', sql`${t.windowEnd} >= ${t.windowStart}`),
    check('search_console_reads_refused_check', sql`${t.state} = 'read' or (${t.figures} = '[]'::jsonb)`),
    uniqueIndex('search_console_reads_run_key').on(t.businessId, t.runOn),
  ],
);

/**
 * One weekly Google Maps rank check for the growth skill (HAO-2124): `searches` is what the run sent to
 * DataForSEO, which the monthly spend cap adds up. A `capped` run sent nothing. `shown_at` is when the
 * founder's panel told them the cap stopped a run; it is set once.
 */
export const mapsRankRuns = pgTable(
  'maps_rank_runs',
  {
    id: id(),
    businessId: businessId(),
    runOn: date('run_on').notNull(),
    state: text('state', { enum: MAPS_RANK_STATES }).notNull(),
    searches: integer('searches').notNull(),
    shownAt: at('shown_at'),
    /** Each search's top ten at the grid's centre (`MapsSearchRivals[]`): business names and figures only. */
    rivals: jsonb('rivals')
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('maps_rank_runs_state_check', t.state, MAPS_RANK_STATES),
    check(
      'maps_rank_runs_searches_check',
      sql`${t.searches} >= 0 and (${t.state} = 'read' or ${t.searches} = 0)`,
    ),
    uniqueIndex('maps_rank_runs_run_key').on(t.businessId, t.runOn),
  ],
);

/**
 * One search at one point of the grid in one weekly run: the profile's rank (null when it is not in the
 * list), how many results came back and the first result's Google place id. Figures and place ids only.
 */
export const mapsRankPoints = pgTable(
  'maps_rank_points',
  {
    id: id(),
    businessId: businessId(),
    runId: uuid('run_id').notNull(),
    search: text('search').notNull(),
    gridRow: integer('grid_row').notNull(),
    gridCol: integer('grid_col').notNull(),
    rank: integer('rank'),
    resultCount: integer('result_count').notNull(),
    firstPlaceId: text('first_place_id'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('maps_rank_points_run_fk', [t.businessId, t.runId], [mapsRankRuns.businessId, mapsRankRuns.id]),
    check('maps_rank_points_grid_check', sql`${t.gridRow} between 0 and 4 and ${t.gridCol} between 0 and 4`),
    check('maps_rank_points_rank_check', sql`${t.rank} is null or ${t.rank} >= 1`),
    uniqueIndex('maps_rank_points_point_key').on(t.businessId, t.runId, t.search, t.gridRow, t.gridCol),
  ],
);

/**
 * One page at one host in one week's indexing check: what Google's URL Inspection said and what the page
 * itself answered. Figures and addresses only. `run_on` is the weekly read's own day.
 */
export const pageIndexingReads = pgTable(
  'page_indexing_reads',
  {
    id: id(),
    businessId: businessId(),
    runOn: date('run_on').notNull(),
    host: text('host', { enum: PAGE_INDEXING_HOSTS }).notNull(),
    path: text('path').notNull(),
    inGoogle: boolean('in_google').notNull(),
    coverageState: text('coverage_state'),
    lastCrawlAt: at('last_crawl_at'),
    siteFault: text('site_fault', { enum: SITE_FAULTS }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('page_indexing_reads_host_check', t.host, PAGE_INDEXING_HOSTS),
    uniqueIndex('page_indexing_reads_page_key').on(t.businessId, t.runOn, t.host, t.path),
  ],
);

/**
 * What one full week's indexing check found changed (`PageIndexingNews`), kept on its own so the founder's
 * panel tells it once whenever the week's Search Console read arrives. Only a week in which every website
 * address answered has a row. `shownAt` is set at once when nothing changed, so only a change waits.
 */
export const pageIndexingWeeks = pgTable(
  'page_indexing_weeks',
  {
    id: id(),
    businessId: businessId(),
    runOn: date('run_on').notNull(),
    news: jsonb('news').notNull(),
    shownAt: at('shown_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    uniqueIndex('page_indexing_weeks_run_key').on(t.businessId, t.runOn),
  ],
);

/**
 * One send to treg (HAO-2130), or one that a stop kept from being sent: the tool, its charge in millionths of
 * a dollar and its call id, and what came of it. The row is `reserved` at its ceiling (`X-Treg-Route-Max-Cost`)
 * before the call is sent, so a call in flight counts against `growth.treg_cap_usd`; an answer replaces the
 * ceiling with the charge it names (`X-Treg-Cost-Micro`). A call whose answer was not read is `held` at its
 * ceiling, counts in the month it was sent and is not sent again by itself. `capped` was not sent; `refused`
 * was turned away for a reason a retry cannot mend (`refusal`); `failed` was a failure treg answered, or a
 * connection never made, and a retry is a row of its own. A month's spend is the charges of the rows made in
 * that month (`created_at`); `run_on` is the week the job ran for. `shown_at` is when the founder's panel
 * showed a stop; it is set by the panel's own word that it did.
 */
export const tregCalls = pgTable(
  'treg_calls',
  {
    id: id(),
    businessId: businessId(),
    job: text('job').notNull(),
    runOn: date('run_on').notNull(),
    tool: text('tool').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    outcome: text('outcome', { enum: TREG_OUTCOMES }).notNull(),
    refusal: text('refusal', { enum: TREG_REFUSALS }),
    status: integer('status'),
    chargeMicro: integer('charge_micro').notNull().default(0),
    callId: text('call_id'),
    /** A stop that cut a run short: calls of the same job and week had already been sent. */
    partial: boolean('partial').notNull().default(false),
    shownAt: at('shown_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    oneOf('treg_calls_outcome_check', t.outcome, TREG_OUTCOMES),
    check('treg_calls_charge_check', sql`${t.chargeMicro} >= 0`),
    check('treg_calls_refusal_check', sql`(${t.outcome} = 'refused') = (${t.refusal} is not null)`),
    // A key is in flight or unread once: the database refuses a second send of it until a person has looked.
    uniqueIndex('treg_calls_key_open')
      .on(t.businessId, t.idempotencyKey)
      .where(sql`${t.outcome} in ('reserved', 'held')`),
    index('treg_calls_month').on(t.businessId, t.runOn),
  ],
);

// ---------------------------------------------------------------- erasure

/**
 * One verified request to erase a person's personal data (@handy-os/compliance, `eraseParty`). The
 * row is the record that it was asked for and carried out: who asked on the person's behalf, how they
 * were shown to be that person, and how many rows were redacted or kept for a legal obligation.
 * It holds no personal data itself.
 */
export const erasureRequests = pgTable(
  'erasure_requests',
  {
    id: id(),
    businessId: businessId(),
    partyId: uuid('party_id').notNull(),
    requestedBy: text('requested_by').notNull(),
    verifiedBy: text('verified_by', { enum: ERASURE_VERIFICATIONS }).notNull(),
    requestedAt: at('requested_at').notNull(),
    completedAt: at('completed_at'),
    /** Rows redacted and kept, by kind: counts only. */
    summary: jsonb('summary').$type<{ redacted: Record<string, number>; kept: Record<string, number> }>(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('erasure_requests_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    index('erasure_requests_party_idx').on(t.businessId, t.partyId),
    oneOf('erasure_requests_verified_by_check', t.verifiedBy, ERASURE_VERIFICATIONS),
    isActor('erasure_requests_requested_by_check', t.requestedBy),
    check('erasure_requests_completed_check', sql`(${t.completedAt} is null) = (${t.summary} is null)`),
  ],
);

// ---------------------------------------------------------------- the event record

/**
 * The system's memory: one append-only row per state change. Written only by `appendEvent`; the
 * database refuses an UPDATE, a DELETE or a TRUNCATE (migrations/0001_guards.sql).
 */
export const events = pgTable(
  'events',
  {
    id: id(),
    businessId: businessId(),
    /** The order events were recorded in. */
    seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    occurredAt: at('occurred_at').notNull().defaultNow(),
    recordedAt: at('recorded_at').notNull().defaultNow(),
    type: text('type').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    actor: text('actor').notNull(),
    subjectTable: text('subject_table', { enum: DOMAIN_TABLES }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    jobId: uuid('job_id'),
    partyId: uuid('party_id'),
    channel: text('channel', { enum: CHANNELS }),
    runId: text('run_id'),
    payload: jsonb('payload').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    /** The transaction that recorded it: how the database ties a changed row to its event. */
    txid: bigint('txid', { mode: 'bigint' })
      .notNull()
      .default(sql`txid_current()`),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('events_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('events_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('events_idempotency_key').on(t.businessId, t.idempotencyKey),
    index('events_subject_idx').on(t.businessId, t.subjectTable, t.subjectId),
    index('events_job_idx').on(t.businessId, t.jobId),
    index('events_type_idx').on(t.businessId, t.type, t.occurredAt),
    oneOf('events_subject_table_check', t.subjectTable, DOMAIN_TABLES),
    oneOf('events_channel_check', t.channel, CHANNELS),
    isActor('events_actor_check', t.actor),
  ],
);

/** What each integration still has to be told. Written with the event, in the same transaction. */
export const eventOutbox = pgTable(
  'event_outbox',
  {
    id: id(),
    businessId: businessId(),
    eventId: uuid('event_id').notNull(),
    /** The integration to feed. */
    topic: text('topic').notNull(),
    status: text('status', { enum: OUTBOX_STATUSES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: at('available_at').notNull().defaultNow(),
    /** Identity of the inbound queue claim; attempts count failures, not claims. */
    claimToken: uuid('claim_token'),
    /**
     * When the inbound queue began running the claimed row. Still set on a lapsed claim, the run
     * never ended, and the next claim counts it as a failed attempt. Unset, the row only waited.
     */
    claimStartedAt: at('claim_started_at'),
    deliveredAt: at('delivered_at'),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('event_outbox_event_fk', [t.businessId, t.eventId], [events.businessId, events.id]),
    unique('event_outbox_event_topic_key').on(t.businessId, t.eventId, t.topic),
    index('event_outbox_pending_idx')
      .on(t.status, t.availableAt)
      .where(sql`${t.status} = 'pending'`),
    oneOf('event_outbox_status_check', t.status, OUTBOX_STATUSES),
  ],
);
