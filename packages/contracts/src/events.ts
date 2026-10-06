import { z } from 'zod';
import {
  ASSIGNMENT_ROLES,
  CALL_DIRECTIONS,
  CALL_STATUSES,
  CHANNELS,
  CONSENT_KINDS,
  CONSENT_SCOPES,
  CONVERSATION_CONTROLS,
  DOCUMENT_KINDS,
  IDENTIFIER_KINDS,
  JOB_STAGES,
  LOGIN_PROVIDERS,
  MEMBERSHIP_ROLES,
  MESSAGE_CHANNELS,
  OFFER_RESPONSES,
  OUTBOUND_PURPOSES,
  PARTY_KINDS,
  PARTY_SOURCES,
  SEND_REFUSALS,
  SENDER_CHANNELS,
  TURN_DIRECTIONS,
  WHATSAPP_FAILURES,
} from './vocabulary';
import { ROLES } from './roles';
import type { Actor } from './actors';

/**
 * The event vocabulary: every state change the system can record, closed.
 *
 * Each domain table below is written only by a command that appends one of its events in the same
 * transaction, through the one event path (`appendEvent` in @handy-os/db). The database refuses a
 * transaction that changes a row of a domain table without an event whose subject is that row, so a
 * new table needs an entry here before a single row of it can be written.
 *
 * A payload carries ids and state, never contact details or free text a person wrote: the event
 * record is append-only, so anything put in it cannot be erased later. The row the event points at
 * holds the personal data; the event says that it changed.
 */

/** The tables whose rows are state: every change to one is an event. The database test holds this list to the schema. */
export const DOMAIN_TABLES = [
  'businesses',
  'parties',
  'party_identifiers',
  'memberships',
  'role_assignments',
  'login_identities',
  'properties',
  'objectives',
  'jobs',
  'tasks',
  'task_dependencies',
  'offers',
  'assignments',
  'settings',
  'consents',
  'documents',
  'conversations',
  'turns',
  'sender_identities',
  'calls',
] as const;
export type DomainTable = (typeof DOMAIN_TABLES)[number];

export interface EventDefinition {
  /** The table whose row the event is about. */
  readonly subject: DomainTable;
  /** The payload's schema version; raise it when the payload's shape changes. */
  readonly version: number;
  readonly payload: z.ZodType;
  /** Integrations to feed from this event, each a row in the outbox written with it. */
  readonly outbox?: readonly string[];
}

const none = z.strictObject({});
const id = z.uuid();

export const EVENT_REGISTRY = {
  'business.created': {
    subject: 'businesses',
    version: 1,
    payload: z.strictObject({ slug: z.string().min(1) }),
  },
  'party.created': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ kind: z.enum(PARTY_KINDS), createdFrom: z.enum(PARTY_SOURCES) }),
  },
  'party.identifier_added': {
    subject: 'party_identifiers',
    version: 1,
    payload: z.strictObject({ partyId: id, kind: z.enum(IDENTIFIER_KINDS) }),
  },
  'party.identifier_proven': {
    subject: 'party_identifiers',
    version: 1,
    payload: z.strictObject({ partyId: id, channel: z.enum(CHANNELS) }),
  },
  'party.membership_added': {
    subject: 'memberships',
    version: 1,
    payload: z.strictObject({ partyId: id, orgPartyId: id, role: z.enum(MEMBERSHIP_ROLES) }),
  },
  'role.assigned': {
    subject: 'role_assignments',
    version: 1,
    payload: z.strictObject({ partyId: id, role: z.enum(ROLES) }),
  },
  'role.revoked': {
    subject: 'role_assignments',
    version: 1,
    payload: z.strictObject({ partyId: id, role: z.enum(ROLES) }),
  },
  'login.invited': {
    subject: 'login_identities',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(LOGIN_PROVIDERS) }),
  },
  'login.linked': {
    subject: 'login_identities',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(LOGIN_PROVIDERS) }),
  },
  'login.revoked': {
    subject: 'login_identities',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(LOGIN_PROVIDERS) }),
  },
  'property.created': { subject: 'properties', version: 1, payload: none },
  'objective.created': { subject: 'objectives', version: 1, payload: none },
  'job.created': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ objectiveId: id, stage: z.enum(JOB_STAGES) }),
  },
  'job.stage_changed': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ from: z.enum(JOB_STAGES), to: z.enum(JOB_STAGES) }),
  },
  'task.created': { subject: 'tasks', version: 1, payload: z.strictObject({ jobId: id }) },
  'task.dependency_added': {
    subject: 'task_dependencies',
    version: 1,
    payload: z.strictObject({ taskId: id, dependsOnTaskId: id }),
  },
  'offer.made': {
    subject: 'offers',
    version: 1,
    payload: z.strictObject({ jobId: id, contractorPartyId: id, rank: z.number().int().min(1) }),
  },
  'offer.responded': {
    subject: 'offers',
    version: 1,
    payload: z.strictObject({ response: z.enum(OFFER_RESPONSES) }),
  },
  'assignment.made': {
    subject: 'assignments',
    version: 1,
    payload: z.strictObject({ jobId: id, contractorPartyId: id, role: z.enum(ASSIGNMENT_ROLES) }),
  },
  'assignment.released': { subject: 'assignments', version: 1, payload: none },
  'setting.changed': { subject: 'settings', version: 1, payload: z.strictObject({ key: z.string().min(1) }) },
  'consent.recorded': {
    subject: 'consents',
    version: 1,
    payload: z.strictObject({ kind: z.enum(CONSENT_KINDS), scope: z.enum(CONSENT_SCOPES) }),
  },
  'consent.lifted': { subject: 'consents', version: 1, payload: none },
  'document.recorded': {
    subject: 'documents',
    version: 1,
    payload: z.strictObject({ kind: z.enum(DOCUMENT_KINDS) }),
  },
  'conversation.opened': { subject: 'conversations', version: 1, payload: z.strictObject({ partyId: id }) },
  'conversation.control_changed': {
    subject: 'conversations',
    version: 1,
    payload: z.strictObject({ from: z.enum(CONVERSATION_CONTROLS), to: z.enum(CONVERSATION_CONTROLS) }),
  },
  'conversation.channel_state_changed': {
    subject: 'conversations',
    version: 1,
    payload: z.strictObject({ channel: z.enum(CHANNELS) }),
  },
  'turn.recorded': {
    subject: 'turns',
    version: 2,
    payload: z.strictObject({
      conversationId: id,
      direction: z.enum(TURN_DIRECTIONS),
      channel: z.enum(CHANNELS),
      /** The sender-registry row an outbound turn left under (@handy-os/comms). */
      sender: z.string().min(1).optional(),
    }),
  },
  // The outbound gate (@handy-os/comms). A send is a pending turn first, then one of these.
  'turn.sent': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      channel: z.enum(MESSAGE_CHANNELS),
      /** Set when WhatsApp did not carry it and SMS did, with why. */
      fellBackFrom: z.enum(MESSAGE_CHANNELS).optional(),
      whatsappFailure: z.enum(WHATSAPP_FAILURES).optional(),
      /** The provider's error codes, in the order the attempts failed. */
      providerCodes: z.array(z.number().int()),
    }),
  },
  'turn.send_failed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      channel: z.enum(MESSAGE_CHANNELS),
      whatsappFailure: z.enum(WHATSAPP_FAILURES).optional(),
      providerCodes: z.array(z.number().int()),
    }),
  },
  'turn.delivered': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ channel: z.enum(MESSAGE_CHANNELS) }),
  },
  /** The gate refused a send before any provider was asked. Its subject is the party it was for. */
  'send.refused': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({
      sender: z.string().min(1),
      reason: z.enum(SEND_REFUSALS),
      channel: z.enum(MESSAGE_CHANNELS).optional(),
      purpose: z.enum(OUTBOUND_PURPOSES).optional(),
    }),
  },
  'sender.registered': {
    subject: 'sender_identities',
    version: 1,
    payload: z.strictObject({ channel: z.enum(SENDER_CHANNELS) }),
  },
  'sender.retired': { subject: 'sender_identities', version: 1, payload: none },
  'call.recorded': {
    subject: 'calls',
    version: 1,
    payload: z.strictObject({ direction: z.enum(CALL_DIRECTIONS), status: z.enum(CALL_STATUSES) }),
  },
  'call.status_changed': {
    subject: 'calls',
    version: 1,
    payload: z.strictObject({ from: z.enum(CALL_STATUSES), to: z.enum(CALL_STATUSES) }),
  },
  'call.recording_attached': { subject: 'calls', version: 1, payload: z.strictObject({ documentId: id }) },
} as const satisfies Record<string, EventDefinition>;

export type EventType = keyof typeof EVENT_REGISTRY;
export const EVENT_TYPES = Object.keys(EVENT_REGISTRY) as EventType[];
export type EventPayload<T extends EventType> = z.infer<(typeof EVENT_REGISTRY)[T]['payload']>;

export const isEventType = (value: unknown): value is EventType =>
  typeof value === 'string' && Object.hasOwn(EVENT_REGISTRY, value);

/** One state change, as a command hands it to the event path. */
export interface NewEvent<T extends EventType = EventType> {
  type: T;
  actor: Actor;
  /** The id of the row the event is about, in the table the event type names. */
  subjectId: string;
  payload: EventPayload<T>;
  /**
   * What makes this change this change and no other, unique within the business. A command that is
   * retried with the same key is refused rather than recorded twice.
   */
  idempotencyKey: string;
  /** When it happened, if that is not now (an import, a webhook that arrived late). */
  occurredAt?: Date;
  jobId?: string;
  partyId?: string;
  channel?: (typeof CHANNELS)[number];
  /** The agent run that caused it, when one did. */
  runId?: string;
}
