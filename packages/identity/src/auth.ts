import { isUuid, refuseProductionHost, type LoginProvider } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { resolveLogin } from './logins';
import type { Principal } from './permissions';
import { loadPrincipal } from './roles';

/** What an auth library proves about a credential: whose login it is at the provider, and until when. */
export interface AuthIdentity {
  provider: LoginProvider;
  /** The provider's id for the login (a Clerk user id). */
  subject: string;
  expiresAt: Date;
  /** The email addresses and phone numbers the provider has verified for this login. */
  verifiedContacts?: readonly string[];
}

/**
 * THE AUTH SEAM. The one interface an auth library sits behind: it turns the credential a request
 * carries (a session cookie, a bearer token) into the login it proves, or null. It answers null for
 * a credential it does not accept and throws only when it could not check.
 *
 * The library is identity only. Which party that login is in a business is this package's record
 * (`login_identities`, written by invitation), and what they may do is their role assignments; the
 * library is never asked about either. The adapter in use is Clerk (`createClerkAuthProvider`).
 */
export interface AuthProvider {
  authenticate(credential: string): Promise<AuthIdentity | null>;
}

/** What a request offers: a credential, and the business it says it is acting in. */
export interface AuthRequest {
  credential: string | null | undefined;
  businessId: string | null | undefined;
}

/**
 * The principal behind a request, or null. Null for no credential, one the provider does not accept,
 * a session that has run out, no business named, and a login that business has not linked to a
 * party: signing up at the provider makes nobody here. The principal carries the roles the party
 * holds, which may be none; there is no default role.
 */
export async function authenticate(
  db: Database,
  provider: AuthProvider,
  request: AuthRequest,
  now: Date = new Date(),
): Promise<Principal | null> {
  const { credential, businessId } = request;
  if (!credential || !isUuid(businessId)) return null;
  const identity = await provider.authenticate(credential);
  if (!identity || !(identity.expiresAt.getTime() > now.getTime())) return null;
  return withBusiness(db, { businessId }, async (scope) => {
    const partyId = await resolveLogin(scope, identity);
    return partyId ? loadPrincipal(scope, partyId) : null;
  });
}

/**
 * An auth provider for tests and local development: a fixed table of credentials, in memory, with no
 * keys and no network. It refuses to be built in production, where a table of known tokens would be
 * a way in.
 */
export function createStubAuthProvider(
  identities: Readonly<Record<string, AuthIdentity>>,
  env: NodeJS.ProcessEnv = process.env,
): AuthProvider {
  refuseProductionHost('the stub auth provider', env);
  const table = new Map(Object.entries(identities));
  return { authenticate: async (credential) => table.get(credential) ?? null };
}
