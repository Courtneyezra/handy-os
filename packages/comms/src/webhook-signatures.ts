/**
 * Provider webhook signatures, checked over the body exactly as it arrived.
 *
 * Both checks fail closed. With no secret nothing verifies: an unset secret is a refusal, never a
 * pass (handyservices-app's Meta check passed everything when its secret was unset, and its Twilio
 * WhatsApp and voice webhooks checked nothing). The comparison is constant-time.
 *
 * Each `sign*` function is the provider's own published scheme and exists so tests can make a
 * signed request without a provider; the `verify*` beside it accepts nothing else.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A form-encoded body's fields, as Twilio signs them: every key in order, each with its values. */
function formFields(rawBody: string): Array<[string, string]> {
  return [...new URLSearchParams(rawBody).entries()];
}

/**
 * Twilio's `X-Twilio-Signature` for a form-encoded POST: HMAC-SHA1, keyed with the account's auth
 * token, over the full URL Twilio called followed by every field's name and value, fields sorted
 * by name; base64.
 */
export function signTwilio(authToken: string, url: string, rawBody: string): string {
  const fields = formFields(rawBody);
  const names = [...new Set(fields.map(([name]) => name))].sort();
  let signed = url;
  for (const name of names) {
    const values = [...new Set(fields.filter(([n]) => n === name).map(([, v]) => v))].sort();
    for (const value of values) signed += name + value;
  }
  return createHmac('sha1', authToken).update(Buffer.from(signed, 'utf8')).digest('base64');
}

export interface TwilioSigned {
  /** The account's auth token. Missing or empty: nothing verifies. */
  authToken: string | null | undefined;
  /** The full URL Twilio was told to call, query string included: never one built from a request header. */
  url: string;
  /** The body as it arrived, undecoded. */
  rawBody: string;
  /** The `X-Twilio-Signature` header. */
  signature: string | null | undefined;
}

export function verifyTwilioSignature(signed: TwilioSigned): boolean {
  if (!signed.authToken || !signed.signature) return false;
  const expected = signTwilio(signed.authToken, signed.url, signed.rawBody);
  return sameBytes(Buffer.from(expected, 'utf8'), Buffer.from(signed.signature.trim(), 'utf8'));
}

/** How far a Svix timestamp may be from now, either way. An older request replayed is refused. */
export const SVIX_TOLERANCE_SECONDS = 5 * 60;

function svixKey(secret: string): Buffer {
  return Buffer.from(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret, 'base64');
}

/**
 * A Svix signature (Resend signs its webhooks with Svix): HMAC-SHA256, keyed with the base64 part
 * of the endpoint's `whsec_` secret, over `<id>.<timestamp>.<body>`; base64, behind `v1,`.
 */
export function signSvix(secret: string, id: string, timestampSeconds: number, rawBody: string): string {
  const mac = createHmac('sha256', svixKey(secret)).update(`${id}.${timestampSeconds}.${rawBody}`, 'utf8');
  return `v1,${mac.digest('base64')}`;
}

export interface SvixSigned {
  /** The endpoint's signing secret (`whsec_...`). Missing or empty: nothing verifies. */
  secret: string | null | undefined;
  /** The `svix-id`, `svix-timestamp` and `svix-signature` headers. */
  id: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  rawBody: string;
  now?: Date;
}

export function verifySvixSignature(signed: SvixSigned): boolean {
  if (!signed.secret || !signed.id || !signed.timestamp || !signed.signature) return false;
  if (!svixKey(signed.secret).length) return false;
  if (!/^\d{1,12}$/.test(signed.timestamp)) return false;
  const at = Number(signed.timestamp);
  const now = Math.floor((signed.now ?? new Date()).getTime() / 1000);
  if (Math.abs(now - at) > SVIX_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(signSvix(signed.secret, signed.id, at, signed.rawBody), 'utf8');
  // The header may carry several signatures, space separated, while a secret is being rotated.
  return signed.signature
    .split(/\s+/)
    .filter(Boolean)
    .some((candidate) => sameBytes(expected, Buffer.from(candidate, 'utf8')));
}
