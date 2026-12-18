/**
 * The seasonal maintenance reminder clock. Once a day it takes each reminder the founder has approved
 * and not paused whose month it is, and sends it, in the founder's approved words, to every account
 * holder who has Handy Home open and live consent to offers and news. It goes through the one outbound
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
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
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

/** Who the clock may send to this hour: a list to look at again before each send, never a promise. */
export interface DueReminder {
  reminderKey: string;
  partyId: string;
}

export async function dueReminders(
  db: Database,
  context: BusinessContext,
  now: Date,
): Promise<DueReminder[]> {
  // Marketing goes in waking hours only, as the quiet-quote follow-ups do.
  if (nextSociable(now).getTime() !== now.getTime()) return [];
  const month = ukParts(now).month;
  return withBusiness(db, context, async (scope) => {
    const reminders = (await approvedReminders(scope)).filter((reminder) => reminder.month === month);
    if (!reminders.length) return [];
    const holders = await scope.tx
      .select({ partyId: portalAccounts.partyId })
      .from(portalAccounts)
      .where(and(eq(portalAccounts.businessId, scope.businessId), isNull(portalAccounts.leftAt)));
    return reminders.flatMap((reminder) =>
      holders.map((holder) => ({ reminderKey: reminder.key, partyId: holder.partyId })),
    );
  });
}

export async function sendMaintenanceReminders(
  db: Database,
  context: BusinessContext,
  now: Date,
  deps: { gate: GateDeps },
): Promise<{ sent: number }> {
  return sendDueReminders(db, context, now, await dueReminders(db, context, now), deps);
}

export async function sendDueReminders(
  db: Database,
  context: BusinessContext,
  now: Date,
  candidates: readonly DueReminder[],
  deps: { gate: GateDeps },
): Promise<{ sent: number }> {
  const month = ukParts(now).month;
  const year = ukDay(now).slice(0, 4);
  let sent = 0;
  for (const candidate of candidates) {
    // Everything that decides whether this person hears this reminder is read again just before it goes,
    // and again by the gate inside its own final check at delivery: a pause, a changed word, a closed
    // account, an erasure or a STOP after the list was made, or after the send was prepared, all stand.
    const send = await withBusiness(db, context, (scope) =>
      currentReminder(scope, candidate, month, year, { forSend: true }),
    );
    if (!send) continue;
    try {
      const result = await sendMessage(
        db,
        context,
        {
          ...SENDER,
          toPartyId: candidate.partyId,
          channel: 'whatsapp',
          body: send.body,
          template: send.template,
          preparedThrough: send.preparedThrough,
          idempotencyKey: send.key,
        },
        {
          ...deps.gate,
          now: () => now,
          assertCurrent: async (scope) => {
            await deps.gate.assertCurrent?.(scope);
            if (!(await currentReminder(scope, candidate, month, year, { forSend: false })))
              throw Object.assign(new Error('the reminder is no longer authorised'), {
                code: 'stale_desk_input',
              });
          },
        },
      );
      if (result.outcome === 'sent') sent += 1;
    } catch (error) {
      // The gate stopped it before anything went: the person or the reminder changed under it.
      if (!(error instanceof Error && 'code' in error && error.code === 'stale_desk_input')) throw error;
    }
  }
  return { sent };
}

/**
 * What this person is to be sent now, or null when they are not to hear it: the reminder is still
 * approved, unpaused and in this month, the account is open and not erased, consent stands with no STOP,
 * and the approved template resolves. The gate runs it again at delivery, so `forSend` false skips what
 * only matters before the send is planned.
 */
async function currentReminder(
  scope: BusinessScope,
  candidate: DueReminder,
  month: number,
  year: string,
  options: { forSend: boolean },
) {
  const reminder = (await approvedReminders(scope)).find((r) => r.key === candidate.reminderKey);
  if (!reminder || reminder.month !== month) return null;
  const key = reminderKey(reminder.key, year, candidate.partyId);
  if (options.forSend && (await sendResultOf(scope, key))) return null;
  const [holder] = await scope.tx
    .select({ name: parties.displayName })
    .from(portalAccounts)
    .innerJoin(
      parties,
      and(eq(parties.businessId, portalAccounts.businessId), eq(parties.id, portalAccounts.partyId)),
    )
    .where(
      and(
        eq(portalAccounts.businessId, scope.businessId),
        eq(portalAccounts.partyId, candidate.partyId),
        isNull(portalAccounts.leftAt),
        isNull(parties.erasedAt),
      ),
    );
  if (!holder) return null;
  // Consent is asked for here whatever the business's setting: this reminder always needs it.
  if (!(await hasMarketingConsent(scope, candidate.partyId))) return null;
  const template = {
    id: MAINTENANCE_REMINDER_TEMPLATE,
    variables: { '1': greetingFirstName(holder.name) ?? '', '2': reminder.words },
  };
  const resolved = await resolveApprovedTemplate(scope, template, candidate.partyId);
  if (!resolved) return null;
  return {
    key,
    template,
    body: resolved.body ?? '',
    preparedThrough: await customerInputSequence(scope, candidate.partyId),
  };
}
