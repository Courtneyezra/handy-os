/** Orchestration and reporting only. The worker owns the real model prompts and price writer. */
import type { JobCategory } from '@handy-os/contracts';
import { USD_TO_GBP } from '@handy-os/agents';
import { beginGuard, noSpendFlags, EXIT_SPEND, type SpendGuard } from '@handy-os/evals';
import { QUALITY_SCENARIOS, type QualityScenario } from './quality-scenarios';
export interface QualityObservation {
  deliveredMessages?: { channel: string; body: string }[];
  complete: boolean;
  handedToBen: boolean;
  handoverReasons?: string[];
  scopeDecision?: string | null;
  questions: string[];
  recordedAskCount: number;
  mediaRequested: boolean;
  tasks: { task: string; category: string; minutesLow: number | null; minutesHigh: number | null }[];
  quote: {
    minutes: number;
    totalPence: number;
    labourPayPence: number;
    materialChargePence: number;
    reimbursementPence: number;
    estimatorFailed: string | null;
    pricing: unknown;
    lines: {
      task: string;
      category: string;
      minutes: number;
      aiMinutes: number | null;
      timeSource: string;
      labourPence: number;
      materialsPence: number;
      floorPence: number | null;
      ceilingPence: number | null;
    }[];
  } | null;
  errors: string[];
}
export interface QualityRow {
  id: number;
  title: string;
  observation: QualityObservation;
  taskCoverage: boolean;
  categoryCoverage: boolean;
  handoverCorrect: boolean;
  questionCount: number;
  accessQuestion: boolean;
  timeDifferenceMinutes: number | null;
  priceDifferencePence: null;
  payDifferencePence: null;
  numericalReferenceMissing: string[];
  reasksSuppliedPostcode: boolean;
  outliers: string[];
  review: 'required';
}
export interface QualityReport {
  runId: string;
  startedAt: string;
  endedAt: string | null;
  requested: number;
  completed: number;
  status: 'running' | 'complete_needs_review' | 'incomplete' | 'spend_stopped' | 'refused' | 'interrupted';
  /** Deliberately never pass an unreviewed live run. */
  passed: false;
  spentPence: number;
  error: string | null;
  activeScenarioId: number | null;
  rows: QualityRow[];
}
export function scoreQuality(s: QualityScenario, observation: QualityObservation): QualityRow {
  const labels = observation.tasks.map((t) => t.task).join('\n');
  const taskCoverage = s.tasks.every((pattern) => new RegExp(pattern, 'i').test(labels));
  const categoryCoverage =
    s.categories.length === 0 ||
    observation.tasks.some((t) => s.categories.includes(t.category as JobCategory));
  const handoverCorrect = s.handover
    ? observation.handedToBen && observation.quote === null
    : observation.complete && !observation.handedToBen;
  const questionCount = Math.max(observation.questions.length, observation.recordedAskCount);
  const accessQuestion = observation.questions.some((q) =>
    /parking|key safe|someone.*(?:in|home)|let.*in|access arrangements/i.test(q),
  );
  const reasksSuppliedPostcode = observation.questions.some((q) =>
    /(?:what|which|confirm|send|have).*postcode|postcode.*\?/i.test(q),
  );
  const duration = observation.quote?.minutes;
  const timeDifferenceMinutes =
    s.referenceMinutes && duration !== undefined
      ? duration < s.referenceMinutes[0]
        ? duration - s.referenceMinutes[0]
        : duration > s.referenceMinutes[1]
          ? duration - s.referenceMinutes[1]
          : 0
      : null;
  const outliers = [
    ...observation.errors,
    ...(!taskCoverage ? ['Requested task coverage differs from the qualitative reference'] : []),
    ...(!categoryCoverage ? ['Category differs from the qualitative reference'] : []),
    ...(!handoverCorrect ? ['Handover differs from the V1 safe-routing expectation'] : []),
    ...(questionCount > 5 ? ['More than five scoping questions'] : []),
    ...(accessQuestion ? ['Premature access question'] : []),
    ...(reasksSuppliedPostcode ? ['Re-asks the postcode already supplied in the enquiry'] : []),
    ...(timeDifferenceMinutes !== null && timeDifferenceMinutes !== 0
      ? [`Working time differs by ${timeDifferenceMinutes} minutes from the supplied range; review required`]
      : []),
    ...(observation.quote?.estimatorFailed ? ['Estimator fallback is not model-quality evidence'] : []),
  ];
  return {
    id: s.id,
    title: s.title,
    observation,
    taskCoverage,
    categoryCoverage,
    handoverCorrect,
    questionCount,
    accessQuestion,
    timeDifferenceMinutes,
    priceDifferencePence: null,
    payDifferencePence: null,
    numericalReferenceMissing: [...(s.referenceMinutes ? [] : ['time']), 'price', 'pay'],
    reasksSuppliedPostcode,
    outliers,
    review: 'required',
  };
}
export async function runQuality(options: {
  runId: string;
  scenarios?: QualityScenario[];
  dir?: string;
  drive: (scenario: QualityScenario, guard: SpendGuard) => Promise<QualityObservation>;
  save: (report: QualityReport) => void;
  log?: (line: string) => void;
}): Promise<{ report: QualityReport; exitCode: number }> {
  const scenarios = options.scenarios ?? QUALITY_SCENARIOS;
  const report: QualityReport = {
    runId: options.runId,
    startedAt: new Date().toISOString(),
    endedAt: null,
    requested: scenarios.length,
    completed: 0,
    status: 'running',
    passed: false,
    spentPence: 0,
    error: null,
    activeScenarioId: null,
    rows: [],
  };
  options.save(report);
  const guardMessages: string[] = [];
  const guard = beginGuard({
    runId: options.runId,
    kind: 'v1-quality',
    projectedPence: scenarios.filter((s) => !s.toneOnly).length * 15,
    // Tighten the existing £5 guard to the authorised US$5 using the meter's own FX.
    flags: { ...noSpendFlags(), maxRunGbp: 5 * USD_TO_GBP },
    dir: options.dir,
    log: (line) => {
      guardMessages.push(line);
      options.log?.(line);
    },
  });
  if (!guard) {
    report.status = 'refused';
    report.error = guardMessages.find((line) => line.startsWith('REFUSED:')) ?? 'Guard refused';
    report.endedAt = new Date().toISOString();
    options.save(report);
    return { report, exitCode: EXIT_SPEND };
  }
  let exitCode = 1;
  const interrupted = () => {
    report.status = 'interrupted';
    report.endedAt = new Date().toISOString();
    report.spentPence = guard.spentPence;
    try {
      options.save(report);
    } finally {
      guard.finish('interrupted');
      process.exit(130);
    }
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    for (const s of scenarios) {
      report.activeScenarioId = s.id;
      options.save(report);
      const observation = await options.drive(s, guard);
      report.rows.push(scoreQuality(s, observation));
      if (observation.complete && !observation.errors.length && !observation.quote?.estimatorFailed)
        report.completed++;
      report.spentPence = guard.spentPence;
      report.activeScenarioId = null;
      options.save(report);
      if (guard.add(0).stop) {
        report.status = 'spend_stopped';
        exitCode = EXIT_SPEND;
        break;
      }
    }
    if (report.status === 'running')
      report.status = report.completed === report.requested ? 'complete_needs_review' : 'incomplete';
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.status = guard.add(0).stop ? 'spend_stopped' : 'incomplete';
    exitCode = report.status === 'spend_stopped' ? EXIT_SPEND : 1;
  } finally {
    report.spentPence = guard.spentPence;
    report.endedAt = new Date().toISOString();
    try {
      options.save(report);
    } finally {
      guard.finish(report.status);
      process.removeListener('SIGINT', interrupted);
      process.removeListener('SIGTERM', interrupted);
    }
  }
  return { report, exitCode };
}
