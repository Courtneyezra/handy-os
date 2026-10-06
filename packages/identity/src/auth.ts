import { withBusiness, type Database } from '@handy-os/db';
import type { Principal } from './permissions';
import { loadPrincipal } from './roles';

/** What an auth library proves about a request: which party it is, in which business, and until when. */
export interface AuthSession {
  businessId: string;
  partyId: string;
  expiresAt: Date;
}

/**
 * THE AUTH SEAM. The one interface an auth library sits behind: it turns the credential a request
 * carries (a session cookie, a bearer token) into a session, or null. It answers null for a
 * credential it does not accept and throws only when it could not check.
 *
 * Everything else, who the party is and what they may do, is this package's and is read from the
 * database; the library is never asked about roles. No library is chosen yet: the pull request that
 * added this seam recommends one, and adopting it is one adapter implementing this interface.
 */
export interface AuthProvider {
  authenticate(credential: string): Promise<AuthSession | null>;
}

/**
 * The principal behind a credential, or null. Null for no credential, one the provider does not
 * accept, a session that has run out, and a party the business does not hold.
 */
export async function authenticate(
  db: Database,
  provider: AuthProvider,
  credential: string | null | undefined,
  now: Date = new Date(),
): Promise<Principal | null> {
  if (!credential) return null;
  const session = await provider.authenticate(credential);
  if (!session || !(session.expiresAt.getTime() > now.getTime())) return null;
  return withBusiness(db, { businessId: session.businessId }, (scope) =>
    loadPrincipal(scope, session.partyId),
  );
}

/**
 * An auth provider for tests and local development: a fixed table of credentials. It refuses to be
 * built in production, where a table of known tokens would be a way in.
 */
export function createStubAuthProvider(
  sessions: Readonly<Record<string, AuthSession>>,
  env: NodeJS.ProcessEnv = process.env,
): AuthProvider {
  if (env.NODE_ENV === 'production')
    throw new Error('the stub auth provider is for tests and local development, never production');
  const table = new Map(Object.entries(sessions));
  return { authenticate: async (credential) => table.get(credential) ?? null };
}
