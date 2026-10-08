import { z } from 'zod';

/** Customer preference, never a promised booking. The label is erasable personal data. */
export const CustomerTimeframe = z
  .strictObject({
    urgency: z.enum(['urgent', 'this_week', 'next_two_weeks', 'flexible', 'by_date']).nullable(),
    byDate: z.iso.date().nullable(),
    label: z.string().trim().min(1).max(200),
  })
  .refine((value) => (value.urgency === 'by_date' ? value.byDate !== null : value.byDate === null), {
    message: 'Only by_date has a deadline, and it must have one',
  });
export type CustomerTimeframe = z.infer<typeof CustomerTimeframe>;
