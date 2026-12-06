import {
  Actor,
  EVENT_REGISTRY,
  isEventType,
  isUuid,
  type EventDefinition,
  type EventType,
  type NewEvent,
} from '@handy-os/contracts';
import { sql } from 'drizzle-orm';
import type { BusinessScope } from './client';
import { EVENT_CHANNEL, noticePayload } from './live-notice';
import { eventOutbox, events } from './schema';

export interface RecordedEvent {
  id: string;
  /** Its place in the order events were recorded. */
  seq: number;
  type: EventType;
  recordedAt: Date;
}

/** The same change was handed to the event path twice. The transaction that tried it is rolled back. */
export class DuplicateEventError extends Error {
  constructor(
    readonly type: string,
    readonly idempotencyKey: string,
  ) {
    super(
      `event ${type} with idempotency key ${JSON.stringify(idempotencyKey)} is already recorded for this business`,
    );
    this.name = 'DuplicateEventError';
  }
}

export class InvalidEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidEventError';
  }
}

/** `appendEvent` over a given vocabulary. Only this file's tests call it with anything but the registry. */
export async function appendEventFrom(
  registry: Readonly<Record<string, EventDefinition>>,
  scope: BusinessScope,
  event: NewEvent,
): Promise<RecordedEvent> {
  const definition = Object.hasOwn(registry, event.type) ? registry[event.type] : undefined;
  if (!definition)
    throw new InvalidEventError(`${JSON.stringify(event.type)} is not in the event vocabulary`);
  if (!isUuid(event.subjectId))
    throw new InvalidEventError(`${event.type}: subjectId must be the uuid of the changed row`);
  if (!event.idempotencyKey.trim())
    throw new InvalidEventError(`${event.type}: an event needs an idempotency key`);
  const actor = Actor.safeParse(event.actor);
  if (!actor.success)
    throw new InvalidEventError(`${event.type}: ${actor.error.issues[0]?.message ?? 'invalid actor'}`);
  const payload = definition.payload.safeParse(event.payload);
  if (!payload.success) {
    const where = payload.error.issues
      .map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`)
      .join('; ');
    throw new InvalidEventError(`${event.type}: the payload does not match the vocabulary (${where})`);
  }

  const [row] = await scope.tx
    .insert(events)
    .values({
      businessId: scope.businessId,
      type: event.type,
      schemaVersion: definition.version,
      actor: actor.data,
      subjectTable: definition.subject,
      subjectId: event.subjectId,
      payload: payload.data,
      idempotencyKey: event.idempotencyKey,
      ...(event.occurredAt ? { occurredAt: event.occurredAt } : {}),
      jobId: event.jobId ?? null,
      partyId: event.partyId ?? null,
      channel: event.channel ?? null,
      runId: event.runId ?? null,
    })
    .onConflictDoNothing({ target: [events.businessId, events.idempotencyKey] })
    .returning({ id: events.id, seq: events.seq, recordedAt: events.recordedAt });
  if (!row) throw new DuplicateEventError(event.type, event.idempotencyKey);

  // An integration is fed from the moment the event happened: an event that names when it happened
  // is due on the outbox from then, by the same clock that dated it, and one that does not from now.
  const topics = definition.outboxIf && !definition.outboxIf(payload.data) ? [] : (definition.outbox ?? []);
  if (topics.length) {
    await scope.tx.insert(eventOutbox).values(
      topics.map((topic) => ({
        businessId: scope.businessId,
        eventId: row.id,
        topic,
        ...(event.occurredAt ? { availableAt: event.occurredAt } : {}),
      })),
    );
  }
  // Postgres holds a notice until its transaction commits and drops it on a rollback, so a listener
  // never hears of a change that did not happen.
  await scope.tx.execute(
    sql`select pg_notify(${EVENT_CHANNEL}, ${noticePayload({
      businessId: scope.businessId,
      type: event.type,
      jobId: event.jobId ?? null,
      partyId: event.partyId ?? null,
    })})`,
  );
  return { ...row, type: event.type };
}

/**
 * THE ONE EVENT PATH. Every state change in the system is recorded by calling this, inside the same
 * `withBusiness` transaction that changes the row.
 *
 * It holds the event to the vocabulary (a known type, a payload of that type's shape, a real actor),
 * appends it, and queues the integrations that type feeds. The event record cannot be written any
 * other way that the system accepts, and cannot be changed afterwards at all: the database refuses
 * an update or a delete, and refuses to commit a changed row that has no event.
 */
export function appendEvent<T extends EventType>(
  scope: BusinessScope,
  event: NewEvent<T>,
): Promise<RecordedEvent> {
  if (!isEventType(event.type))
    throw new InvalidEventError(`${JSON.stringify(event.type)} is not in the event vocabulary`);
  return appendEventFrom(EVENT_REGISTRY, scope, event);
}
