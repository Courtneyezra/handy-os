/**
 * The measuring agent's record (`quoting.quote_agent`): a weekly job that reads how the quote page's
 * tests are booking and shifts how links are split between each test's approved variants.
 *
 * It sets out the page only. It writes no price and no words of its own: a variant is one an owner
 * already approved in `QUOTE_PAGE_EXPERIMENTS`. The bounds on a price that follows the customer are
 * a separate piece, and until it lands nothing here reaches one.
 */
import { z } from 'zod';
import {
  QUOTE_PAGE_EXPERIMENT_NAMES,
  QUOTE_PAGE_EXPERIMENTS,
  type QuotePageExperiment,
} from './quote-express';

/** `propose` writes what it would do and changes no split; `shift` also changes the split. */
export const QUOTE_AGENT_MODES = ['propose', 'shift'] as const;
export type QuoteAgentMode = (typeof QUOTE_AGENT_MODES)[number];

/** The groups the agent splits by: the desk's reading of whose property it is, or none read. */
export const QUOTE_AGENT_GROUPS = [
  'own_home',
  'landlord',
  'managing_agent',
  'business_premises',
  'unknown',
] as const;
export type QuoteAgentGroup = (typeof QUOTE_AGENT_GROUPS)[number];

/** How many of every hundred links of a group each variant of a test is shown to. Sums to 100. */
const Split = z.record(z.string(), z.number().int().min(0).max(100));
export type QuoteAgentSplit = z.infer<typeof Split>;

const Counts = z.strictObject({
  opened: z.number().int().nonnegative(),
  booked: z.number().int().nonnegative(),
});

/** Why a test's split did or did not move in a run. */
export const QUOTE_AGENT_OUTCOMES = ['moved', 'proposed', 'unchanged', 'too_little_data', 'locked'] as const;

export const QuoteAgentTestReport = z.strictObject({
  test: z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]]),
  outcome: z.enum(QUOTE_AGENT_OUTCOMES),
  /** Links opened and booked across every group, by variant: what the run read. */
  pooled: z.record(z.string(), Counts),
  groups: z.array(
    z.strictObject({
      group: z.enum(QUOTE_AGENT_GROUPS),
      from: Split,
      to: Split,
      stopped: z.array(z.string()),
      evidence: z.record(z.string(), Counts),
    }),
  ),
});
export type QuoteAgentTestReport = z.infer<typeof QuoteAgentTestReport>;

export const QuoteAgentReport = z.strictObject({
  at: z.iso.datetime(),
  /** The Monday this run was named for, so a second delivery of the same job is known. */
  runOn: z.iso.date().optional(),
  /** The links read: first opened inside this window, long enough ago to have had time to book. */
  from: z.iso.date(),
  to: z.iso.date(),
  mode: z.enum(QUOTE_AGENT_MODES),
  tests: z.array(QuoteAgentTestReport),
});
export type QuoteAgentReport = z.infer<typeof QuoteAgentReport>;

export const QuoteAgentConfig = z.strictObject({
  mode: z.enum(QUOTE_AGENT_MODES),
  /** Tests the founder has locked: the agent leaves their split where it is. */
  locked: z.array(z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]])),
  /** The split the agent set. A running test with none here splits evenly. */
  weights: z.partialRecord(
    z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]]),
    z.partialRecord(z.enum(QUOTE_AGENT_GROUPS), Split),
  ),
  report: QuoteAgentReport.nullable(),
});
export type QuoteAgentConfig = z.infer<typeof QuoteAgentConfig>;

export const DEFAULT_QUOTE_AGENT: QuoteAgentConfig = { mode: 'shift', locked: [], weights: {}, report: null };

/** The actor the weekly run writes as. */
export const QUOTE_AGENT_NAME = 'quote_measuring';

/** A split is usable when it names exactly a test's variants and sums to 100. */
export function isSplitOf(test: QuotePageExperiment, split: QuoteAgentSplit): boolean {
  const variants: readonly string[] = QUOTE_PAGE_EXPERIMENTS[test];
  const keys = Object.keys(split);
  return (
    keys.length === variants.length &&
    keys.every((k) => variants.includes(k)) &&
    Object.values(split).reduce((a, b) => a + b, 0) === 100
  );
}

/** One line of the agent's log: a version of its record, who wrote it, and what that run read. */
export const QuoteAgentLogEntry = z.strictObject({
  version: z.number().int().positive(),
  at: z.iso.datetime(),
  by: z.enum(['agent', 'founder']),
  reason: z.string().nullable(),
  report: QuoteAgentReport.nullable(),
  /** The tests whose split this version changed, so the founder can undo each. */
  changed: z.array(z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]])),
});
export type QuoteAgentLogEntry = z.infer<typeof QuoteAgentLogEntry>;

export const QuoteAgentView = z.strictObject({
  mode: z.enum(QUOTE_AGENT_MODES),
  locked: z.array(z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]])),
  /** Every test (running or not), and the split in force for each group (even when the agent set none). */
  tests: z.array(
    z.strictObject({
      test: z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]]),
      running: z.boolean(),
      locked: z.boolean(),
      /** Whether an agent change to this test is left for Undo to reverse, however long ago it was made. */
      canUndo: z.boolean(),
      split: z.partialRecord(z.enum(QUOTE_AGENT_GROUPS), Split),
    }),
  ),
  /** Newest first. */
  log: z.array(QuoteAgentLogEntry),
});
export type QuoteAgentView = z.infer<typeof QuoteAgentView>;

/** What the founder may do to the agent. `undo` restores a test's split from before the agent's newest change to it that no earlier undo reversed, and locks it; pressed again it goes one agent change further back. */
export const QuoteAgentEdit = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('mode'),
    mode: z.enum(QUOTE_AGENT_MODES),
  }),
  z.strictObject({
    action: z.enum(['lock', 'unlock', 'undo']),
    test: z.enum(QUOTE_PAGE_EXPERIMENT_NAMES as [QuotePageExperiment, ...QuotePageExperiment[]]),
  }),
]);
export type QuoteAgentEdit = z.infer<typeof QuoteAgentEdit>;
