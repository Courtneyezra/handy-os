import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import tls from 'node:tls';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenToEvents, openDatabase, openSystemPool, runMigrations } from './postgres';

function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + 4);
  return Buffer.concat([Buffer.from(type), length, body]);
}

const cstring = (text: string) => Buffer.from(`${text}\0`);
const authenticationOk = () => message('R', Buffer.from([0, 0, 0, 0]));
const readyForQuery = () => message('Z', Buffer.from('I'));

/** What Postgres sends an idle session it ends: Neon does this on a compute restart or suspend. */
const adminShutdown = () =>
  message(
    'E',
    Buffer.concat([
      Buffer.from('S'),
      cstring('FATAL'),
      Buffer.from('C'),
      cstring('57P01'),
      Buffer.from('M'),
      cstring('terminating connection due to administrator command'),
      Buffer.from([0]),
    ]),
  );

/** A Postgres that trusts any login and answers every simple query with no rows. */
function fakePostgres(): { server: Server; sessions: Socket[] } {
  const sessions: Socket[] = [];
  const server = createServer((socket) => {
    sessions.push(socket);
    let started = false;
    let buffered = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      for (;;) {
        if (!started) {
          if (buffered.length < 4) return;
          const length = buffered.readInt32BE(0);
          if (buffered.length < length) return;
          buffered = buffered.subarray(length);
          started = true;
          socket.write(Buffer.concat([authenticationOk(), readyForQuery()]));
          continue;
        }
        if (buffered.length < 5) return;
        const type = String.fromCharCode(buffered[0]!);
        const length = buffered.readInt32BE(1);
        if (buffered.length < length + 1) return;
        buffered = buffered.subarray(length + 1);
        if (type === 'Q') socket.write(Buffer.concat([message('C', cstring('SELECT 0')), readyForQuery()]));
        if (type === 'X') socket.end();
      }
    });
  });
  return { server, sessions };
}

describe('openDatabase', () => {
  const opened: { close(): Promise<void> }[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const handle of opened.splice(0)) await handle.close();
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  });

  it('survives the database ending an idle connection, and logs it without the connection details', async () => {
    const { server, sessions } = fakePostgres();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const handle = openDatabase(`postgres://handy:s3cret-password@127.0.0.1:${port}/handy`);
    opened.push(handle);
    await handle.db.execute(sql`select 1`);
    expect(sessions).toHaveLength(1);

    sessions[0]!.end(adminShutdown());
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());

    const lines = logged.mock.calls.map((call) => call.map(String).join(' '));
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        about: 'database pool',
        message: 'error: terminating connection due to administrator command',
        error: 'error: terminating connection due to administrator command',
        code: '57P01',
      },
    ]);
    expect(lines.join('\n')).not.toContain('s3cret-password');

    await handle.db.execute(sql`select 1`);
    expect(sessions).toHaveLength(2);
  });

  // The error sweep's 57P01 burst: a Neon restart ends every session at once, including one a
  // transaction holds between its queries, which the pool does not listen to.
  it('survives the database ending a connection a transaction holds, and fails only that transaction', async () => {
    const { server, sessions } = fakePostgres();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const handle = openDatabase(`postgres://handy:s3cret-password@127.0.0.1:${port}/handy`);
    opened.push(handle);
    const held = handle.db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      sessions[0]!.end(adminShutdown());
      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
      await tx.execute(sql`select 1`);
    });

    await expect(held).rejects.toThrow();
    const lines = logged.mock.calls.map((call) => call.map(String).join(' '));
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        about: 'database pool',
        message: 'error: terminating connection due to administrator command',
        error: 'error: terminating connection due to administrator command',
        code: '57P01',
      },
    ]);
    expect(lines.join('\n')).not.toContain('s3cret-password');

    await handle.db.execute(sql`select 1`);
    expect(sessions).toHaveLength(2);
  });

  // The sweep names each ended connection by its holder: the api's listener is err-1e8924d1 alone.
  it('reports the database ending the event listener’s connection once, as the event listener', async () => {
    const { server, sessions } = fakePostgres();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const handle = openDatabase(`postgres://handy:invented@127.0.0.1:${port}/handy`);
    opened.push(handle);
    const listener = listenToEvents(handle.pool, () => undefined);
    try {
      await vi.waitFor(() => expect(sessions).toHaveLength(1));
      sessions[0]!.end(adminShutdown());
      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    } finally {
      listener.close();
    }

    expect(logged.mock.calls.map((call) => JSON.parse(call.map(String).join(' ')) as unknown)).toEqual([
      {
        about: 'event listener',
        message: 'error: terminating connection due to administrator command',
        error: 'error: terminating connection due to administrator command',
        code: '57P01',
      },
    ]);
  });
});

/** A Postgres that agrees to TLS, then hangs up at the client's first TLS message. */
function tlsRefusingPostgres(): Server {
  return createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write('S');
      socket.once('data', () => socket.destroy());
    });
  });
}

// The production DATABASE_URL keeps sslmode=require (docs/deploy.md). pg 8 reads it as verify-full and
// warns at every start that pg 9 will not; the error sweep found that warning on every api and worker
// start. The pools must still check the certificate and host name as they do today.
describe('the SSL mode of the production pools', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  });

  it('connects with the certificate and host name checked, and pg warns of no SSL mode', async () => {
    const server = tlsRefusingPostgres();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const url = `postgres://handy:invented@127.0.0.1:${port}/handy?sslmode=require&channel_binding=require`;
    // pg warns once per process, so every pool the api and worker open is opened in this one test:
    // the first pool that hands pg an ambiguous mode is the one that warns.
    const warned = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const handshakes = vi.spyOn(tls, 'connect');

    const handle = openDatabase(url);
    const system = openSystemPool(url);
    await expect(runMigrations(url)).rejects.toThrow();
    await expect(handle.db.execute(sql`select 1`)).rejects.toThrow();
    await expect(system.query('select 1')).rejects.toThrow();
    await Promise.all([handle.close(), system.end()]);

    expect(warned.mock.calls.map(([warning]) => String(warning)).filter((w) => /SSL mode/i.test(w))).toEqual(
      [],
    );
    expect(handshakes).toHaveBeenCalledTimes(3);
    for (const [options] of handshakes.mock.calls) {
      const checks = options as tls.ConnectionOptions;
      expect(checks.rejectUnauthorized).not.toBe(false);
      expect(checks.checkServerIdentity).toBeUndefined();
      expect(checks.host).toBe('127.0.0.1');
    }
  });
});
