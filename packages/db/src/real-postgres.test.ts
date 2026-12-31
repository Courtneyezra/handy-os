/**
 * Inside a test run, each file's real PostgreSQL database is its own clone on the run's one server.
 * Outside one, a database starts its own cluster: that start survives another listener taking the
 * port it probed, and a start that fails says why. A conversation in the evaluation harness gate,
 * which plays four at once, stopped before its first turn with only "main: undefined" while its
 * database started.
 */
import { createServer, type AddressInfo, type Server } from 'node:net';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { failure } from './testing';
import {
  freeLoopbackPort,
  realPostgres,
  RUN_POSTGRES,
  START_ATTEMPTS,
  startPostgres,
  type RealPostgres,
} from './real-postgres';

describe('in a test run', () => {
  it('gives each database its own clone of the migrated template on the run’s one server', async () => {
    expect(process.env[RUN_POSTGRES]).toBeTruthy();
    const first = await realPostgres('handy_test');
    const second = await realPostgres('handy_test');
    try {
      expect(new URL(first.url).host).toBe(new URL(second.url).host);
      const nameOf = async (t: RealPostgres) =>
        (await t.admin<{ name: string }>('select current_database() as name'))[0]!.name;
      const firstName = await nameOf(first);
      const secondName = await nameOf(second);
      expect(firstName).toMatch(/^handy_test_[0-9a-f]{12}$/);
      expect(secondName).not.toBe(firstName);
      expect(await first.admin('select 1 from businesses')).toEqual([]);
      expect(await first.admin("select 1 from pg_roles where rolname = 'handy_app'")).toHaveLength(1);

      await first.admin('create table only_here (id int)');
      expect(await failure(second.admin('select * from only_here'))).toMatch(/does not exist/);

      await first.close();
      expect(await second.admin('select datname from pg_database where datname = $1', [firstName])).toEqual(
        [],
      );
      expect(await second.admin('select 1 as alive')).toEqual([{ alive: 1 }]);
    } finally {
      await second.close();
    }
  });

  it('refuses a session on the template, so nothing can stop it being cloned', async () => {
    const t = await realPostgres();
    try {
      const template = new URL(t.url);
      template.pathname = '/handy_template';
      const client = new Client({ connectionString: template.href });
      expect(await failure(client.connect())).toMatch(/not currently accepting connections/);
    } finally {
      await t.close();
    }
  });
});

describe('on its own', () => {
  let holder: Server;
  let taken: number;
  beforeAll(async () => {
    holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
    taken = (holder.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise((resolve) => holder.close(resolve));
  });

  it('starts on a fresh port when another listener takes the probed one first', async () => {
    let probes = 0;
    const t = await startPostgres('handy_test', () =>
      probes++ === 0 ? Promise.resolve(taken) : freeLoopbackPort(),
    );
    try {
      expect(probes).toBe(2);
      expect(new URL(t.url).port).not.toBe(String(taken));
      expect(await t.admin('select current_database() as name')).toEqual([{ name: 'handy_test' }]);
    } finally {
      await t.close();
    }
  }, 120_000);

  it('says which port it lost and gives the server’s own words when every attempt loses it', async () => {
    // Not `rejects.toThrow`: it passes when the promise rejects with no value, which is the failure.
    const refused: unknown = await startPostgres('handy_test', () => Promise.resolve(taken)).then(
      async (t) => t.close(),
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(Error);
    const { message } = refused as Error;
    expect(message).toContain(
      `could not start on port ${taken} (attempt ${START_ATTEMPTS} of ${START_ATTEMPTS})`,
    );
    expect(message).toContain('Address already in use');
  }, 120_000);
});
