/**
 * The event record: append-only, written through one path, and no state changes without it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DOMAIN_TABLES,
  EVENT_REGISTRY,
  EVENT_TYPES,
  systemActor,
  type EventDefinition,
  type NewEvent,
} from '@handy-os/contracts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { withBusiness, type BusinessScope } from './client';
import { EVENT_CHANNEL, parseNotice } from './live-notice';
import { appendEvent, appendEventFrom, DuplicateEventError, InvalidEventError } from './events';
import * as schema from './schema';
import {
  createTestDatabase,
  listenOn,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from './testing';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const newParty = async (scope: BusinessScope) => {
  const id = randomUUID();
  await scope.tx.insert(schema.parties).values({
    id,
    businessId: scope.businessId,
    kind: 'person',
    displayName: 'Test Person',
    createdFrom: 'staff',
  });
  return id;
};
const partyCreated = (id: string, key = `test:party.created:${id}`): NewEvent<'party.created'> => ({
  type: 'party.created',
  actor: TEST,
  subjectId: id,
  payload: { kind: 'person', createdFrom: 'staff' },
  idempotencyKey: key,
});

describe('the vocabulary', () => {
  it('has at least one event for every domain table, and no event about anything else', () => {
    const subjects = new Set(EVENT_TYPES.map((type) => EVENT_REGISTRY[type].subject));
    expect([...subjects].sort()).toEqual([...DOMAIN_TABLES].sort());
  });

  it('names every event module.what_happened, with a version', () => {
    for (const type of EVENT_TYPES) {
      expect(type).toMatch(/^[a-z]+(_[a-z]+)*\.[a-z_]+$/);
      expect(EVENT_REGISTRY[type].version).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('appendEvent', () => {
  it('records a state change with its event, in order, as one transaction', async () => {
    const { partyId, event } = await withBusiness(t.db, seeded.first, async (scope) => {
      const id = await newParty(scope);
      return { partyId: id, event: await appendEvent(scope, { ...partyCreated(id), partyId: id }) };
    });
    const [row] = await t.admin(
      `select type, schema_version, actor, subject_table, subject_id, party_id, payload, business_id from events where id = $1`,
      [event.id],
    );
    expect(row).toEqual({
      type: 'party.created',
      schema_version: 1,
      actor: 'system:test',
      subject_table: 'parties',
      subject_id: partyId,
      party_id: partyId,
      payload: { kind: 'person', createdFrom: 'staff' },
      business_id: seeded.first.businessId,
    });
    const [last] = await t.admin<{ seq: number }>(`select max(seq)::int as seq from events`);
    expect(event.seq).toBe(last?.seq);
  });

  it('refuses an event that is not in the vocabulary, or whose payload, actor or subject is wrong', async () => {
    const attempt = (event: unknown) =>
      withBusiness(t.db, seeded.first, async (scope) => appendEvent(scope, event as NewEvent));
    const id = randomUUID();
    expect(await failure(attempt({ ...partyCreated(id), type: 'party.exploded' }))).toMatch(
      /not in the event vocabulary/,
    );
    await expect(attempt({ ...partyCreated(id), type: 'toString' })).rejects.toBeInstanceOf(
      InvalidEventError,
    );
    expect(
      await failure(attempt({ ...partyCreated(id), payload: { kind: 'robot', createdFrom: 'staff' } })),
    ).toMatch(/payload does not match/);
    await expect(
      attempt({
        ...partyCreated(id),
        payload: { kind: 'person', createdFrom: 'staff', phone: '+447700900001' },
      }),
    ).rejects.toThrow(/payload does not match/);
    expect(await failure(attempt({ ...partyCreated(id), actor: 'ben' }))).toMatch(
      /an actor is party:<uuid>, agent:<name> or system:<name>/,
    );
    expect(await failure(attempt({ ...partyCreated(id), subjectId: 'the party' }))).toMatch(
      /subjectId must be the uuid/,
    );
    expect(await failure(attempt({ ...partyCreated(id), idempotencyKey: ' ' }))).toMatch(
      /needs an idempotency key/,
    );
    expect(await t.admin(`select 1 from events where subject_id = $1`, [id])).toEqual([]);
  });

  it('refuses the same change twice, and the retry leaves nothing behind', async () => {
    const key = `test:once:${randomUUID()}`;
    await withBusiness(t.db, seeded.first, async (scope) =>
      appendEvent(scope, partyCreated(await newParty(scope), key)),
    );
    const before = await t.admin(`select count(*)::int as n from parties`);
    await expect(
      withBusiness(t.db, seeded.first, async (scope) =>
        appendEvent(scope, partyCreated(await newParty(scope), key)),
      ),
    ).rejects.toBeInstanceOf(DuplicateEventError);
    expect(await t.admin(`select count(*)::int as n from parties`)).toEqual(before);
    // The key is unique within a business, not across them.
    await withBusiness(t.db, seeded.second, async (scope) =>
      appendEvent(scope, partyCreated(await newParty(scope), key)),
    );
  });

  it('queues the integrations an event type feeds, in the same transaction', async () => {
    const registry: Record<string, EventDefinition> = {
      'party.created': {
        subject: 'parties',
        version: 1,
        payload: z.strictObject({}),
        outbox: ['crm', 'analytics'],
      },
    };
    const event = await withBusiness(t.db, seeded.first, async (scope) => {
      const id = await newParty(scope);
      return appendEventFrom(registry, scope, { ...partyCreated(id), payload: {} } as unknown as NewEvent);
    });
    const queued = await t.admin(
      `select topic, status, attempts, business_id from event_outbox where event_id = $1 order by topic`,
      [event.id],
    );
    expect(queued).toEqual([
      { topic: 'analytics', status: 'pending', attempts: 0, business_id: seeded.first.businessId },
      { topic: 'crm', status: 'pending', attempts: 0, business_id: seeded.first.businessId },
    ]);
    // And when the transaction fails, neither the event nor its outbox rows exist.
    const lost = randomUUID();
    await expect(
      withBusiness(t.db, seeded.first, async (scope) => {
        await appendEventFrom(registry, scope, { ...partyCreated(lost), payload: {} } as unknown as NewEvent);
        throw new Error('the command failed after its event');
      }),
    ).rejects.toThrow('the command failed after its event');
    expect(await t.admin(`select 1 from events where subject_id = $1`, [lost])).toEqual([]);
  });

  it('makes an outbox row due from when its event happened, or from now when it names no time', async () => {
    const registry: Record<string, EventDefinition> = {
      'party.created': { subject: 'parties', version: 1, payload: z.strictObject({}), outbox: ['crm'] },
    };
    const dueOf = async (occurredAt?: Date) => {
      const event = await withBusiness(t.db, seeded.first, async (scope) => {
        const id = await newParty(scope);
        return appendEventFrom(registry, scope, {
          ...partyCreated(id),
          payload: {},
          ...(occurredAt ? { occurredAt } : {}),
        } as unknown as NewEvent);
      });
      const [row] = await t.admin<{ available_at: Date }>(
        `select available_at from event_outbox where event_id = $1`,
        [event.id],
      );
      return row!.available_at;
    };
    const past = new Date('2020-01-02T03:04:05Z');
    expect(await dueOf(past)).toEqual(past);
    const before = Date.now();
    const due = (await dueOf()).getTime();
    expect(due).toBeGreaterThanOrEqual(before - 1_000);
    expect(due).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it('queues an integration only for the events of a type that feed it', async () => {
    const registry: Record<string, EventDefinition> = {
      'party.created': {
        subject: 'parties',
        version: 1,
        payload: z.strictObject({ kind: z.enum(['person', 'org']) }),
        outbox: ['crm'],
        outboxIf: (payload) => (payload as { kind: string }).kind === 'org',
      },
    };
    const queuedFor = async (kind: 'person' | 'org') => {
      const event = await withBusiness(t.db, seeded.first, async (scope) => {
        const id = await newParty(scope);
        return appendEventFrom(registry, scope, {
          ...partyCreated(id),
          payload: { kind },
        } as unknown as NewEvent);
      });
      return t.admin(`select topic from event_outbox where event_id = $1`, [event.id]);
    };
    expect(await queuedFor('person')).toEqual([]);
    expect(await queuedFor('org')).toEqual([{ topic: 'crm' }]);
  });

  it('puts every inbound turn on the desk’s queue, and no outbound one', async () => {
    const queued = await t.admin<{ direction: string; n: number }>(
      `select e.payload->>'direction' as direction, count(o.id)::int as n
       from events e left join event_outbox o on o.event_id = e.id and o.topic = 'desk.inbound'
       where e.type = 'turn.recorded' group by 1 order by 1`,
    );
    expect(queued).toEqual([
      { direction: 'inbound', n: 2 },
      { direction: 'outbound', n: 0 },
    ]);
  });
});

describe('no state change without an event', () => {
  it('refuses to commit a new row that has no event', async () => {
    let id = '';
    expect(
      await failure(
        withBusiness(t.db, seeded.first, async (scope) => {
          id = await newParty(scope);
        }),
      ),
    ).toMatch(/no event recorded for INSERT of parties/);
    expect(await t.admin(`select 1 from parties where id = $1`, [id])).toEqual([]);
  });

  it('refuses to commit a changed row that has no event, and an event about a different row does not cover it', async () => {
    const setStage = (jobId: string, eventSubject: string | null) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx.update(schema.jobs).set({ stage: 'quoted' }).where(eq(schema.jobs.id, jobId));
        if (eventSubject) {
          await appendEvent(scope, {
            type: 'job.stage_changed',
            actor: TEST,
            subjectId: eventSubject,
            payload: { from: 'scoping', to: 'quoted' },
            idempotencyKey: `test:${randomUUID()}`,
          });
        }
      });
    expect(await failure(setStage(seeded.first.jobId, null))).toMatch(/no event recorded for UPDATE of jobs/);
    expect(await failure(setStage(seeded.first.jobId, randomUUID()))).toMatch(
      /no event recorded for UPDATE of jobs/,
    );
    expect(await t.admin(`select stage from jobs where id = $1`, [seeded.first.jobId])).toEqual([
      { stage: 'scoping' },
    ]);
    await setStage(seeded.first.jobId, seeded.first.jobId);
    expect(await t.admin(`select stage from jobs where id = $1`, [seeded.first.jobId])).toEqual([
      { stage: 'quoted' },
    ]);
  });

  it('holds even for a write that goes round the application, as the database’s own superuser', async () => {
    expect(
      await failure(
        t.admin(
          `insert into parties (business_id, kind, display_name, created_from) values ($1, 'person', 'Stray', 'staff')`,
          [seeded.first.businessId],
        ),
      ),
    ).toMatch(/no event recorded for INSERT of parties/);
  });
});

describe('the event record is append-only', () => {
  it('refuses an update, a delete and a truncate, whoever asks', async () => {
    const [event] = await t.admin<{ id: string }>(`select id from events limit 1`);
    expect(
      await failure(t.admin(`update events set actor = 'system:rewriter' where id = $1`, [event?.id])),
    ).toMatch(/events is append-only: UPDATE is refused/);
    expect(await failure(t.admin(`delete from events where id = $1`, [event?.id]))).toMatch(
      /events is append-only: DELETE is refused/,
    );
    expect(await failure(t.admin(`truncate events cascade`))).toMatch(
      /events is append-only: TRUNCATE is refused/,
    );
    expect(
      await failure(
        withBusiness(t.db, seeded.first, ({ tx }) =>
          tx.update(schema.events).set({ actor: 'system:rewriter' }),
        ),
      ),
    ).toMatch(/permission denied for table events/);
  });

  it('holds the actor and the subject table to their vocabularies in the database too', async () => {
    const insert = (actor: string, table: string) =>
      t.admin(
        `insert into events (business_id, type, schema_version, actor, subject_table, subject_id, payload, idempotency_key)
         values ($1, 'party.created', 1, $2, $3, $4, '{}', $5)`,
        [seeded.first.businessId, actor, table, randomUUID(), randomUUID()],
      );
    expect(await failure(insert('ben', 'parties'))).toMatch(/events_actor_check/);
    expect(await failure(insert('system:test', 'spreadsheets'))).toMatch(/events_subject_table_check/);
  });
});

describe('the live notice', () => {
  // HAO-525 part 2: the desk is told a change happened, with ids only, once it has committed.
  it('is sent when the transaction commits, with ids and no words', async () => {
    const heard: string[] = [];
    const stop = await listenOn(t, EVENT_CHANNEL, (payload) => heard.push(payload));
    let id = '';
    await withBusiness(t.db, seeded.first, async (scope) => {
      id = await newParty(scope);
      await appendEvent(scope, partyCreated(id));
      expect(heard).toEqual([]);
    });
    await stop();
    expect(heard.map((payload) => Object.keys(JSON.parse(payload) as object).sort())).toEqual([
      ['b', 'j', 'p', 't'],
    ]);
    expect(heard.map(parseNotice)).toEqual([
      { businessId: seeded.first.businessId, type: 'party.created', jobId: null, partyId: null },
    ]);
  });

  it('is never sent for a transaction that rolls back', async () => {
    const heard: string[] = [];
    const stop = await listenOn(t, EVENT_CHANNEL, (payload) => heard.push(payload));
    await expect(
      withBusiness(t.db, seeded.first, async (scope) => {
        const id = await newParty(scope);
        await appendEvent(scope, partyCreated(id));
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    await stop();
    expect(heard).toEqual([]);
  });
});
