/**
 * The WhatsApp typing indicator for the desk's own reply. It is not a message, so it takes none of
 * the gate's send path, but it keeps the checks that decide whether this person may be reached: an
 * opt-out bars it as it bars the reply, and staging reaches only its allowlist (the staging
 * provider wrapper refuses any other number). It only ever answers a WhatsApp message the customer
 * sent, and a failure is returned, never thrown: the reply must not wait on it.
 */
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { addressesOfParty, optOutBarring } from '@handy-os/identity';
import type { GateDeps } from './gate';
import { senderEntry } from './sender-registry';

export type TypingResult = 'shown' | 'skipped' | 'failed';

export async function showTyping(
  db: Database,
  context: BusinessContext,
  deps: Pick<GateDeps, 'providers'>,
  request: { toPartyId: string; messageId: string },
): Promise<TypingResult> {
  const show = deps.providers.messaging.showTyping;
  if (!show) return 'skipped';
  try {
    const entry = senderEntry('agent.desk')!;
    const to = await withBusiness(db, context, async (scope) => {
      if (await optOutBarring(scope, request.toPartyId, entry.purpose, entry)) return null;
      const addresses = await addressesOfParty(scope, request.toPartyId);
      return addresses.find((a) => a.kind === 'phone_e164')?.value ?? null;
    });
    if (!to) return 'skipped';
    await show.call(deps.providers.messaging, { to, messageId: request.messageId });
    return 'shown';
  } catch {
    return 'failed';
  }
}
