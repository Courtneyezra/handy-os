/**
 * THE CREDIT ALARM (ruling 198): the owner and Ben are told before the OpenRouter account every
 * model call is paid from runs dry. The worker reads the balance on a clock and hands it here.
 *
 * A WhatsApp and never a text message (the captain, 6 Dec 2026). Outside a person's 24-hour window
 * it needs the approved template `credit_alarm_v2` configured in `comms.approved_templates`; until
 * then it reaches only someone who has written on WhatsApp in the last day, and the gate refuses
 * the rest. The template must be one Meta files as utility: Meta held back every send of the
 * marketing-filed `credit_alarm_v1`, so the owner was never told (7 Dec 2026). It goes at whatever
 * hour the balance falls below a level, and again each morning while it stays there.
 *
 * Proved by credit-alarm.test.ts.
 */
import { CREDIT_ALARM_TEMPLATE, PROPOSED_TEMPLATES, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { staffParty } from './waiting-notice';

/** In US dollars, lowest first. OpenRouter already refuses to read videos below $1. */
const LEVELS_USD = [3, 10];
/** A day runs from 08:00 UTC, so the daily repeat is never sent at midnight. */
const DAY_STARTS_MS = 8 * 60 * 60_000;
/** How many times a day one person's message is tried at a level when it does not go. */
const MAX_TRIES = 12;

/** Tell the owner and Ben that `remainingUsd` is left, if that is low. Throws when neither was told. */
export async function alarmLowCredit(
  db: Database,
  context: BusinessContext,
  remainingUsd: number,
  deps: GateDeps,
): Promise<void> {
  const level = LEVELS_USD.find((usd) => remainingUsd < usd);
  if (level === undefined) return;
  const now = (deps.now ?? (() => new Date()))();
  const day = new Date(now.getTime() - DAY_STARTS_MS).toISOString().slice(0, 10);
  const left = `$${Math.max(0, remainingUsd).toFixed(2)}`;
  let told = false;
  for (const step of ['owner', 'approver'] as const) {
    const toPartyId = await withBusiness(db, context, (scope) => staffParty(scope, step));
    if (!toPartyId) continue;
    let result: SendResult;
    let tries = 0;
    // The gate answers a key it has seen from its record, so each pass skips the tries that failed.
    do
      result = await sendMessage(
        db,
        context,
        {
          sender: 'system.credit_alarm',
          approver: systemActor('credit_alarm'),
          toPartyId,
          channel: 'whatsapp',
          body: PROPOSED_TEMPLATES[CREDIT_ALARM_TEMPLATE]!.body.replace('{{1}}', left),
          template: { id: CREDIT_ALARM_TEMPLATE, variables: { '1': left } },
          idempotencyKey: `credit_alarm:${day}:${level}:${toPartyId}:${tries}`,
        },
        deps,
      );
    while (
      result.duplicate &&
      (result.outcome === 'failed' || result.outcome === 'refused') &&
      ++tries < MAX_TRIES
    );
    told ||= result.outcome === 'sent';
  }
  if (!told) throw new Error(`OpenRouter credit is down to ${left} and nobody could be texted`);
}
