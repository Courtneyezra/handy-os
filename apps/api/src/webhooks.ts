/**
 * Clerk's webhook. Mounted apart from the routes: it takes the raw body, because the signature is
 * over the bytes as they arrived, and it is authenticated by that signature, not by a session.
 */
import {
  applyClerkWebhook,
  ClerkWebhookNotConfiguredError,
  ClerkWebhookVerificationError,
  verifyClerkWebhook,
} from '@handy-os/identity';
import type { Auth } from './auth';

const answer = (status: number, body: Record<string, string>) => Response.json(body, { status });

/**
 * Take one delivery from Clerk. With no signing secret configured it is refused (503) unread; one
 * that is unsigned, mis-signed or stale is refused (400). A verified delivery is acted on and
 * answered 200 with what it came to, including when it meant nothing here, so Clerk does not retry it.
 */
export async function handleClerkWebhook(
  auth: Pick<Auth, 'db' | 'clerkWebhookSigningSecret' | 'now'>,
  request: Request,
): Promise<Response> {
  if (request.method !== 'POST') return answer(405, { error: 'method_not_allowed' });
  if (!auth.clerkWebhookSigningSecret) return answer(503, { error: 'webhook_not_configured' });
  const now = auth.now?.() ?? new Date();
  let event;
  try {
    event = verifyClerkWebhook(
      {
        secret: auth.clerkWebhookSigningSecret,
        id: request.headers.get('svix-id'),
        timestamp: request.headers.get('svix-timestamp'),
        signature: request.headers.get('svix-signature'),
        body: await request.text(),
      },
      now,
    );
  } catch (thrown) {
    if (thrown instanceof ClerkWebhookNotConfiguredError)
      return answer(503, { error: 'webhook_not_configured' });
    if (thrown instanceof ClerkWebhookVerificationError) return answer(400, { error: 'invalid_signature' });
    throw thrown;
  }
  return answer(200, { outcome: await applyClerkWebhook(auth.db, event, now) });
}
