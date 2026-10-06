/**
 * A stand-in for a Clerk instance, for tests: a key pair and a webhook secret made on the spot, and
 * the two things Clerk would sign with them. No account, no keys from anywhere, no network.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { exportJWK, exportSPKI, generateKeyPair, SignJWT, type JWK } from 'jose';
import type { ClerkConfig } from './clerk';

export interface TestSessionToken {
  /** The Clerk user id. */
  subject: string;
  now?: Date;
  /** Seconds the token lives for; Clerk's are sixty. */
  lifetimeSeconds?: number;
  /** Claims to add or replace; `undefined` leaves a claim out. */
  claims?: Record<string, unknown>;
}

export interface TestWebhook {
  type: string;
  data: Record<string, unknown>;
  now?: Date;
  /** Sign with another secret, to stand for a forgery. */
  secret?: string;
}

export interface TestClerk {
  config: ClerkConfig;
  /** The same configuration as the environment variables `loadClerkConfig` reads. */
  env: Record<string, string>;
  /** The public key as a JWKS, for the configuration that takes one. */
  jwks: { keys: JWK[] };
  /** A session token as Clerk would mint one for a signed-in user. */
  sessionToken(token: TestSessionToken): Promise<string>;
  /** A webhook delivery as Clerk would send it: the raw body and its Svix headers. */
  webhook(event: TestWebhook): { body: string; headers: Record<string, string> };
}

export const TEST_ORIGIN = 'https://app.handy-os.example.invalid';

export async function createTestClerk(): Promise<TestClerk> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const pem = await exportSPKI(publicKey);
  const kid = `ins_${randomBytes(6).toString('hex')}`;
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }] };
  const webhookSigningSecret = `whsec_${randomBytes(24).toString('base64')}`;
  const config: ClerkConfig = {
    verificationKey: { pem },
    authorizedParties: [TEST_ORIGIN],
    webhookSigningSecret,
  };

  return {
    config,
    env: {
      CLERK_JWT_KEY: pem,
      CLERK_AUTHORIZED_PARTIES: TEST_ORIGIN,
      CLERK_WEBHOOK_SIGNING_SECRET: webhookSigningSecret,
    },
    jwks,
    async sessionToken({ subject, now = new Date(), lifetimeSeconds = 60, claims = {} }) {
      const issuedAt = Math.floor(now.getTime() / 1000);
      const payload: Record<string, unknown> = {
        sub: subject,
        sid: `sess_${randomBytes(6).toString('hex')}`,
        azp: TEST_ORIGIN,
        iss: 'https://clerk.handy-os.example.invalid',
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + lifetimeSeconds,
        ...claims,
      };
      for (const [claim, value] of Object.entries(payload)) if (value === undefined) delete payload[claim];
      return new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' }).sign(privateKey);
    },
    webhook({ type, data, now = new Date(), secret = webhookSigningSecret }) {
      const body = JSON.stringify({ object: 'event', type, data });
      const id = `msg_${randomUUID()}`;
      const timestamp = String(Math.floor(now.getTime() / 1000));
      const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
      const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
      return {
        body,
        headers: { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` },
      };
    },
  };
}
