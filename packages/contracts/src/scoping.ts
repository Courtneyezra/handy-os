import { z } from 'zod';
import { JOB_CATEGORIES } from './vocabulary';

/** Evidence-led scope; estimates and assumptions are internal, never a customer promise. */
export const ScopingAssessment = z.object({
  decision: z.enum(['ready_to_draft', 'ask_one_question', 'needs_ben']),
  reasons: z.array(z.string().trim().min(1)).min(1),
  lines: z.array(
    z
      .object({
        task: z.string().trim().min(1),
        category: z.enum(JOB_CATEGORIES),
        minutesLow: z.number().positive().max(6000).nullable(),
        minutesHigh: z.number().positive().max(6000).nullable(),
        confidence: z.enum(['low', 'medium', 'high']),
        basis: z.string().trim().min(1),
        assumptions: z.array(z.string()),
      })
      .refine(
        (line) =>
          line.minutesLow === null || line.minutesHigh === null || line.minutesHigh >= line.minutesLow,
        {
          message: 'The time range must be ordered',
        },
      ),
  ),
  unknowns: z.array(
    z.object({
      key: z.string().trim().min(1).max(80),
      detail: z.string().trim().min(1).max(200),
      affects: z.array(z.enum(['price', 'duration', 'skills', 'safety'])).min(1),
    }),
  ),
});
export type ScopingAssessment = z.infer<typeof ScopingAssessment>;

/** Bound to the relevant facts so a later scope change cannot reuse an earlier ready verdict. */
export const RecordedScope = z.object({
  assessment: ScopingAssessment,
  scopeFactIds: z.array(z.string()),
  evaluatedTurnId: z.string(),
});
export type RecordedScope = z.infer<typeof RecordedScope>;
