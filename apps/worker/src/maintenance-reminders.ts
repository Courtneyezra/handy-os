/**
 * The seasonal maintenance reminder clock. Once a day it takes each reminder the founder has approved
 * and not paused whose month it is, and sends it, in the founder's approved words, to every account
 * holder who has Your homes open and live consent to offers and news. It goes through the one outbound
 * gate as marketing, as a WhatsApp template: until the business configures the approved template
 * (`comms.approved_templates`) nothing is sent, and no text or email carries it. A STOP withdraws
 * consent and the gate refuses what a stop bars, so the person who said stop hears no more.
 *
 * One reminder goes to a person once a year however often the clock runs: its key is the reminder, the
 * UK year and the person.
 */
import {
  customerInputSequence,
  resolveApprovedTemplate,
  sendMessage,
  sendResultOf,
  type GateDeps,
} from '@handy-os/comms';
import { greetingFirstName, MAINTENANCE_REMINDER_TEMPLATE, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { hasMarketingConsent } from '@handy-os/identity';
import { approvedReminders, nextSociable } from '@handy-os/quoting';
import { ukDay, ukParts } from '@handy-os/scheduling';
import { and, eq, isNull } from 'drizzle-orm';

const { parties, portalAccounts } = schema;

const SENDER = {
  sender: 'system.maintenance_reminder',
  approver: systemActor('maintenance_reminder'),
} as const;

export const reminderKey = (reminderKey: string, year: string, partyId: string) =>
  `maintenance_reminder:${reminderKey}:${year}:${partyId}`;

export async function sendMaintenanceReminders(
  db: Database,
  context: BusinessContext,
  now: Date,
  deps: { gate: GateDeps },
): Promise<{ sent: number }> {
  // Marketing goes in waking hours only, as the quiet-quote follow-ups do.
  if (nextSociable(now).getTime() !== now.getTime()) return { sent: 0 };
  const month = ukParts(now).month;
  const year = ukDay(now).slice(0, 4);
  const due = await withBusiness(db, context, async (scope) => {
    const reminders = (await approvedReminders(scope)).filter((reminder) => reminder.month === month);
    if (!reminders.length) return [];
    const holders = await scope.tx
      .select({ partyId: portalAccounts.partyId, name: parties.displayName })
      .from(portalAccounts)
      .innerJoin(
        parties,
        and(eq(parties.businessId, portalAccounts.businessId), eq(parties.id, portalAccounts.partyId)),
      )
      .where(
        and(
          eq(portalAccounts.businessId, scope.businessId),
          isNull(portalAccounts.leftAt),
          isNull(parties.erasedAt),
        ),
      );
    const out: {
      key: string;
      partyId: string;
      template: { id: string; variables: Record<string, string> };
      body: string;
      preparedThrough: Awaited<ReturnType<typeof customerInputSequence>>;
    }[] = [];
    for (const reminder of reminders) {
      for (const holder of holders) {
        const key = reminderKey(reminder.key, year, holder.partyId);
        if (await sendResultOf(scope, key)) continue;
        // The consent is checked here as well as at the gate: the gate asks only where the business
        // requires consent for all marketing, and this reminder always does.
        if (!(await hasMarketingConsent(scope, holder.partyId))) continue;
        const template = {
          id: MAINTENANCE_REMINDER_TEMPLATE,
          variables: { '1': greetingFirstName(holder.name) ?? '', '2': reminder.words },
        };
        const resolved = await resolveApprovedTemplate(scope, template, holder.partyId);
        if (!resolved) continue;
        out.push({
          key,
          partyId: holder.partyId,
          template,
          body: resolved.body ?? '',
          preparedThrough: await customerInputSequence(scope, holder.partyId),
        });
      }
    }
    return out;
  });
  let sent = 0;
  for (const send of due) {
    const result = await sendMessage(
      db,
      context,
      {
        ...SENDER,
        toPartyId: send.partyId,
        channel: 'whatsapp',
        body: send.body,
        template: send.template,
        preparedThrough: send.preparedThrough,
        idempotencyKey: send.key,
      },
      { ...deps.gate, now: () => now },
    );
    if (result.outcome === 'sent') sent += 1;
  }
  return { sent };
}
