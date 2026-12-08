/**
 * THE SERVICE BALANCE ALARM: the owner and Ben are told before the prepaid Twilio or Deepgram
 * account runs dry, as OpenRouter's already is (./credit-alarm.ts, which this does not touch).
 * Twilio ran out on 8 Dec 2026 and nothing had read its balance.
 *
 * Twilio warns below 20 and below 5 in the currency Twilio reports; Deepgram below $10 and $3. The
 * WhatsApp is the account-alert template `service_balance_alarm_v1`, sent at whatever hour a level
 * is passed and again each morning while the balance stays there, as the credit alarm is.
 *
 * Twilio carries every WhatsApp, so a Twilio that is out cannot carry its own warning. A service is
 * out when its balance is 0 or less or its read is refused as a suspended account (Twilio 20005 or
 * 10001). When one is out, or when no WhatsApp could be sent, a push goes to the call alert's keys
 * through the one push door, once per service, level and day for as long as this process runs.
 * A service that cannot be read is reported and never stops the other.
 *
 * Proved by service-balance.test.ts.
 */
import { PROPOSED_TEMPLATES, SERVICE_BALANCE_ALARM_TEMPLATE, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { pushToOffice } from './call-alert';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { BalanceReadError, type ServiceBalance } from './providers/balances';
import type { PushProvider } from './providers/pushover';
import { staffParty } from './waiting-notice';

/** Lowest first, in the currency the provider reports. */
const LEVELS = { Twilio: [5, 20], Deepgram: [3, 10] } as const;
export type WatchedService = keyof typeof LEVELS;

/** Twilio's codes for a suspended account on a request. */
const SUSPENDED_CODES = [20005, 10001];
/** A day runs from 08:00 UTC, so the daily repeat is never sent at midnight. */
const DAY_STARTS_MS = 8 * 60 * 60_000;
/** How many times a day one person's message is tried at a level when it does not go. */
const MAX_TRIES = 12;

export interface ServiceBalanceDeps extends GateDeps {
  readers: Partial<Record<WatchedService, () => Promise<ServiceBalance>>>;
  push?: PushProvider | null;
  /** Backups already sent by this process, kept by the caller between passes. */
  pushed: Set<string>;
  onError: (service: WatchedService, error: unknown) => void;
}

const SIGNS: Record<string, string> = { USD: '$', GBP: '£', EUR: '€' };
const money = ({ amount, currency }: ServiceBalance) =>
  SIGNS[currency]
    ? `${amount < 0 ? '-' : ''}${SIGNS[currency]}${Math.abs(amount).toFixed(2)}`
    : `${amount.toFixed(2)} ${currency}`;

/** Read every watched service and tell the owner and Ben about each that is low. Never throws. */
export async function alarmServiceBalances(
  db: Database,
  context: BusinessContext,
  deps: ServiceBalanceDeps,
): Promise<void> {
  for (const service of Object.keys(LEVELS) as WatchedService[]) {
    const read = deps.readers[service];
    if (!read) continue;
    try {
      await watchOne(db, context, service, read, deps);
    } catch (error) {
      deps.onError(service, error);
    }
  }
}

async function watchOne(
  db: Database,
  context: BusinessContext,
  service: WatchedService,
  read: () => Promise<ServiceBalance>,
  deps: ServiceBalanceDeps,
): Promise<void> {
  let balance: ServiceBalance | null = null;
  try {
    balance = await read();
  } catch (error) {
    if (!(error instanceof BalanceReadError && error.code !== null && SUSPENDED_CODES.includes(error.code)))
      throw error;
  }
  const out = balance === null || balance.amount <= 0;
  const level = out ? 0 : LEVELS[service].find((limit) => balance!.amount < limit);
  if (level === undefined) return;
  const left = balance ? money(balance) : 'empty';
  const now = (deps.now ?? (() => new Date()))();
  const day = new Date(now.getTime() - DAY_STARTS_MS).toISOString().slice(0, 10);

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
          sender: 'system.service_balance_alarm',
          approver: systemActor('service_balance_alarm'),
          toPartyId,
          channel: 'whatsapp',
          body: PROPOSED_TEMPLATES[SERVICE_BALANCE_ALARM_TEMPLATE]!.body.replace('{{1}}', service).replace(
            '{{2}}',
            left,
          ),
          template: { id: SERVICE_BALANCE_ALARM_TEMPLATE, variables: { '1': service, '2': left } },
          idempotencyKey: `service_balance:${service}:${day}:${level}:${toPartyId}:${tries}`,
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
  if (told && !out) return;

  const key = `${service}:${day}:${level}`;
  let pushedOk = deps.pushed.has(key);
  if (!pushedOk) {
    const delivered = await pushToOffice(
      db,
      context,
      {
        title: out ? `${service} is out of credit` : `${service} balance is low: ${left}`,
        body: `Handy's ${service} balance is ${left}. Top up the account to avoid disruption to Handy's service.`,
        urgent: out,
      },
      deps.push,
    );
    if (delivered > 0) deps.pushed.add(key);
    pushedOk = delivered > 0;
  }
  if (!told && !pushedOk)
    throw new Error(`${service} balance is ${left} and neither a WhatsApp nor a push reached anyone`);
}
