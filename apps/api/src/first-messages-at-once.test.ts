/**
 * A new sender's first messages arriving at once, as WhatsApp delivers two photos sent together:
 * two signed webhooks in the same second from a number nobody holds yet. A bug fix: production
 * answered the second of such a pair with an error (Twilio's 11200), no second delivery came, and
 * that photo was lost. Real PostgreSQL, because the two deliveries are two sessions.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders, signTwilio } from '@handy-os/comms/testing';
import type { Database } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createChannelRoutes } from './webhooks';

const BASE = 'https://api.handy.example.invalid';
const TOKEN = 'first-messages-twilio-token';
const NEW_SENDER = '+447700900555';
const ACCOUNT = 'AC0123456789abcdef0123456789abcdef';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await realPostgres('first_messages_at_once');
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(async () => t?.close());

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** The database, with the first transaction held open after its work until `release`, uncommitted. */
function holdingFirstCommit(db: Database) {
  const reached = latch();
  const released = latch();
  let held = false;
  const holding = new Proxy(db, {
    get(target, key) {
      if (key === 'transaction')
        return (
          work: Parameters<Database['transaction']>[0],
          config?: Parameters<Database['transaction']>[1],
        ) =>
          target.transaction(async (tx) => {
            const result = await work(tx);
            if (!held) {
              held = true;
              reached.release();
              await released.promise;
            }
            return result;
          }, config);
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: holding, reached: reached.promise, release: released.release };
}

const blockedSessions = async () =>
  (
    await t.admin<{ n: number }>(
      'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
    )
  )[0]!.n;

it('records both photos a new sender sends together, and answers each delivery 200', async () => {
  const holding = holdingFirstCommit(t.db);
  const errors: unknown[] = [];
  const routes = createChannelRoutes({
    db: holding.db,
    publicBaseUrl: BASE,
    providersFor: () => createFakeProviders(),
    secretsFor: () => ({ twilioAuthToken: TOKEN }),
    onError: (error) => errors.push(error),
  });
  const photo = (n: number) => {
    const messageSid = `MM${String(n).repeat(32)}`;
    const path = `/webhooks/twilio/${business.businessId}/messages`;
    const body = new URLSearchParams({
      From: `whatsapp:${NEW_SENDER}`,
      To: `whatsapp:${business.businessPhone}`,
      Body: '',
      ProfileName: 'Robin Example',
      MessageSid: messageSid,
      NumMedia: '1',
      MediaContentType0: 'image/jpeg',
      MediaUrl0: `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages/${messageSid}/Media/ME${String(n).repeat(32)}`,
    }).toString();
    return routes(
      new Request(`http://internal${path}`, {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilio(TOKEN, `${BASE}${path}`, body),
        },
      }),
    );
  };

  const first = photo(1);
  await Promise.race([holding.reached, first]);
  const second = photo(2);
  try {
    // The second delivery reached the sender's record while the first had not committed.
    await expect.poll(blockedSessions, { timeout: 10_000, interval: 25 }).toBeGreaterThan(0);
  } finally {
    holding.release();
  }
  const answers = await Promise.all([first, second]);

  expect(errors).toEqual([]);
  expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
  const recorded = await t.admin<{ parties: number; conversations: number; turns: number; photos: number }>(
    `select count(distinct i.party_id)::int parties, count(distinct t.conversation_id)::int conversations,
            count(*)::int turns, sum(jsonb_array_length(t.media))::int photos
       from turns t join party_identifiers i on i.business_id = t.business_id and i.id = t.party_identifier_id
      where t.business_id = $1 and i.value = $2 and t.direction = 'inbound'`,
    [business.businessId, NEW_SENDER],
  );
  expect(recorded).toEqual([{ parties: 1, conversations: 1, turns: 2, photos: 2 }]);
});
