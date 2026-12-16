/**
 * The Clerk adapter: the hosted login behind the auth seam.
 *
 * Clerk proves who is signing in and nothing else. Three things here, none of which reaches the
 * network or needs Clerk's secret key:
 *
 *   - `createClerkAuthProvider` verifies a Clerk session token against the instance's public key,
 *     which is configured, not fetched.
 *   - `verifyClerkWebhook` checks the signature Clerk (through Svix) puts on a webhook.
 *   - `applyClerkWebhook` binds an invited person's new Clerk user to the invitation it was sent
 *     with. A Clerk user with no invitation is nobody here.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { CLERK_METADATA_KEY, isUuid, systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { errors, importSPKI, jwtVerify, type JWTPayload } from 'jose';
import type { AuthProvider } from './auth';
import { claimLogin, type ClaimOutcome } from './logins';

// ---------------------------------------------------------------- configuration

export interface ClerkConfig {
  /** The instance's public key: the PEM Clerk shows as the "JWKS public key". */
  publicKey: string;
  /** The origins a session token may have been issued to (its `azp`): the web app's own. */
  authorizedParties: readonly string[];
  webhookSigningSecret: string;
}

export class ClerkConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClerkConfigError';
  }
}

const ENV = {
  jwtKey: 'CLERK_JWT_KEY',
  authorizedParties: 'CLERK_AUTHORIZED_PARTIES',
  webhookSigningSecret: 'CLERK_WEBHOOK_SIGNING_SECRET',
} as const;

/**
 * Read the Clerk configuration from the environment:
 *
 *   CLERK_JWT_KEY                 the instance's public key as PEM
 *   CLERK_AUTHORIZED_PARTIES      the web app's origins, comma-separated
 *   CLERK_WEBHOOK_SIGNING_SECRET  the signing secret of the webhook endpoint (whsec_...)
 *
 * In production every one is required, and a missing one stops the process at startup with its name.
 * Elsewhere, none set means no Clerk (null): tests and local development run on the stub provider.
 * Some set and some not is a mistake anywhere, and is refused.
 */
export function loadClerkConfig(env: NodeJS.ProcessEnv = process.env): ClerkConfig | null {
  const read = (name: string) => env[name]?.trim() || null;
  const jwtKey = read(ENV.jwtKey);
  const authorizedParties = (read(ENV.authorizedParties) ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const webhookSigningSecret = read(ENV.webhookSigningSecret);

  const production = env.NODE_ENV === 'production';
  const anySet = Boolean(jwtKey || authorizedParties.length || webhookSigningSecret);
  if (!production && !anySet) return null;

  const missing: string[] = [];
  if (!jwtKey) missing.push(ENV.jwtKey);
  if (!authorizedParties.length) missing.push(ENV.authorizedParties);
  if (!webhookSigningSecret) missing.push(ENV.webhookSigningSecret);
  if (missing.length) {
    throw new ClerkConfigError(
      `Clerk is not fully configured: set ${missing.join(', ')}. ` +
        (production
          ? 'Nobody can sign in without them, so the process will not start.'
          : 'Set all of them, or none to run without Clerk.'),
    );
  }
  return {
    // A PEM in an environment variable usually arrives with its line breaks escaped.
    publicKey: jwtKey!.replace(/\\n/g, '\n'),
    authorizedParties,
    webhookSigningSecret: webhookSigningSecret!,
  };
}

// ---------------------------------------------------------------- session tokens

export interface ClerkAuthOptions {
  /** The clock, for tests. */
  now?: () => Date;
  /** How far the issuer's clock may differ from ours, in seconds. */
  clockToleranceSeconds?: number;
}

/**
 * The auth provider that accepts Clerk session tokens.
 *
 * A token is accepted when it is signed (RS256) by the configured key, is inside its lifetime, is a
 * session token (it names a user and a session), is for an active session, and, when it says which
 * origin it was issued to, that origin is one of ours. Anything else is null. Nothing is fetched:
 * the key is the one configured.
 *
 * It answers only whose login the token is. It is never asked what that person may do.
 */
export function createClerkAuthProvider(
  config: Pick<ClerkConfig, 'publicKey' | 'authorizedParties'>,
  options: ClerkAuthOptions = {},
): AuthProvider {
  const { now = () => new Date(), clockToleranceSeconds = 5 } = options;
  // Imported once, on first use; a key that is not a key fails every check loudly, not silently.
  let imported: ReturnType<typeof importSPKI> | undefined;

  return {
    async authenticate(credential) {
      imported ??= importSPKI(config.publicKey, 'RS256');
      const key = await imported;
      let claims: JWTPayload;
      try {
        ({ payload: claims } = await jwtVerify(credential, key, {
          algorithms: ['RS256'],
          requiredClaims: ['exp', 'sub', 'sid'],
          clockTolerance: clockToleranceSeconds,
          currentDate: now(),
        }));
      } catch (thrown) {
        // The key is ours and imported; whatever jose refuses now is the token: not one, not signed by
        // our key, expired, not yet valid, or asking for something jose does not support.
        if (thrown instanceof errors.JOSEError) return null;
        throw thrown;
      }
      const { sub, exp, sid, azp, sts } = claims;
      if (typeof sub !== 'string' || !sub || typeof sid !== 'string' || !sid) return null;
      if (typeof exp !== 'number') return null;
      // A session that still has a step to finish at Clerk is not signed in.
      if (sts !== undefined && sts !== 'active') return null;
      // A token issued to another site's origin is that site's, not ours.
      if (azp !== undefined && !(typeof azp === 'string' && config.authorizedParties.includes(azp)))
        return null;
      // Clerk's session token carries a contact only when the instance's session token template
      // adds `email` and `phone_number` with their `_verified` flags (docs/deploy.md).
      const verifiedContacts = [
        ...(claims.email_verified === true && typeof claims.email === 'string' ? [claims.email] : []),
        ...(claims.phone_number_verified === true && typeof claims.phone_number === 'string'
          ? [claims.phone_number]
          : []),
      ];
      return { provider: 'clerk', subject: sub, expiresAt: new Date(exp * 1000), verifiedContacts };
    },
  };
}

// ---------------------------------------------------------------- webhooks

/** No signing secret is configured, so no webhook can be told from a forgery: every one is refused. */
export class ClerkWebhookNotConfiguredError extends Error {
  constructor() {
    super(`Clerk webhooks are refused: ${ENV.webhookSigningSecret} is not set`);
    this.name = 'ClerkWebhookNotConfiguredError';
  }
}

export class ClerkWebhookVerificationError extends Error {
  constructor(message: string) {
    super(`Clerk webhook refused: ${message}`);
    this.name = 'ClerkWebhookVerificationError';
  }
}

export interface ClerkWebhookDelivery {
  /** The endpoint's signing secret. Missing, and the delivery is refused. */
  secret: string | null | undefined;
  /** The `svix-id`, `svix-timestamp` and `svix-signature` headers. */
  id: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  /** The request body exactly as it arrived: the signature is over these bytes. */
  body: string;
}

export interface ClerkWebhookEvent {
  /** The delivery's id (`svix-id`): the same for every retry of one message. */
  deliveryId: string;
  type: string;
  data: Record<string, unknown>;
}

/** How old or how far ahead a delivery's timestamp may be: Svix's own five minutes. */
const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;
const SECRET_PREFIX = 'whsec_';

/**
 * Check a webhook is Clerk's and read it. Clerk signs through Svix: an HMAC-SHA256, keyed with the
 * endpoint's secret, over `<svix-id>.<svix-timestamp>.<body>`. The body is parsed only after the
 * signature holds. Throws `ClerkWebhookNotConfiguredError` with no secret, and
 * `ClerkWebhookVerificationError` for a delivery that is unsigned, mis-signed, stale or unreadable.
 */
export function verifyClerkWebhook(
  delivery: ClerkWebhookDelivery,
  now: Date = new Date(),
): ClerkWebhookEvent {
  const secret = delivery.secret?.trim();
  if (!secret) throw new ClerkWebhookNotConfiguredError();
  const { id, timestamp, signature, body } = delivery;
  if (!id || !timestamp || !signature)
    throw new ClerkWebhookVerificationError('a signature header is missing');

  if (!/^\d{1,15}$/.test(timestamp)) throw new ClerkWebhookVerificationError('the timestamp is not a time');
  const age = Math.abs(now.getTime() / 1000 - Number(timestamp));
  if (age > WEBHOOK_TOLERANCE_SECONDS)
    throw new ClerkWebhookVerificationError('the timestamp is outside the tolerance');

  const key = Buffer.from(
    secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret,
    'base64',
  );
  if (!key.length) throw new ClerkWebhookNotConfiguredError();
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
  // The header may carry several signatures (a secret being rotated); one must match.
  const matches = signature.split(' ').some((candidate) => {
    const [version, value] = candidate.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) throw new ClerkWebhookVerificationError('the signature does not match');

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new ClerkWebhookVerificationError('the body is not JSON');
  }
  const event = parsed as { type?: unknown; data?: unknown } | null;
  if (!event || typeof event.type !== 'string' || !event.data || typeof event.data !== 'object')
    throw new ClerkWebhookVerificationError('the body is not an event');
  return { deliveryId: id, type: event.type, data: event.data as Record<string, unknown> };
}

// The key the pointer travels under is the contract's: the web app reads the same metadata.
export { CLERK_METADATA_KEY };

/**
 * The public metadata to put on the Clerk invitation for a login invitation (`inviteLogin`). Clerk
 * copies an invitation's public metadata onto the user who accepts it, and only Clerk's backend API
 * can write it, so it comes back on the `user.created` webhook naming the invitation being claimed.
 * It is a pointer and grants nothing: the invitation row decides.
 */
export function clerkInvitationMetadata(invitation: { businessId: string; loginId: string }): {
  [CLERK_METADATA_KEY]: { businessId: string; loginId: string };
} {
  return { [CLERK_METADATA_KEY]: { businessId: invitation.businessId, loginId: invitation.loginId } };
}

/** The email addresses and phone numbers a `user.created` event says Clerk verified. */
function verifiedContactsOf(user: Record<string, unknown>): string[] {
  const contacts: string[] = [];
  for (const [list, field] of [
    ['email_addresses', 'email_address'],
    ['phone_numbers', 'phone_number'],
  ] as const) {
    const entries = user[list];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries as Record<string, unknown>[]) {
      const verification = entry?.verification as { status?: unknown } | null | undefined;
      const value = entry?.[field];
      if (verification?.status === 'verified' && typeof value === 'string') contacts.push(value);
    }
  }
  return contacts;
}

const CLERK_WEBHOOK_ACTOR = systemActor('clerk-webhook');

/** What a verified webhook came to. `ignored`: not an event, or not a user, that means anything here. */
export type ClerkWebhookOutcome = ClaimOutcome | 'ignored';

/**
 * Act on a verified Clerk webhook. A new user that carries an invitation's pointer claims
 * that invitation (once; a retry changes nothing). Every other user is ignored: nothing is created
 * for a sign-up nobody invited. A role follows only an invitation that carries one, claimed by a login
 * the provider verified (`claimLogin`).
 */
export async function applyClerkWebhook(
  db: Database,
  event: ClerkWebhookEvent,
  now: Date = new Date(),
): Promise<ClerkWebhookOutcome> {
  if (event.type !== 'user.created') return 'ignored';
  const subject = event.data.id;
  const metadata = event.data.public_metadata;
  if (typeof subject !== 'string' || !subject || !metadata || typeof metadata !== 'object') return 'ignored';
  const pointer = (metadata as Record<string, unknown>)[CLERK_METADATA_KEY];
  if (!pointer || typeof pointer !== 'object') return 'ignored';
  const { businessId, loginId } = pointer as { businessId?: unknown; loginId?: unknown };
  if (!isUuid(businessId) || !isUuid(loginId)) return 'ignored';
  const verifiedContacts = verifiedContactsOf(event.data);
  return withBusiness(db, { businessId }, (scope) =>
    claimLogin(
      scope,
      { loginId, provider: 'clerk', subject, by: CLERK_WEBHOOK_ACTOR, verifiedContacts },
      now,
    ),
  );
}
