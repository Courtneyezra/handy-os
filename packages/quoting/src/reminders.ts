/**
 * The seasonal reminders setting (`marketing.reminders`): its reader and its one setter. A business with
 * no row holds `DEFAULT_REMINDERS`, four drafts nobody has approved, so nothing goes until a person says
 * yes to one. An unreadable row sends nothing: a reminder is the business's promise to a customer.
 */
import {
  DEFAULT_REMINDERS,
  RemindersSetting,
  reminderIsApproved,
  type Actor,
  type MaintenanceReminder,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, sql } from 'drizzle-orm';

const KEY = 'marketing.reminders';

export class RemindersSettingError extends Error {
  constructor(reason: string) {
    super(`${KEY}: ${reason}`);
    this.name = 'RemindersSettingError';
  }
}

export async function readReminders(scope: BusinessScope): Promise<RemindersSetting> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, KEY)));
  if (!row) return DEFAULT_REMINDERS;
  const parsed = RemindersSetting.safeParse(row.value);
  return parsed.success ? parsed.data : { reminders: [] };
}

/** The reminders a person has approved and not paused: the only ones that may go. */
export async function approvedReminders(scope: BusinessScope): Promise<MaintenanceReminder[]> {
  return (await readReminders(scope)).reminders.filter(reminderIsApproved);
}

async function setReminders(
  scope: BusinessScope,
  value: unknown,
  by: Actor,
  reason: string,
  at?: Date,
): Promise<{ changed: boolean }> {
  const parsed = RemindersSetting.safeParse(value);
  if (!parsed.success) throw new RemindersSettingError(parsed.error.issues.map((i) => i.message).join('; '));
  const keys = new Set<string>();
  for (const reminder of parsed.data.reminders) {
    if (keys.has(reminder.key)) throw new RemindersSettingError(`two reminders are called ${reminder.key}`);
    keys.add(reminder.key);
  }
  const { changed } = await writeSetting(scope, {
    key: KEY,
    value: parsed.data,
    by,
    reason,
    ...(at ? { at } : {}),
  });
  return { changed };
}

/**
 * A person's yes or pause on one reminder. Approving records who and when and lifts any pause; pausing
 * stops it. Words are never changed here: changed words are a new draft, so a yes is always to the words
 * it was given for.
 */
const omitKey = <T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as Omit<T, K>;

const remindersLock = (scope: BusinessScope) => sql`${`marketing.reminders:${scope.businessId}`}`;

/**
 * Hold the reminders as they now stand until this transaction ends: a send in flight takes it shared, so
 * many go at once, and a decision (approve or pause) takes it exclusively and so waits for them, or
 * has already committed and is seen.
 */
export async function holdRemindersSteady(scope: BusinessScope): Promise<void> {
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${remindersLock(scope)}, 0))`,
  );
}

export async function decideReminder(
  scope: BusinessScope,
  input: { key: string; decision: 'approve' | 'pause'; by: Actor; now: Date },
): Promise<'done' | 'not_found'> {
  // The setting is one row read whole and written whole: two decisions at once would each write from
  // the row they read and the second would undo the first, so they take turns.
  await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${remindersLock(scope)}, 0))`);
  const current = await readReminders(scope);
  const found = current.reminders.find((r) => r.key === input.key);
  if (!found) return 'not_found';
  const at = input.now.toISOString();
  const next: MaintenanceReminder =
    input.decision === 'approve'
      ? { ...omitKey(found, 'pausedAt'), approvedBy: input.by, approvedAt: at }
      : { ...found, pausedAt: at };
  await setReminders(
    scope,
    { reminders: current.reminders.map((r) => (r.key === found.key ? next : r)) },
    input.by,
    `${found.name} ${input.decision === 'approve' ? 'approved' : 'paused'}`,
    input.now,
  );
  return 'done';
}
