/**
 * The measuring agent (HAO-611 piece 8): once a week it reads how each running page test has booked,
 * by the desk's reading of whose property it is, and shifts how many links each approved variant is
 * shown to.
 *
 * What it may do is narrow on purpose:
 *   - it moves a split between variants an owner already approved (`QUOTE_PAGE_EXPERIMENTS`); it
 *     writes no words and no price, and holds no price capability. The price that follows the
 *     customer has its own weekly run and record (`customer-price.ts`);
 *   - the baseline keeps a fifth of links, a variant not stopped keeps a tenth, one run moves a
 *     variant by at most 20 points, and a variant booking clearly below the baseline is stopped
 *     (`planSplit` in @handy-os/domain);
 *   - it acts only on a test that is running and not locked, and in `propose` mode only reports;
 *   - every run is a version of `quoting.measuring_agent`, written as the agent, whose value holds what
 *     it read, so the setting's history is the agent's log. The founder can lock a test or undo a
 *     change, both written as the founder.
 */
import {
  DEFAULT_MEASURING_AGENT,
  MEASURING_AGENT_GROUPS,
  MEASURING_AGENT_NAME,
  QUOTE_PAGE_EXPERIMENTS,
  QUOTE_PAGE_EXPERIMENT_NAMES,
  MeasuringAgentConfig,
  agentActor,
  isSplitOf,
  type Actor,
  type MeasuringAgentEdit,
  type MeasuringAgentLogEntry,
  type MeasuringAgentReport,
  type MeasuringAgentSplit,
  type MeasuringAgentTestReport,
  type QuotePageExperiment,
} from '@handy-os/contracts';
import { readSettingHistory, writeSetting, type BusinessScope } from '@handy-os/db';
import { evenSplit, planSplit, type AgentCount } from '@handy-os/domain';
import {
  loadMeasuringAgentConfig,
  loadQuotePageConfig,
  quotePageVariants,
  type QuotePageConfig,
} from './quote-agent-settings';
import { readQuoteOutcomes, testsRunning, type QuoteOutcome } from './quote-outcomes';

const KEY = 'quoting.measuring_agent';
const DAY_MS = 86_400_000;
/** The links read: first opened in the four weeks before the last three days. */
export const AGENT_WINDOW_DAYS = 28;
/** A link opened more recently than this has not had time to book, and counts as neither way. */
export const AGENT_MATURE_DAYS = 3;
const LOG_LENGTH = 12;

export class MeasuringAgentEditRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MeasuringAgentEditRefused';
  }
}

/**
 * Whether two splits of a test agree variant by variant. Compared by value, never as text: the
 * database stores a split's keys shortest first, so one read back has its variants in another order.
 */
const sameSplit = (
  test: QuotePageExperiment,
  a: MeasuringAgentSplit | undefined,
  b: MeasuringAgentSplit | undefined,
) => (!a || !b ? !a && !b : QUOTE_PAGE_EXPERIMENTS[test].every((v) => a[v] === b[v]));

/** Whether two sets of splits for a test, one per group, agree for every group. */
const sameWeights = (
  test: QuotePageExperiment,
  a: MeasuringAgentConfig['weights'][QuotePageExperiment],
  b: MeasuringAgentConfig['weights'][QuotePageExperiment],
) => MEASURING_AGENT_GROUPS.every((g) => sameSplit(test, a?.[g], b?.[g]));

/** The split in force for a test and group: the agent's when valid, otherwise an even one. */
const splitInForce = (config: MeasuringAgentConfig, test: QuotePageExperiment, group: string) => {
  const set = config.weights[test]?.[group as (typeof MEASURING_AGENT_GROUPS)[number]];
  return set && isSplitOf(test, set) ? set : undefined;
};

/**
 * What a run decides, with no database: the report and the splits in force after it. In `shift` mode
 * a test with enough links and a move gets its new split; otherwise the splits stand.
 */
export function planMeasuringAgent(input: {
  config: MeasuringAgentConfig;
  running: Record<QuotePageExperiment, boolean>;
  /** The page test's baseline, which keeps the baseline's share: the business's standard page. */
  standardPage: QuotePageConfig['standardPage'];
  outcomes: readonly QuoteOutcome[];
  ranAt: (test: QuotePageExperiment, at: Date) => boolean;
  now: Date;
  window: { from: Date; to: Date };
}): { report: MeasuringAgentReport; weights: MeasuringAgentConfig['weights'] } {
  const { config, now } = input;
  const weights: MeasuringAgentConfig['weights'] = { ...config.weights };
  const tests: MeasuringAgentTestReport[] = [];
  for (const test of QUOTE_PAGE_EXPERIMENT_NAMES) {
    if (!input.running[test]) continue;
    const variants = quotePageVariants(input, test);
    if (config.locked.includes(test)) {
      tests.push({ test, outcome: 'locked', pooled: {}, groups: [] });
      continue;
    }
    const counts: Record<string, Record<string, AgentCount>> = {};
    for (const o of input.outcomes) {
      const variant = o.variation?.[test];
      if (!variant || !(variants as readonly string[]).includes(variant) || !input.ranAt(test, o.openedAt))
        continue;
      const row = ((counts[o.group] ??= {})[variant] ??= { opened: 0, booked: 0 });
      row.opened += 1;
      if (o.paid) row.booked += 1;
    }
    const plan = planSplit({
      variants,
      counts,
      current: Object.fromEntries(MEASURING_AGENT_GROUPS.map((g) => [g, splitInForce(config, test, g)])),
      seed: `${now.toISOString().slice(0, 10)}:${test}`,
    });
    const moves = plan.groups.some((g) => !sameSplit(test, g.from, g.to));
    if (config.mode === 'shift' && plan.enough && moves)
      weights[test] = Object.fromEntries(plan.groups.map((g) => [g.group, g.to]));
    tests.push({
      test,
      outcome: !plan.enough
        ? 'too_little_data'
        : !moves
          ? 'unchanged'
          : config.mode === 'shift'
            ? 'moved'
            : 'proposed',
      pooled: plan.pooled,
      groups: plan.groups.map((g) => ({
        group: g.group as (typeof MEASURING_AGENT_GROUPS)[number],
        from: g.from,
        to: g.to,
        stopped: g.stopped,
        evidence: g.evidence,
      })),
    });
  }
  return {
    report: {
      at: now.toISOString(),
      from: input.window.from.toISOString().slice(0, 10),
      to: input.window.to.toISOString().slice(0, 10),
      mode: config.mode,
      tests,
    },
    weights,
  };
}

/**
 * One weekly run. Reads the running tests, writes the agent's record with what it read, and, in
 * `shift` mode, the new splits. A run that reads too little still writes its report.
 */
export async function runMeasuringAgent(
  scope: BusinessScope,
  now: Date,
  runOn?: string,
): Promise<MeasuringAgentReport> {
  const config = await loadMeasuringAgentConfig(scope);
  // The queue delivers a job at least once. A second delivery of the same Monday's run would plan
  // from the split the first already moved, so a run that is already on record is answered as it was.
  if (runOn && config.report?.runOn === runOn) return config.report;
  const page = await loadQuotePageConfig(scope);
  const to = new Date(now.getTime() - AGENT_MATURE_DAYS * DAY_MS);
  const from = new Date(to.getTime() - AGENT_WINDOW_DAYS * DAY_MS);
  const planned = planMeasuringAgent({
    config,
    running: page.experiments,
    standardPage: page.standardPage,
    outcomes: await readQuoteOutcomes(scope, { from, to }),
    ranAt: await testsRunning(scope),
    now,
    window: { from, to },
  });
  const report = runOn ? { ...planned.report, runOn } : planned.report;
  const { weights } = planned;
  const words = report.tests.length
    ? report.tests.map((t) => `${t.test} ${t.outcome.replace(/_/g, ' ')}`).join(', ')
    : 'no page test is running';
  await write(
    scope,
    { ...config, weights, report },
    agentActor(MEASURING_AGENT_NAME),
    `Weekly run: ${words}`,
    now,
  );
  return report;
}

async function write(
  scope: BusinessScope,
  value: MeasuringAgentConfig,
  by: Actor,
  reason: string,
  at: Date = new Date(),
) {
  const parsed = MeasuringAgentConfig.parse(value);
  await writeSetting(scope, { key: KEY, value: parsed, by, reason, at });
}

/**
 * The founder's say over the agent: its mode, a lock on a test, and undo. Undo puts a test's split
 * back as it stood before the agent's newest change to it that no earlier undo reversed, and locks
 * the test, so the next run does not make the same change again; pressed again, it goes one agent
 * change further back.
 */
export async function editMeasuringAgent(
  scope: BusinessScope,
  edit: MeasuringAgentEdit,
  by: Actor,
  at: Date = new Date(),
): Promise<void> {
  const config = await loadMeasuringAgentConfig(scope);
  if (edit.action === 'mode')
    return write(scope, { ...config, mode: edit.mode }, by, `Mode set to ${edit.mode}`, at);
  const { test } = edit;
  if (edit.action === 'lock')
    return write(
      scope,
      { ...config, locked: [...new Set([...config.locked, test])] },
      by,
      `Locked ${test}`,
      at,
    );
  if (edit.action === 'unlock')
    return write(
      scope,
      { ...config, locked: config.locked.filter((t) => t !== test) },
      by,
      `Unlocked ${test}`,
      at,
    );

  const next = nextUndo(await readSettingHistory(scope, KEY), test);
  if (!next) throw new MeasuringAgentEditRefused(`the agent has not changed ${test}: nothing to undo`);
  const weights = { ...config.weights };
  if (next.earlier) weights[test] = next.earlier;
  else delete weights[test];
  return write(
    scope,
    { ...config, weights, locked: [...new Set([...config.locked, test])] },
    by,
    `${undoReason(test, next.version)}, and locked it`,
    at,
  );
}

const undoReason = (test: string, version: number) =>
  `Undid the change to ${test} made by version ${version}`;

/**
 * The agent change to a test that the next Undo reverses, with the split from before it. Walking the
 * history newest first, it skips every agent change a founder undo already names in its reason, so
 * each press reaches one agent change further back however many runs came after it.
 */
function nextUndo(history: Awaited<ReturnType<typeof readSettingHistory>>, test: QuotePageExperiment) {
  const parsed = history.map((h) => MeasuringAgentConfig.safeParse(h.value));
  const undone = new Set(history.filter((h) => !h.changedBy.startsWith('agent:')).map((h) => h.reason ?? ''));
  for (let i = 0; i < history.length; i++) {
    const now = parsed[i];
    const before = parsed[i + 1];
    if (!now?.success || !history[i]!.changedBy.startsWith('agent:')) continue;
    const earlier = before?.success ? before.data.weights[test] : undefined;
    if (sameWeights(test, now.data.weights[test], earlier)) continue;
    if (undone.has(`${undoReason(test, history[i]!.version)}, and locked it`)) continue;
    return { version: history[i]!.version, earlier };
  }
  return null;
}

/** The agent's log, newest first: each version of its record, who wrote it and the tests it moved. */
export async function readMeasuringAgentLog(scope: BusinessScope): Promise<MeasuringAgentLogEntry[]> {
  const history = await readSettingHistory(scope, KEY);
  const parsed = history.map((h) => MeasuringAgentConfig.safeParse(h.value));
  const entries: MeasuringAgentLogEntry[] = [];
  for (let i = 0; i < Math.min(history.length, LOG_LENGTH); i++) {
    const h = history[i]!;
    const now = parsed[i];
    if (!now?.success) continue;
    const before = parsed[i + 1];
    const earlier = before?.success ? before.data : DEFAULT_MEASURING_AGENT;
    entries.push({
      version: h.version,
      at: h.changedAt.toISOString(),
      by: h.changedBy.startsWith('agent:') ? 'agent' : 'founder',
      reason: h.reason,
      report: now.data.report,
      changed: QUOTE_PAGE_EXPERIMENT_NAMES.filter(
        (t) => !sameWeights(t, now.data.weights[t], earlier.weights[t]),
      ),
    });
  }
  return entries;
}

/** The agent as the founder's screen shows it: mode, locks, the split in force for each test, and its log. */
export async function measuringAgentView(scope: BusinessScope) {
  const config = await loadMeasuringAgentConfig(scope);
  const page = await loadQuotePageConfig(scope);
  const history = await readSettingHistory(scope, KEY);
  return {
    mode: config.mode,
    locked: config.locked,
    tests: QUOTE_PAGE_EXPERIMENT_NAMES.map((test) => ({
      test,
      running: page.experiments[test],
      locked: config.locked.includes(test),
      canUndo: nextUndo(history, test) !== null,
      split: Object.fromEntries(
        MEASURING_AGENT_GROUPS.map((g) => [
          g,
          splitInForce(config, test, g) ?? evenSplit(quotePageVariants(page, test)),
        ]),
      ),
    })),
    log: await readMeasuringAgentLog(scope),
  };
}
