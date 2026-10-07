import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client';
import { databaseReady } from './ready';
import { createTestDatabase, type TestDatabase } from './testing';

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
}, 30_000);
afterAll(() => t.close());

describe('databaseReady', () => {
  it('is ready when the database answers select 1', async () => {
    expect(await databaseReady(t.db)).toBe(true);
  });

  it('is not ready when the query throws', async () => {
    const down = {
      execute: () => Promise.reject(new Error('the database is down')),
    } as unknown as Database;
    expect(await databaseReady(down)).toBe(false);
  });
});
