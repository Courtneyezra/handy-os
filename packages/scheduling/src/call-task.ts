/**
 * Ben's call to a new lead (PRD.md requirements 5 and 8; WORK-PACKAGES.md WP2). Every new lead puts
 * a call task on Ben's desk with the contact, the message that opened the case, its media and the
 * web form's fields (ids, counts and field names: the conversation holds the words). It is due
 * `call.callback_target_minutes` working minutes after the lead came in, 15 by default: within
 * working hours that is 15 minutes; out of hours, or on a bank holiday, it is due 15 minutes into
 * the next working morning, while the desk scopes in chat and offers the call for then. Ben's call
 * connecting closes it (the call bridge).
 */
import { exceptionKey, systemActor, type Actor } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { loadCallSettings } from '@handy-os/comms';
import { raiseException } from '@handy-os/desk';
import { isEnglandBankHoliday } from './bank-holidays';
import { addWorkingMinutes, isWithinClock, nextWorkingSlot, OFFICE_HOURS } from './working-hours';
import { ukDay, ukParts } from './uk-time';

const CALL_TASK = systemActor('call_first');
const MINUTE = 60_000;
/** A call task in working hours is near the top of Ben's queue; one for the morning sits lower. */
export const CALL_TASK_URGENCY = { now: 85, morning: 50 } as const;

/** When Ben's call to a lead that came in at `at` is due: `minutes` working minutes on, holidays skipped. */
export function callTaskDue(at: Date, minutes: number): Date {
  let from = at;
  for (let i = 0; i < 30; i++) {
    const opening = nextWorkingSlot(from, OFFICE_HOURS);
    if (!isEnglandBankHoliday(ukDay(opening))) break;
    const p = ukParts(opening);
    from = new Date(opening.getTime() + ((24 - p.hour) * 60 - p.minute) * MINUTE);
  }
  return addWorkingMinutes(from, minutes, OFFICE_HOURS);
}

/** Whether a lead at `at` came in outside Ben's call hours (a weekday 08:00 to 18:00, not a bank holiday). */
export function outOfCallHours(at: Date): boolean {
  return !isWithinClock(at, OFFICE_HOURS) || isEnglandBankHoliday(ukDay(at));
}

export async function raiseCallTask(
  scope: BusinessScope,
  input: {
    conversationId: string;
    jobId: string | null;
    firstTurnId?: string;
    mediaCount: number;
    formFields?: readonly string[];
    at: Date;
    by?: Actor;
  },
): Promise<{ dueAt: Date; outOfHours: boolean }> {
  const settings = await loadCallSettings(scope);
  const outOfHours = outOfCallHours(input.at);
  const dueAt = callTaskDue(input.at, settings.callbackTargetMinutes);
  await raiseException(scope, {
    kind: 'held',
    reason: 'call_task',
    key: exceptionKey.callTask(input.conversationId),
    conversationId: input.conversationId,
    jobId: input.jobId,
    urgency: outOfHours ? CALL_TASK_URGENCY.morning : CALL_TASK_URGENCY.now,
    context: {
      callTask: {
        dueAt: dueAt.toISOString(),
        outOfHours,
        ...(input.firstTurnId ? { firstTurnId: input.firstTurnId } : {}),
        mediaCount: input.mediaCount,
        formFields: [...new Set(input.formFields ?? [])].filter((field) =>
          /^[a-z][a-z0-9_]{0,39}$/.test(field),
        ),
      },
    },
    by: input.by ?? CALL_TASK,
    at: input.at,
  });
  return { dueAt, outOfHours };
}
