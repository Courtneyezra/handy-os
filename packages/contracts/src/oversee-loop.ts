/**
 * Oversee's Loop read (HAO-1940, milestone 4): the closed growth loop as eight stages in order, each
 * with who runs it now, this week's count, the open cards its skill owns and the last job through it.
 * Words, counts and job names only: no price, and the route is the desk's alone.
 */
import { z } from 'zod';
import { EXCEPTION_KINDS } from './exceptions';
import { SEATS, SKILL_IDS, type SkillId } from './skills';

/**
 * The loop, in order. `skill` is the register's skill whose stage this is; the setting, where there is
 * one, is what switches the stage on or off. Who runs a stage is worked out from the register's
 * `built` flag and that setting, never typed here.
 */
export const LOOP_STAGES = [
  { id: 'outreach', label: 'Outreach', skill: 'outreach_prep', switch: 'outreach.enabled' },
  { id: 'enquiry', label: 'Enquiry', skill: 'scoping', switch: null },
  { id: 'quote', label: 'Quote', skill: 'quoted', switch: 'quoting.auto_send.enabled' },
  { id: 'booking', label: 'Booking', skill: 'booking', switch: 'allocation.strategy' },
  { id: 'job', label: 'Job', skill: 'job_day', switch: null },
  { id: 'payment', label: 'Payment', skill: 'money', switch: null },
  { id: 'review', label: 'Review', skill: 'aftercare', switch: 'aftercare.review_url' },
  { id: 'repeat', label: 'Repeat', skill: 'growth', switch: 'growth.drafting' },
] as const satisfies readonly {
  id: string;
  label: string;
  skill: SkillId;
  switch: string | null;
}[];
export const LOOP_STAGE_IDS = LOOP_STAGES.map((s) => s.id) as [
  (typeof LOOP_STAGES)[number]['id'],
  ...(typeof LOOP_STAGES)[number]['id'][],
];

const text = z.string().min(1);
const JobLine = z.strictObject({ jobId: z.uuid(), title: text });

export const LoopRunner = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('skill'), skill: z.enum(SKILL_IDS) }),
  z.strictObject({ kind: z.literal('rules') }),
  z.strictObject({ kind: z.literal('seat'), seat: z.enum(SEATS) }),
  z.strictObject({ kind: z.literal('off'), skill: z.enum(SKILL_IDS) }),
]);
export type LoopRunner = z.infer<typeof LoopRunner>;

export const OverseeLoopStage = z.strictObject({
  id: z.enum(LOOP_STAGE_IDS),
  label: text,
  runner: LoopRunner,
  /** Why it is run that way, in words, from the register and the switch. */
  because: text,
  /** Events of this stage in the last seven days. */
  weekCount: z.number().int().min(0),
  /** The jobs behind the count, newest first. Empty where the stage has no job yet (outreach). */
  weekJobs: z.array(JobLine),
  /** Open cards of the kinds this stage's skill owns, whether or not they sit on a job. */
  openCards: z.number().int().min(0),
  cardJobs: z.array(JobLine),
  /** The last job that passed through, ever, or null where none has. */
  lastJob: z.strictObject({ jobId: z.uuid(), title: text, at: z.iso.datetime({ offset: true }) }).nullable(),
});
export type OverseeLoopStage = z.infer<typeof OverseeLoopStage>;

export const OverseeLoop = z.strictObject({
  business: z.uuid(),
  stages: z.array(OverseeLoopStage).length(LOOP_STAGES.length),
  /** Card kinds a person still takes, because a seat keeps them or the skill that would resolve them is not built. */
  reachPerson: z.strictObject({
    count: z.number().int().min(0),
    of: z.literal(EXCEPTION_KINDS.length),
    kinds: z.array(z.enum(EXCEPTION_KINDS)),
  }),
  /**
   * Of the jobs fully paid in the last closed week, the share nobody touched: only for whoever may
   * read the founder's week (`business.manage`), otherwise null.
   */
  untouched: z
    .strictObject({
      from: z.iso.date(),
      to: z.iso.date(),
      numerator: z.number().int().min(0),
      denominator: z.number().int().min(0),
      rate: z.number().min(0).max(1).nullable(),
    })
    .nullable(),
});
export type OverseeLoop = z.infer<typeof OverseeLoop>;
