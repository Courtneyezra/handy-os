/**
 * Business separation, driven: two seeded businesses, and nothing one of them does can see or touch
 * the other's rows, in any table.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { eq, sql } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { InvalidBusinessContextError, withBusiness } from './client';
import { appendEvent } from './events';
import * as schema from './schema';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** The rows of a raw query; both drivers answer `{ rows }`, which the driver-neutral type cannot say. */
const rowsOf = async (query: Promise<unknown>) =>
  ((await query) as { rows: Array<Record<string, unknown>> }).rows;

const tableNames = Object.values(schema).map((table) => getTableConfig(table as PgTable).name);
const businessColumn = (table: string) => (table === 'businesses' ? 'id' : 'business_id');

describe('two businesses in one database', () => {
  it('the seed puts rows of both businesses in every table', async () => {
    for (const table of tableNames.filter((n) => n !== 'event_outbox')) {
      const rows = await t.admin<{ business: string; n: number }>(
        `select ${businessColumn(table)} as business, count(*)::int as n from public.${table} group by 1`,
      );
      expect(rows.map((r) => r.business).sort(), table).toEqual(
        [seeded.first.businessId, seeded.second.businessId].sort(),
      );
      expect(rows.every((r) => r.n > 0)).toBe(true);
    }
  });

  it('a business sees its own rows and none of the other’s, in every table', async () => {
    for (const [mine, theirs] of [
      [seeded.first, seeded.second],
      [seeded.second, seeded.first],
    ] as const) {
      await withBusiness(t.db, mine, async ({ tx }) => {
        for (const table of tableNames) {
          const column = sql.identifier(businessColumn(table));
          const rows = await rowsOf(
            tx.execute(sql`select distinct ${column}::text as business from ${sql.identifier(table)}`),
          );
          const seen = rows.map((r) => r.business);
          expect(seen, table).not.toContain(theirs.businessId);
          if (table !== 'event_outbox') expect(seen, table).toEqual([mine.businessId]);
        }
      });
    }
  });

  it('holds the same contact point once in each business, and never twice in one', async () => {
    for (const business of [seeded.first, seeded.second]) {
      const found = await withBusiness(t.db, business, ({ tx }) =>
        tx
          .select()
          .from(schema.partyIdentifiers)
          .where(eq(schema.partyIdentifiers.value, business.contractorPhone)),
      );
      expect(found).toHaveLength(1);
      expect(found[0]?.partyId).toBe(business.parties.contractor);
    }
    await expect(
      withBusiness(t.db, seeded.first, ({ tx }) =>
        tx.insert(schema.partyIdentifiers).values({
          businessId: seeded.first.businessId,
          partyId: seeded.first.parties.customer,
          kind: 'phone_e164',
          value: seeded.first.contractorPhone,
          source: 'test',
        }),
      ),
    ).rejects.toThrow();
  });

  it('cannot read another business’s row by its id, or change it', async () => {
    await withBusiness(t.db, seeded.first, async ({ tx }) => {
      expect(await tx.select().from(schema.jobs).where(eq(schema.jobs.id, seeded.second.jobId))).toEqual([]);
      const changed = await tx
        .update(schema.jobs)
        .set({ stage: 'cancelled' })
        .where(eq(schema.jobs.id, seeded.second.jobId))
        .returning();
      expect(changed).toEqual([]);
    });
    const [job] = await t.admin(`select stage from jobs where id = $1`, [seeded.second.jobId]);
    expect(job).toEqual({ stage: 'scoping' });
  });

  it('cannot write a row into another business', async () => {
    expect(
      await failure(
        withBusiness(t.db, seeded.first, ({ tx }) =>
          tx.insert(schema.parties).values({
            businessId: seeded.second.businessId,
            kind: 'person',
            displayName: 'Stray',
            createdFrom: 'seed',
          }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('cannot point a row at another business’s row, even past row-level security', async () => {
    // As the application: the other business's party is not there to reference.
    expect(
      await failure(
        withBusiness(t.db, seeded.first, async (scope) => {
          const id = randomUUID();
          await scope.tx.insert(schema.objectives).values({
            id,
            businessId: seeded.first.businessId,
            title: 'Stray',
            requestedByPartyId: seeded.second.parties.customer,
          });
          await appendEvent(scope, {
            type: 'objective.created',
            actor: systemActor('test'),
            subjectId: id,
            payload: {},
            idempotencyKey: `t:${id}`,
          });
        }),
      ),
    ).toMatch(/objectives_requested_by_fk/);
    // As the superuser, which row-level security does not bind: the key itself refuses it.
    expect(
      await failure(
        t.admin(
          `insert into objectives (business_id, title, requested_by_party_id) values ($1, 'Stray', $2)`,
          [seeded.first.businessId, seeded.second.parties.customer],
        ),
      ),
    ).toMatch(/objectives_requested_by_fk/);
  });

  it('with no business named, sees nothing and writes nothing', async () => {
    const counts = await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role handy_app`);
      const rows = await rowsOf(
        tx.execute(
          sql`select (select count(*) from parties)::int as parties, (select count(*) from events)::int as events`,
        ),
      );
      return rows[0];
    });
    expect(counts).toEqual({ parties: 0, events: 0 });
    expect(
      await failure(
        t.db.transaction(async (tx) => {
          await tx.execute(sql`set local role handy_app`);
          await tx.insert(schema.parties).values({
            businessId: seeded.first.businessId,
            kind: 'person',
            displayName: 'Stray',
            createdFrom: 'seed',
          });
        }),
      ),
    ).toMatch(/row-level security/);
  });

  it('refuses a business context that is not a business id, and leaves no business set on the connection afterwards', async () => {
    await expect(withBusiness(t.db, { businessId: '' }, async () => 1)).rejects.toBeInstanceOf(
      InvalidBusinessContextError,
    );
    await expect(
      withBusiness(t.db, { businessId: `${seeded.first.businessId}' or true --` }, async () => 1),
    ).rejects.toBeInstanceOf(InvalidBusinessContextError);
    await withBusiness(t.db, seeded.first, async () => 1);
    const [after] = await t.admin(
      `select current_user as role, coalesce(current_setting('app.business_id', true), '') as business`,
    );
    expect(after).toEqual({ role: 'postgres', business: '' });
  });
});
