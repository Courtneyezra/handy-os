/**
 * The seasonal maintenance reminders (`marketing.reminders`): the words a business may send an account
 * holder in the month each one is for. Each starts as a draft the business wrote for itself; it goes to
 * nobody until the founder approves it, and stops the moment it is paused. Who it goes to is not
 * decided here: only someone with an open Handy Home account and live consent to offers and news, through
 * the one outbound gate (`apps/worker/src/maintenance-reminders.ts`).
 *
 * Pure: the setting's reader and writer are @handy-os/quoting's (`reminders.ts`).
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

export const ReminderKey = z.string().regex(/^[a-z][a-z0-9-]{1,47}$/);

/** The most words one reminder may hold: it is one line of a message, not a campaign. */
export const REMINDER_WORDS_MAX = 160;

export const MaintenanceReminder = z.strictObject({
  key: ReminderKey,
  /** What the founder's page calls it. */
  name: z.string().trim().min(1).max(60),
  /** The UK calendar month, 1 to 12, it goes out in: once to each customer that month. */
  month: z.number().int().min(1).max(12),
  /** The line the customer reads after their name. No price, no offer: a reason to book a check. */
  words: z.string().trim().min(8).max(REMINDER_WORDS_MAX),
  /** Set by the founder's yes: who and when. A reminder without it is a draft and is sent to nobody. */
  approvedBy: z.string().min(1).optional(),
  approvedAt: z.iso.datetime().optional(),
  /** Set by Pause: it sends nothing until it is approved again. */
  pausedAt: z.iso.datetime().optional(),
});
export type MaintenanceReminder = z.infer<typeof MaintenanceReminder>;

export const MAX_REMINDERS = 12;

export const RemindersSetting = z.strictObject({
  reminders: z.array(MaintenanceReminder).max(MAX_REMINDERS),
});
export type RemindersSetting = z.infer<typeof RemindersSetting>;

/** The four drafts a business holds until it sets its own. None is approved. */
export const DEFAULT_REMINDERS: RemindersSetting = {
  reminders: [
    {
      key: 'spring-outdoors',
      name: 'Spring outdoors check',
      month: 3,
      words:
        'spring is a good time to have the gutters, fences and outside taps looked over after the winter.',
    },
    {
      key: 'summer-doors-windows',
      name: 'Summer doors and windows',
      month: 6,
      words: 'summer is a good time to ease sticking doors and windows and to reseal around them.',
    },
    {
      key: 'autumn-draughts',
      name: 'Autumn draughts and leaks',
      month: 10,
      words: 'before the cold sets in, it is worth having draughts, leaks and loose seals seen to.',
    },
    {
      key: 'winter-pipes',
      name: 'Winter pipes',
      month: 12,
      words: 'a quick check of exposed pipes and the stopcock now can save a lot of trouble in a freeze.',
    },
  ],
};

/**
 * Whether a reminder may go out now: approved by a person and not paused. Approving removes `pausedAt`,
 * so its presence is the pause, whatever clock a request read before it took its turn on the setting.
 */
export const reminderIsApproved = (reminder: MaintenanceReminder): boolean =>
  reminder.approvedAt !== undefined && reminder.pausedAt === undefined;

export const REMINDER_STATUSES = ['draft', 'approved', 'paused'] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

export const reminderStatusOf = (reminder: MaintenanceReminder): ReminderStatus =>
  reminderIsApproved(reminder) ? 'approved' : reminder.pausedAt ? 'paused' : 'draft';

export const ReminderRowView = z.object({
  key: ReminderKey,
  name: z.string(),
  month: z.number().int(),
  words: z.string(),
  status: z.enum(REMINDER_STATUSES),
  approvedAt: z.iso.datetime().nullable(),
});
export type ReminderRowView = z.infer<typeof ReminderRowView>;

export const DeskRemindersView = z.object({
  reminders: z.array(ReminderRowView),
  /**
   * Whether the WhatsApp template reminders go out on is approved and configured for this business.
   * Until it is, an approved reminder reaches no one, and the page says so.
   */
  templateConfigured: z.boolean(),
});
export type DeskRemindersView = z.infer<typeof DeskRemindersView>;

export const ReminderDecisionRequest = z.strictObject({ decision: z.enum(['approve', 'pause']) });
export type ReminderDecisionRequest = z.infer<typeof ReminderDecisionRequest>;

export const REMINDER_REFUSALS = ['not_found', 'invalid'] as const;
export type ReminderRefusal = (typeof REMINDER_REFUSALS)[number];

export const REMINDERS_ROUTES = {
  deskReminders: { path: '/v1/desk/reminders', anyOf: ['offers.manage'], response: DeskRemindersView },
  // Reading is for the office; a yes or a pause is the founder's alone, as the reminders are the business's promise.
  deskReminderDecide: {
    path: '/v1/desk/reminders/:key',
    method: 'POST',
    anyOf: ['business.manage'],
    body: ReminderDecisionRequest,
    response: DeskRemindersView,
  },
} as const satisfies Record<string, ApiRoute>;
