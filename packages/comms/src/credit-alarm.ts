/**
 * THE CREDIT ALARM (ruling 198): the owner and Ben are told before the OpenRouter account every
 * model call is paid from runs dry. The worker reads the balance on a clock and hands it here.
 *
 * A WhatsApp and never a text message (the captain, 6 Dec 2026). Outside a person's 24-hour window
 * it needs the approved template `credit_alarm_v2` configured in `comms.approved_templates`; until
 * then it reaches only someone who has written on WhatsApp in the last day, and the gate refuses
 * the rest. The template must be one Meta files as utility: Meta held back every send of the
 * marketing-filed `credit_alarm_v1`, so the owner was never told (7 Dec 2026). It goes at whatever
 * hour the balance falls below a level, and again each morning while it stays there. When no
 * WhatsApp reaches anyone, a push goes to the call alert's keys instead (./call-alert.ts), as for
 * Twilio and Deepgram (./service-balance.ts).
 *
 * Proved by credit-alarm.test.ts.
 */
import { CREDIT_ALARM_TEMPLATE, PROPOSED_TEMPLATES, systemActor } from '@handy-os/contracts';
import type { BusinessContext, Database } from '@handy-os/db';
import { balanceDay, balancePushWords, warnOwnerAndBen } from './balance-notice';
import { sendBalanceAlert, type CallAlertDeps } from './call-alert';
import type { GateDeps } from './gate';

/** In US dollars, lowest first. OpenRouter already refuses to read videos below $1. */
const LEVELS_USD = [3, 10];

/** Tell the owner and Ben that `remainingUsd` is left, if that is low. Throws when nobody was told. */
export async function alarmLowCredit(
  db: Database,
  context: BusinessContext,
  remainingUsd: number,
  deps: GateDeps & Pick<CallAlertDeps, 'push'>,
): Promise<void> {
  const level = LEVELS_USD.find((usd) => remainingUsd < usd);
  if (level === undefined) return;
  const now = (deps.now ?? (() => new Date()))();
  const day = balanceDay(now);
  const left = `$${Math.max(0, remainingUsd).toFixed(2)}`;
  const told = await warnOwnerAndBen(db, context, deps, `credit_alarm:${day}:${level}`, (toPartyId, key) => ({
    sender: 'system.credit_alarm',
    approver: systemActor('credit_alarm'),
    toPartyId,
    channel: 'whatsapp',
    body: PROPOSED_TEMPLATES[CREDIT_ALARM_TEMPLATE]!.body.replace('{{1}}', left),
    template: { id: CREDIT_ALARM_TEMPLATE, variables: { '1': left } },
    idempotencyKey: key,
  }));
  if (told) return;
  const backup = await sendBalanceAlert(
    db,
    context,
    { service: 'OpenRouter', level, day, ...balancePushWords('OpenRouter', left, false) },
    deps,
  );
  if (backup !== 'sent' && backup !== 'already_sent')
    throw new Error(`OpenRouter credit is down to ${left} and nobody could be texted`);
}
