/**
 * The WhatsApp typing indicator for the desk's own reply. It is not a message, so it takes none of
 * the gate's send path, but it keeps the checks that decide whether the desk may reach this person:
 * an opt-out, the desk sender's switch, and a person holding the conversation each bar it as they
 * bar the reply, so a message the desk will not answer never shows read ticks. Staging reaches only
 * its allowlist (the staging provider wrapper refuses any other number). It only ever answers a
 * WhatsApp message the customer sent, and a failure is returned, never thrown: the reply must not
 * wait on it.
 */
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { addressesOfParty, optOutBarring } from '@handy-os/identity';
import { conversationControl, conversationOf } from './conversations';
import { switchedOn, type GateDeps } from './gate';
import { isSwitchable, senderEntry } from './sender-registry';

export type TypingResult = { outcome: 'shown' | 'skipped' | 'failed'; error?: string };

export async function showTyping(
  db: Database,
  context: BusinessContext,
  deps: Pick<GateDeps, 'providers'>,
  request: { toPartyId: string; messageId: string },
): Promise<TypingResult> {
  const show = deps.providers.messaging.showTyping;
  if (!show) return { outcome: 'skipped' };
  try {
    const entry = senderEntry('agent.desk')!;
    const to = await withBusiness(db, context, async (scope) => {
      if (isSwitchable(entry) && !(await switchedOn(scope, 'agent.desk'))) return null;
      if (await optOutBarring(scope, request.toPartyId, entry.purpose, entry)) return null;
      const conversation = await conversationOf(scope, request.toPartyId);
      if (conversation) {
        const contact = await conversationControl(scope, conversation.conversationId);
        if (contact.control === 'human' || contact.humanHoldsThread) return null;
      }
      const addresses = await addressesOfParty(scope, request.toPartyId);
      return addresses.find((a) => a.kind === 'phone_e164')?.value ?? null;
    });
    if (!to) return { outcome: 'skipped' };
    await show.call(deps.providers.messaging, { to, messageId: request.messageId });
    return { outcome: 'shown' };
  } catch (error) {
    return { outcome: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}
