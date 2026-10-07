import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { withBusiness } from './client';
import { ensureBusiness } from './bootstrap';
import { businesses, events } from './schema';
import { createTestDatabase, type TestDatabase } from './testing';
import { GRANT_APP_ROLE } from './postgres';

const ID = '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f';

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
}, 30_000);
afterAll(() => t.close());

describe('ensureBusiness', () => {
  it('writes the business and its event once', async () => {
    const spec = { id: ID, slug: 'handy-services', tradingName: 'Handy Services' };
    expect(await ensureBusiness(t.db, spec)).toBe('created');
    expect(await ensureBusiness(t.db, spec)).toBe('present');
    const [row] = await withBusiness(t.db, { businessId: ID }, (scope) =>
      scope.tx.select().from(businesses).where(eq(businesses.id, ID)),
    );
    expect(row?.slug).toBe('handy-services');
    expect(row?.tradingName).toBe('Handy Services');
    expect(row?.isTest).toBe(false);
    const recorded = await withBusiness(t.db, { businessId: ID }, (scope) =>
      scope.tx.select().from(events).where(eq(events.type, 'business.created')),
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.payload).toEqual({ slug: 'handy-services' });
  });

  it('can grant the application role again', async () => {
    await t.admin(GRANT_APP_ROLE);
    await t.admin(GRANT_APP_ROLE);
  });
});
