/**
 * The desk's seasonal reminders on the Offers page: each reminder as a draft, approved or paused, and
 * the founder's yes or pause on one. Every change is a version of `marketing.reminders` through
 * @handy-os/quoting's setter, so who said yes to which words, and when, is on the record.
 */
import {
  partyActor,
  reminderStatusOf,
  type DeskRemindersView,
  type ReminderDecisionRequest,
} from '@handy-os/contracts';
import { reminderTemplateConfigured } from '@handy-os/comms';
import type { BusinessScope } from '@handy-os/db';
import { decideReminder, readReminders } from '@handy-os/quoting';
import { opsRead, opsWrite, OpsRefusal, type OpsContext } from './serve';

async function viewOf(scope: BusinessScope): Promise<DeskRemindersView> {
  const { reminders } = await readReminders(scope);
  return {
    templateConfigured: await reminderTemplateConfigured(scope),
    reminders: [...reminders]
      .sort((a, b) => a.month - b.month)
      .map((reminder) => ({
        key: reminder.key,
        name: reminder.name,
        month: reminder.month,
        words: reminder.words,
        status: reminderStatusOf(reminder),
        approvedAt: reminder.approvedAt ?? null,
      })),
  };
}

export function mountReminders(ctx: OpsContext): void {
  opsRead(ctx, 'deskReminders', ({ scope }) => viewOf(scope));

  opsWrite(ctx, 'deskReminderDecide', async ({ scope, principal, now, params, body }) => {
    const result = await decideReminder(scope, {
      key: params.key ?? '',
      decision: (body as ReminderDecisionRequest).decision,
      by: partyActor(principal.partyId),
      now,
    });
    if (result === 'not_found') throw new OpsRefusal(404, 'not_found');
    return viewOf(scope);
  });
}
