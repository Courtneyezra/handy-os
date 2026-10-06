/**
 * The development API: the real app over an in-memory database of invented people, with a fixed
 * table of logins in place of Clerk. No keys, no network, and nothing that outlives the process.
 *
 * It exists so the web app can be run and looked at before any hosting or login is configured. It
 * refuses to be built in production, where a list of working credentials would be a way in.
 */
import { DEV_LOGINS_PATH, systemActor, type DevLogins } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { Hono } from 'hono';
import { createApp } from './app';
import { seedDashboardFixtures } from './fixtures';

const DEV = systemActor('dev-server');
/** A development session does not run out while the process lives. */
const FAR_FUTURE = new Date('2099-01-01T00:00:00Z');

export interface DevApp {
  app: Hono;
  logins: DevLogins['logins'];
  close(): Promise<void>;
}

export async function createDevApp(env: NodeJS.ProcessEnv = process.env): Promise<DevApp> {
  if (env.NODE_ENV === 'production')
    throw new Error('the development API is for local development, never production');

  const database = await createTestDatabase();
  const seeded = await seedTestBusinesses(database.db);
  await seedDashboardFixtures(database.db, seeded.first);
  await seedDashboardFixtures(database.db, seeded.second);

  const { businessId, parties } = seeded.first;
  const people = [
    {
      label: 'Handyman',
      credential: 'dev-handyman',
      partyId: parties.contractor,
      subject: 'user_devhandyman',
    },
    {
      label: 'Ben (operations)',
      credential: 'dev-operator',
      partyId: parties.operator,
      subject: 'user_devoperator',
    },
    { label: 'Founder', credential: 'dev-owner', partyId: parties.owner, subject: 'user_devowner' },
  ];
  const identities: Record<string, AuthIdentity> = {};
  await withBusiness(database.db, { businessId }, async (scope) => {
    for (const person of people) {
      await linkLogin(scope, {
        partyId: person.partyId,
        provider: 'clerk',
        subject: person.subject,
        by: DEV,
      });
      identities[person.credential] = { provider: 'clerk', subject: person.subject, expiresAt: FAR_FUTURE };
    }
  });

  const logins = people.map(({ label, credential }) => ({ label, credential, businessId }));
  const app = new Hono();
  app.get(DEV_LOGINS_PATH, (c) => c.json({ logins } satisfies DevLogins));
  app.route(
    '/',
    createApp({
      auth: {
        db: database.db,
        provider: createStubAuthProvider(identities, env),
        clerkWebhookSigningSecret: null,
      },
    }),
  );
  return { app, logins, close: () => database.close() };
}
