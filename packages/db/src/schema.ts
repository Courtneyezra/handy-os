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
  ACTOR_PATTERN,
  ASSIGNMENT_ROLES,
  CALL_DIRECTIONS,
  CALL_STATUSES,
  CHANNELS,
  CONSENT_KINDS,
  CONSENT_SCOPES,
  CONVERSATION_CONTROLS,
  DOCUMENT_DURABILITIES,
  DOCUMENT_KINDS,
  DOMAIN_TABLES,
  E164_PATTERN,
  EMAIL_PATTERN,
  IDENTIFIER_KINDS,
  JOB_COMPLEXITIES,
  JOB_STAGES,
  LOGIN_PROVIDERS,
  MEMBERSHIP_ROLES,
  OBJECTIVE_STATUSES,
  OFFER_RESPONSES,
  OUTBOX_STATUSES,
  PARTY_KINDS,
  PARTY_SOURCES,
  RETENTION_CLASSES,
  ROLES,
  SENDER_CHANNELS,
  SETTING_KINDS,
  TASK_CAPABILITIES,
  TASK_STATUSES,
  TURN_DIRECTIONS,
  TURN_STATUSES,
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
  for (const v of values) if (!/^[a-z0-9_.]+$/.test(v)) throw new Error(`not a vocabulary word: ${v}`);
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
    check('party_identifiers_phone_check', sql`${t.kind} <> 'phone_e164' or ${isE164(t.value)}`),
    check('party_identifiers_email_check', sql`${t.kind} <> 'email' or ${isEmail(t.value)}`),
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
    accessNotes: text('access_notes'),
    parkingNotes: text('parking_notes'),
    propertyType: text('property_type'),
    ownerPartyId: uuid('owner_party_id'),
    /** The agent or manager, when it is not the owner. */
    managingPartyId: uuid('managing_party_id'),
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
    stage: text('stage', { enum: JOB_STAGES }).notNull().default('enquiry'),
    complexity: text('complexity', { enum: JOB_COMPLEXITIES }),
    regulatedFlags: text('regulated_flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    keepAnEye: boolean('keep_an_eye').notNull().default(false),
    /** When the offer chain ran out and the job went to the operator. */
    escalatedToOperatorAt: at('escalated_to_operator_at'),
    closedAt: at('closed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('jobs_objective_fk', [t.businessId, t.objectiveId], [objectives.businessId, objectives.id]),
    within('jobs_property_fk', [t.businessId, t.propertyId], [properties.businessId, properties.id]),
    within('jobs_customer_party_fk', [t.businessId, t.customerPartyId], [parties.businessId, parties.id]),
    index('jobs_property_idx').on(t.businessId, t.propertyId),
    index('jobs_customer_idx').on(t.businessId, t.customerPartyId),
    oneOf('jobs_stage_check', t.stage, JOB_STAGES),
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
    oneOf('offers_response_check', t.response, OFFER_RESPONSES),
    check('offers_rank_check', sql`${t.rank} >= 1`),
    check('offers_expiry_check', sql`${t.expiresAt} > ${t.offeredAt}`),
    check('offers_responded_check', sql`(${t.response} is null) = (${t.respondedAt} is null)`),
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
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('conversations_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    within('conversations_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    index('conversations_party_idx').on(t.businessId, t.partyId),
    oneOf('conversations_control_check', t.control, CONVERSATION_CONTROLS),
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
    /** Ids of the documents sent with it. */
    media: jsonb('media').notNull().default([]),
    /** Who stood behind an outbound turn. Nothing leaves without one. */
    approver: text('approver'),
    runId: text('run_id'),
    templateId: text('template_id'),
    /** The provider's id for the message: what it arrived as, or what it was sent as. */
    deliveryId: text('delivery_id'),
    retentionClass: text('retention_class', { enum: RETENTION_CLASSES }).notNull(),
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
    within(
      'turns_party_identifier_fk',
      [t.businessId, t.partyIdentifierId],
      [partyIdentifiers.businessId, partyIdentifiers.id],
    ),
    index('turns_conversation_idx').on(t.businessId, t.conversationId, t.occurredAt),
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
    /** Who it came from. */
    partyId: uuid('party_id'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.id] }),
    within('documents_job_fk', [t.businessId, t.jobId], [jobs.businessId, jobs.id]),
    within('documents_party_fk', [t.businessId, t.partyId], [parties.businessId, parties.id]),
    unique('documents_storage_key').on(t.businessId, t.storageKey),
    oneOf('documents_kind_check', t.kind, DOCUMENT_KINDS),
    oneOf('documents_durability_check', t.durability, DOCUMENT_DURABILITIES),
    oneOf('documents_retention_class_check', t.retentionClass, RETENTION_CLASSES),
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
