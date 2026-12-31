/**
 * Oversee's work read (HAO-1819, part skill-records): Handy's work grouped by what is being done, one
 * record per job, conversation or home visit, with the skill that has it, who did what last and who
 * is next. It holds words and counts, never a price: a person's name and a place are the only
 * personal facts, and the route is the desk's alone.
 */
import { z } from 'zod';
import { SKILL_IDS } from './skills';

const text = z.string().min(1);
const iso = z.iso.datetime({ offset: true });

/** Where a piece of work stands for the people who oversee it. */
export const OVERSEE_WORK_STATES = [
  'queued',
  'running',
  'needs_person',
  'waiting',
  'done',
  'stopped',
] as const;
export type OverseeWorkState = (typeof OVERSEE_WORK_STATES)[number];

export const OVERSEE_LEAD_STAGES = ['enquiry', 'quoted', 'booked', 'done'] as const;

export const OverseeWorkItem = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['job', 'chat', 'visit', 'outreach']),
  title: text,
  person: text.nullable(),
  place: text.nullable(),
  /** The skill that has the work now; null for work held by people or the rules, or work that is over. */
  skill: z.enum(SKILL_IDS).nullable(),
  state: z.enum(OVERSEE_WORK_STATES),
  lastUpdate: iso,
  nextStep: text,
  dueLabel: text.nullable(),
  /** What closes the work: the record that ends it, or the evidence that did. */
  closes: text,
  /** Who did what last, from the record, or null where nothing has been recorded. */
  doneBy: text.nullable(),
  /** Who is next: the holder of the open step. */
  nextHolder: text.nullable(),
  steps: z.array(
    z.strictObject({
      label: text,
      holder: text,
      state: text,
      dueLabel: text.nullable(),
      closedBy: text.nullable(),
    }),
  ),
  /** Only an incoming lead: the chat in a few lines and where it stands. */
  lead: z
    .strictObject({
      overview: z.array(text).max(4),
      stage: z.enum(OVERSEE_LEAD_STAGES),
    })
    .nullable(),
  /** The last message Handy sent, as its provider reports it. A send the provider accepted is not a delivery. */
  receipt: z.strictObject({ label: text, delivered: z.boolean() }).nullable(),
  /** Only the outreach run: the Operate item of the call it handed over, when there is one. */
  callCommitmentId: z.uuid().optional(),
});
export type OverseeWorkItem = z.infer<typeof OverseeWorkItem>;

export const OverseeWork = z.strictObject({
  business: z.uuid(),
  /** Skills that hold at least one piece of live work. */
  activeSkills: z.array(z.enum(SKILL_IDS)),
  /** Work that waits on a person: the genuine human workload. */
  needsPerson: z.number().int().min(0),
  items: z.array(OverseeWorkItem),
});
export type OverseeWork = z.infer<typeof OverseeWork>;
