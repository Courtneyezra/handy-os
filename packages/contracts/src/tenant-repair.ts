/**
 * A tenant's repair that their landlord pays for. The job's customer is the landlord, who gets every
 * price and money message; the tenant is kept beside them (`jobs.tenant_party_id`) as the person
 * Handy talks to about the visit. Kept this way round so a message nobody thought about cannot reach
 * a tenant with a price on it.
 */
import { z } from 'zod';

/** Part of a day a tenant says they are in. A whole day is no `slot`. */
export const TENANT_DAY_SLOTS = ['am', 'pm'] as const;

export const TenantDay = z.strictObject({
  day: z.iso.date(),
  slot: z.enum(TENANT_DAY_SLOTS).nullable(),
});
export type TenantDay = z.infer<typeof TenantDay>;

export const MAX_TENANT_DAYS = 14;
export const TenantDays = z.array(TenantDay).min(1).max(MAX_TENANT_DAYS);

/** The two reminders a landlord gets for a price they have not answered. */
export const LANDLORD_REMINDER_STEPS = ['two_hours', 'next_morning'] as const;
export type LandlordReminderStep = (typeof LANDLORD_REMINDER_STEPS)[number];

/** The desk's fixed question for a tenant's days, which their landlord's price waits on. */
export const TENANT_DAYS_ASK_LINE =
  'Which days are you in over the next couple of weeks? The price goes to your landlord once we know.';

/** What a tenant reads once their landlord has paid, by text where WhatsApp cannot carry it. */
export const TENANT_BOOKED_WORDS =
  "Hi {{1}}, your landlord has approved the repair. It's booked with {{2}} on {{3}}, arriving {{4}}. We'll message you when he sets off.";

/** Each reminder to a landlord who has not answered a tenant's repair. */
export const LANDLORD_REMINDER_WORDS =
  'Hi {{1}}, the price for the repair your tenant reported is still waiting for your approval: {{2}} Any questions, just reply here.';

/** What the landlord is told once a handyman has the visit: the day and the arrival window. */
export const LANDLORD_VISIT_WORDS =
  'The repair your tenant reported is booked for {{1}}, arriving {{2}}. We will arrange the visit with your tenant.';

/** What a landlord is told once the handyman has finished: only they can confirm the work. */
export const LANDLORD_FINISHED_WORDS =
  'Hi {{1}}, the repair your tenant reported is finished. See the photos, confirm the work and pay anything left here: {{2}}';

/** What a landlord is told when a repair of theirs is booked and paid and no handyman holds it yet. */
export const LANDLORD_BOOKED_PAID_WORDS = "You're booked and paid. We'll arrange the visit with your tenant.";

/** What a landlord is told at once when their tenant reports an emergency. */
export const LANDLORD_EMERGENCY_WORDS =
  'Hi {{1}}, your tenant at {{2}} has reported an emergency to us. They have had safety advice and we are dealing with it.';

/** The brief note the desk keeps a tenant's days in: `2026-12-08 am; 2026-12-10`. */
export const TENANT_DAYS_NOTE = 'tenant_days';

/** The days a note says, or null when any part of it is not a day. */
export function parseTenantDaysNote(note: string): TenantDay[] | null {
  const days = note.split(';').map((part) => {
    const said = /^\s*(\d{4}-\d{2}-\d{2})(?: (am|pm))?\s*$/.exec(part);
    return said ? { day: said[1], slot: said[2] ?? null } : null;
  });
  const read = TenantDays.safeParse(days);
  return read.success ? read.data : null;
}
