/**
 * Ben's call to a new lead (PRD.md requirements 5 and 8; WORK-PACKAGES.md WP2). Every new lead puts
 * a call task on Ben's desk with the contact, the message that opened the case, its media and the
 * web form's fields (ids, counts and field names: the conversation holds the words). It is due
 * `call.callback_target_minutes` working minutes after the lead came in, 15 by default: within
 * working hours that is 15 minutes; out of hours, or on a bank holiday, it is due 15 minutes into
 * the next working morning, while the desk scopes in chat and offers the call for then. Ben's call
 * connecting closes it (the call bridge).
 *
 * The founder’s decision of 18 Nov 2026 supersedes the task on every lead: none is raised unless the business switches
 * `call.task_on_new_lead` on, or Ben must ring them (`mustRing`). The desk offers a call only
 * where it helps (answer 270), a yes rings Ben through the bridge, and he gets a card only when that
 * call fails to connect after its retry (`benMissed`, apps/worker/src/call-first.ts).
 */
import { EXCEPTION_CONTEXT, exceptionKey, systemActor, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { loadCallSettings } from '@handy-os/comms';
import { raiseException, resolveException } from '@handy-os/desk';
import { isEnglandBankHoliday } from './bank-holidays';
import { addWorkingMinutes, isWithinClock, nextWorkingSlot, OFFICE_HOURS } from './working-hours';
import { addDays, ukDay, ukParts } from './uk-time';

const CALL_TASK = systemActor('call_first');
/** A call task in working hours is near the top of Ben's queue; one for the morning sits lower. */
export const CALL_TASK_URGENCY = { now: 85, morning: 50 } as const;

/** When Ben's call to a lead that came in at `at` is due: `minutes` working minutes on, holidays skipped. */
export function callTaskDue(at: Date, minutes: number): Date {
  return addWorkingMinutes(at, minutes, {
    ...OFFICE_HOURS,
    excludes: (instant) => isEnglandBankHoliday(ukDay(instant)),
  });
}

/** Whether a lead at `at` came in outside Ben's call hours (a weekday 08:00 to 18:00, not a bank holiday). */
export function outOfCallHours(at: Date): boolean {
  return !isWithinClock(at, OFFICE_HOURS) || isEnglandBankHoliday(ukDay(at));
}

/**
 * When call hours open next after `at`, out of hours: the UK hour, and the weekday only when that is
 * neither today nor tomorrow, so a closed line names the day truly ("on Monday from 8am").
 */
export function callHoursReopen(at: Date): { at: Date; hour: number; weekday: number | null } {
  const opens = nextWorkingSlot(at, {
    ...OFFICE_HOURS,
    excludes: (instant) => isEnglandBankHoliday(ukDay(instant)),
  });
  const day = ukDay(opens);
  const near = day === ukDay(at) || day === addDays(ukDay(at), 1);
  const parts = ukParts(opens);
  return { at: opens, hour: parts.hour, weekday: near ? null : parts.weekday };
}

export async function raiseCallTask(
  scope: BusinessScope,
  input: {
    conversationId: string;
    jobId: string | null;
    firstTurnId?: string;
    turnIds?: readonly string[];
    mediaCount: number;
    formFields?: readonly string[];
    at: Date;
    by?: Actor;
    /**
     * Ben must ring them whatever `call.task_on_new_lead` says: they were told we would (a closed
     * line's "we'll ring you in the morning", a missed call's "we will call you back"), or the desk
     * cannot reach them in writing (a web form lead who left only a landline).
     */
    mustRing?: boolean;
  },
): Promise<{ dueAt: Date; outOfHours: boolean } | null> {
  const settings = await loadCallSettings(scope);
  if (!settings.callTaskOnNewLead && !input.mustRing) return null;
  const firstTurnId = input.firstTurnId ?? input.turnIds?.[0];
  let taskId: string | undefined;
  if (firstTurnId) {
    const [prior] = await scope.tx
      .select({ id: schema.exceptions.id })
      .from(schema.exceptions)
      .where(
        and(
          eq(schema.exceptions.businessId, scope.businessId),
          eq(schema.exceptions.conversationId, input.conversationId),
          eq(schema.exceptions.kind, 'held'),
          eq(schema.exceptions.reason, 'call_task'),
          or(
            sql`${schema.exceptions.context}->'callTask'->>'firstTurnId' = ${firstTurnId}`,
            sql`${schema.exceptions.context}->'callTask'->'turnIds' ? ${firstTurnId}`,
          ),
        ),
      )
      .limit(1);
    taskId = prior?.id;
  }
  const outOfHours = outOfCallHours(input.at);
  const dueAt = callTaskDue(input.at, settings.callbackTargetMinutes);
  const initialTask = {
    dueAt: dueAt.toISOString(),
    outOfHours,
    ...(firstTurnId ? { firstTurnId } : {}),
    ...(input.turnIds ? { turnIds: [...new Set(input.turnIds)] } : {}),
    mediaCount: input.mediaCount,
    formFields: [...new Set(input.formFields ?? [])].filter((field) => /^[a-z][a-z0-9_]{0,39}$/.test(field)),
  };
  if (!taskId) {
    const raised = await raiseException(scope, {
      kind: 'held',
      reason: 'call_task',
      key: exceptionKey.callTask(input.conversationId),
      conversationId: input.conversationId,
      jobId: input.jobId,
      urgency: outOfHours ? CALL_TASK_URGENCY.morning : CALL_TASK_URGENCY.now,
      context: {
        callTask: initialTask,
      },
      by: input.by ?? CALL_TASK,
      at: input.at,
    });
    taskId = raised.id;
  }
  const [row] = await scope.tx
    .select()
    .from(schema.exceptions)
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, taskId)))
    .for('update');
  const context = EXCEPTION_CONTEXT.held.parse(row!.context);
  const task = context.callTask ?? initialTask;
  const turnIds = [
    ...new Set([
      ...(task.firstTurnId ? [task.firstTurnId] : []),
      ...(task.turnIds ?? []),
      ...(firstTurnId ? [firstTurnId] : []),
      ...(input.turnIds ?? []),
    ]),
  ];
  if (!context.callTask || turnIds.some((id) => !task.turnIds?.includes(id))) {
    await scope.tx
      .update(schema.exceptions)
      .set({ context: { ...context, callTask: { ...task, turnIds } } })
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, taskId)));
    await appendEvent(scope, {
      type: 'exception.context_changed',
      actor: input.by ?? CALL_TASK,
      subjectId: taskId,
      payload: {},
      idempotencyKey: `exception.context_changed:call_task:${taskId}:${turnIds.length}`,
      occurredAt: input.at,
      ...(row!.jobId ? { jobId: row!.jobId } : {}),
    });
  }
  if (!row!.resolvedAt) {
    const callbacks = await scope.tx
      .select({ key: schema.exceptions.publicKey })
      .from(schema.exceptions)
      .where(
        and(
          eq(schema.exceptions.businessId, scope.businessId),
          eq(schema.exceptions.conversationId, input.conversationId),
          eq(schema.exceptions.kind, 'held'),
          eq(schema.exceptions.reason, 'call_back_now'),
          isNull(schema.exceptions.resolvedAt),
        ),
      )
      .for('update');
    for (const callback of callbacks)
      await resolveException(scope, {
        key: callback.key,
        resolution: 'cleared',
        by: input.by ?? CALL_TASK,
        at: input.at,
      });
  }
  return { dueAt: new Date(task.dueAt), outOfHours: task.outOfHours };
}
