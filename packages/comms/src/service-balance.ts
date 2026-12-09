/**
 * THE SERVICE BALANCE ALARM: the owner and Ben are told before the prepaid Twilio or Deepgram
 * account runs dry, as OpenRouter's already is (./credit-alarm.ts). Twilio ran out on 8 Dec 2026 and
 * nothing had read its balance.
 *
 * Twilio warns below 20 and below 5 in the currency Twilio reports; Deepgram below $10 and $3. The
 * WhatsApp is the account-alert template `service_balance_alarm_v1`, sent at whatever hour a level
 * is passed and again each morning while the balance stays there, as the credit alarm is.
 *
 * Twilio carries every WhatsApp, so a Twilio that is out cannot carry its own warning. A service is
 * out when its balance is 0 or less, when its read is refused as a suspended account (Twilio 20005
 * or 10001, or for Twilio any 401 or 403), or, for Twilio, when in the last 5 minutes a send failed with 20005, 10001 or 30002, or in the last 10 minutes three WhatsApps Twilio failed with no provider code, or three texts failed with no code and no reason, each three within 5 minutes of one another, and no WhatsApp or text has gone through since.
 * When one is out, or when no WhatsApp could be sent, a push goes to the call alert's keys through
 * its one push door (`sendBalanceAlert`), once per service, level and day. A service that cannot be
 * read is reported and never stops the other.
 *
 * Proved by service-balance.test.ts.
 */
import { PROPOSED_TEMPLATES, SERVICE_BALANCE_ALARM_TEMPLATE, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, desc, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';
import { balanceDay, balancePushWords, warnOwnerAndBen } from './alarm-send';
import { sendBalanceAlert, type CallAlertDeps } from './call-alert';
import type { GateDeps } from './gate';
import { BalanceReadError, type ServiceBalance } from './providers/balances';

const { events } = schema;

/** Lowest first, in the currency the provider reports. */
export const BALANCE_LEVELS = { Twilio: [5, 20], Deepgram: [3, 10] } as const;
export type WatchedService = keyof typeof BALANCE_LEVELS;

/** Twilio's codes for a suspended account on a request (20005, 10001) and on a message accepted before it (30002). */
const SUSPENDED_CODES = [20005, 10001, 30002];
/** The watch's own clock: a send that failed this recently still counts. */
const RECENT_SEND_MS = 5 * 60_000;
/**
 * The watch runs every 5 minutes, so a look-back of 5 would see only the failures inside one pass's window
 * and miss three that straddle two passes. The code-less classes look back the pass interval plus their span.
 */
const BURST_LOOKBACK_MS = 2 * RECENT_SEND_MS;
/** Failures with no provider code, within RECENT_SEND_MS of one another, that count as Twilio being down. */
const CODELESS_FAILURES = 3;
/** Twilio answers its own balance read with these when its credentials stop working: a suspended account or a replaced auth token. */
const REFUSED_STATUSES = [401, 403];

export interface ServiceBalanceDeps extends GateDeps, Pick<CallAlertDeps, 'push'> {
  readers: Partial<Record<WatchedService, () => Promise<ServiceBalance>>>;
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
  for (const service of Object.keys(BALANCE_LEVELS) as WatchedService[]) {
    const read = deps.readers[service];
    if (!read) continue;
    try {
      await watchOne(db, context, service, read, deps);
    } catch (error) {
      deps.onError(service, error);
    }
  }
}

/** From rows newest first: the newest failure that has two more within 5 minutes before it, if any. */
export function newestBurst<T extends { at: Date }>(rows: T[]): T | undefined {
  return rows.find(
    (row, i) =>
      i + CODELESS_FAILURES - 1 < rows.length &&
      row.at.getTime() - rows[i + CODELESS_FAILURES - 1]!.at.getTime() <= RECENT_SEND_MS,
  );
}

/**
 * Whether the gate recorded, in the 5 minutes up to `now`, a send Twilio refused as a suspended
 * account, or, in the 10 minutes up to `now`, three WhatsApps Twilio failed with no provider code, or three texts that failed with no code and no reason, each three within 5 minutes of one another, with no WhatsApp or text going through after the newest of them. The alarm's own failed WhatsApp is such a send, so without
 * that last condition the first pass after a top-up would warn about a balance that is already fixed.
 */
async function twilioRefusedSends(db: Database, context: BusinessContext, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - BURST_LOOKBACK_MS);
  const suspendedSince = now.getTime() - RECENT_SEND_MS;
  return withBusiness(db, context, async (scope) => {
    const failed = await scope.tx
      .select({
        at: events.occurredAt,
        codes: sql<unknown>`${events.payload}->'providerCodes'`,
        why: sql<string | null>`${events.payload}->>'whatsappFailure'`,
        channel: events.channel,
      })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'turn.send_failed'),
          inArray(events.channel, ['whatsapp', 'sms']),
          gte(events.occurredAt, since),
          lte(events.occurredAt, now),
        ),
      )
      .orderBy(desc(events.occurredAt));
    const codesOf = (value: unknown) => (Array.isArray(value) ? value : []);
    const suspended = failed.filter(
      (row) =>
        row.at.getTime() >= suspendedSince &&
        codesOf(row.codes).some((code) => SUSPENDED_CODES.includes(code)),
    );
    // Only a WhatsApp the gate sent to Twilio and Twilio failed carries 'provider_error', whatever channel
    // the row ends on: a sender that falls back to a text records the text's channel. A send the gate
    // withheld and a number known not to be on WhatsApp never reached Twilio, so those WhatsApps do not count.
    const codeless = failed.filter((row) => codesOf(row.codes).length === 0 && row.why === 'provider_error');
    // A text that failed with no code and no reason is the shape of the failures seen on 8 Dec. It also
    // matches a text the gate withheld from a landline; the captain chose to count those too.
    const texts = failed.filter(
      (row) => row.channel === 'sms' && codesOf(row.codes).length === 0 && row.why === null,
    );
    const refused = [newestBurst(codeless), newestBurst(texts), ...suspended]
      .filter((row) => row !== undefined)
      .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    if (!refused) return false;
    const [carried] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'turn.sent'),
          inArray(events.channel, ['whatsapp', 'sms']),
          gt(events.occurredAt, refused.at),
        ),
      )
      .limit(1);
    return !carried;
  });
}

async function watchOne(
  db: Database,
  context: BusinessContext,
  service: WatchedService,
  read: () => Promise<ServiceBalance>,
  deps: ServiceBalanceDeps,
): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  let balance: ServiceBalance | null = null;
  let unreadable: unknown = null;
  let suspended = false;
  try {
    balance = await read();
  } catch (error) {
    if (
      error instanceof BalanceReadError &&
      ((error.code !== null && SUSPENDED_CODES.includes(error.code)) ||
        (service === 'Twilio' && error.status !== null && REFUSED_STATUSES.includes(error.status)))
    )
      suspended = true;
    else unreadable = error;
  }
  suspended ||= service === 'Twilio' && (await twilioRefusedSends(db, context, now));
  const out = suspended || (balance !== null && balance.amount <= 0);
  if (!out && unreadable) throw unreadable;
  const level = out ? 0 : BALANCE_LEVELS[service].find((limit) => balance!.amount < limit);
  if (level === undefined) return;
  const left = balance && balance.amount > 0 ? money(balance) : out ? 'empty' : money(balance!);
  const day = balanceDay(now);

  const told = await warnOwnerAndBen(
    db,
    context,
    deps,
    `service_balance:${service}:${day}:${level}`,
    (toPartyId, key) => ({
      sender: 'system.service_balance_alarm',
      approver: systemActor('service_balance_alarm'),
      toPartyId,
      channel: 'whatsapp',
      body: PROPOSED_TEMPLATES[SERVICE_BALANCE_ALARM_TEMPLATE]!.body.replace('{{1}}', service).replace(
        '{{2}}',
        left,
      ),
      template: { id: SERVICE_BALANCE_ALARM_TEMPLATE, variables: { '1': service, '2': left } },
      idempotencyKey: key,
    }),
  );
  if (told && !out) return;
  const backup = await sendBalanceAlert(
    db,
    context,
    { service, level, day, ...balancePushWords(service, left, out) },
    deps,
  );
  const reached = backup === 'sent' || backup === 'already_sent';
  if (!told && !reached)
    throw new Error(`${service} balance is ${left} and neither a WhatsApp nor a push reached anyone`);
}
