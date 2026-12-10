/**
 * What the two balance alarms share (./credit-alarm.ts for OpenRouter, ./service-balance.ts for
 * Twilio and Deepgram): the WhatsApp to the owner and Ben, and the words of the push backup that
 * follows when WhatsApp did not reach anyone or cannot be trusted to (./call-alert.ts).
 */
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { staffParty } from './waiting-notice';

/** A day runs from 08:00 UTC, so the daily repeat is never sent at midnight. */
const DAY_STARTS_MS = 8 * 60 * 60_000;
/** How many times a day one person's message is tried at a level when it does not go. */
const MAX_TRIES = 12;

export const balanceDay = (now: Date): string =>
  new Date(now.getTime() - DAY_STARTS_MS).toISOString().slice(0, 10);

/** The push's words, the same for every service. */
export const balancePushWords = (service: string, left: string, out: boolean) => ({
  title: out ? `${service} is out of credit` : `${service} balance is low: ${left}`,
  body: `Handy's ${service} balance is ${left}. Top up the account to avoid disruption to Handy's service.`,
  urgent: out,
});

/**
 * Send the owner and Ben one WhatsApp each; true when either was told. `keyPrefix` names the alarm,
 * day and level, so a retry of a message that did not go is the gate's duplicate and the next try
 * is a fresh send.
 */
export async function warnOwnerAndBen(
  db: Database,
  context: BusinessContext,
  deps: GateDeps,
  keyPrefix: string,
  message: (toPartyId: string, idempotencyKey: string) => Parameters<typeof sendMessage>[2],
): Promise<boolean> {
  let told = false;
  for (const step of ['owner', 'approver'] as const) {
    const toPartyId = await withBusiness(db, context, (scope) => staffParty(scope, step));
    if (!toPartyId) continue;
    let result: SendResult;
    let tries = 0;
    // The gate answers a key it has seen from its record, so each pass skips the tries that failed.
    do
      result = await sendMessage(db, context, message(toPartyId, `${keyPrefix}:${toPartyId}:${tries}`), deps);
    while (
      result.duplicate &&
      (result.outcome === 'failed' || result.outcome === 'refused') &&
      ++tries < MAX_TRIES
    );
    told ||= result.outcome === 'sent';
  }
  return told;
}
