import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from './postgres';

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
});
