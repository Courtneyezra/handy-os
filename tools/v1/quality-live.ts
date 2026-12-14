import { randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  modelLayer,
  enableSpendMeter,
  spendSince,
  withProviderSpendGuard,
  type AgentStepCall,
  type AgentStepResult,
  type ModelClient,
  type StructuredCall,
  type StructuredResult,
} from '@handy-os/agents';
import { hasModelKey, modelKeyEnv } from '@handy-os/contracts';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openCaseFileOf, recordedScope, listOpenExceptions } from '@handy-os/desk';
import {
  type SpendGuard,
  JOURNEY_MEDIA_DIR,
  beginGuard,
  noSpendFlags,
  releaseOnSignal,
  EXIT_SPEND,
} from '@handy-os/evals';
import { memoryObjectStore } from '@handy-os/money';
import {
  loadCurrentQuoteVersions,
  loadPricingSettings,
  payOf,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from '@handy-os/worker';
import { runQuality, type QualityReport, type QualityObservation } from './quality-run';
import { QUALITY_SCENARIOS, TONE_SCENARIOS } from './quality-scenarios';
import { runSpelling, SPELLING_PAIRS } from './spelling-eval';

/**
 * Book every provider call, including unusable responses and retries, before another can start: the
 * structured calls and each round of the lead agent's tool loop (`step`), which production runs.
 */
export function guardedClient(
  inner: ModelClient,
  guard: SpendGuard,
  keep: (value: unknown) => void,
): ModelClient {
  let failed: string | null = null;
  const guarded = async <R extends { output: unknown; raw?: unknown; record: unknown; error: string | null }>(
    call: { role: string; model: string },
    run: () => Promise<R>,
    /** A result the run cannot be certified on: no closing answer and nothing else to go on. */
    unusable: (result: R) => boolean,
    extra: (result: R) => object = () => ({}),
  ): Promise<R> => {
    if (failed || guard.add(0).stop) throw new Error(failed ?? 'Quality spend cap reached');
    const cursor = spendSince()?.cursor ?? 0;
    let result: R | null = null;
    let pending = false;
    try {
      result = await withProviderSpendGuard(
        {
          before: () => {
            if (pending) failed ??= 'Unaccounted provider request; cannot certify spend';
            if (failed || guard.add(0).stop) throw new Error(failed ?? 'Quality spend cap reached');
            pending = true;
          },
          after: (measured, response) => {
            pending = false;
            const stopped = guard.add(measured.costPence ?? 0).stop;
            if (measured.costPence === null) failed = 'Unpriced model call; cannot certify spend';
            else if (stopped) failed = 'Quality spend cap reached';
            keep({
              role: call.role,
              model: measured.model,
              provider: measured.provider,
              response,
              measured,
              ...(failed ? { output: null, error: failed } : {}),
            });
          },
        },
        run,
      );
      keep({
        role: call.role,
        model: call.model,
        output: result.output,
        raw: result.raw,
        record: result.record,
        error: result.error,
        ...extra(result),
      });
      if (unusable(result)) failed ??= 'Production model call failed; quality run is incomplete';
    } catch (error) {
      failed ??= error instanceof Error ? error.message : String(error);
      keep({ role: call.role, model: call.model, output: null, error: failed });
    } finally {
      const measured = spendSince(cursor);
      if (measured) {
        if (pending || !measured.total.calls || measured.total.unpricedCalls)
          failed = 'Unpriced model call; cannot certify spend';
      } else failed = 'Missing spend meter; cannot certify spend';
    }
    if (failed || guard.add(0).stop || !result) {
      const message = failed ?? 'Quality spend cap reached';
      if (result?.output != null) keep({ role: call.role, model: call.model, output: null, error: message });
      throw new Error(message);
    }
    return result;
  };
  return {
    structured: <T>(call: StructuredCall<T>): Promise<StructuredResult<T>> =>
      guarded(
        call,
        () => inner.structured(call),
        (result) => result.output === null,
      ),
    ...(inner.step
      ? {
          step: <T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> =>
            guarded(
              call,
              () => inner.step!(call),
              // A round that asks for tools has no closing answer yet; one with neither has failed.
              (result) => result.output === null && !result.toolUses.length,
              (result) => ({ toolUses: result.toolUses, text: result.text, refused: result.refused }),
            ),
        }
      : {}),
  };
}

/**
 * `--spelling`: each invented message written well and badly must give the model one reading of the
 * customer's worries. Two extraction passes a pair, under the same spend guard as the quality run.
 */
async function spellingMain(runtime: QualityRuntime): Promise<number> {
  if (!runtime.client && !hasModelKey(process.env))
    throw new Error(`No model credential configured (${modelKeyEnv(process.env)}). No model called.`);
  const runId = `v1-spelling-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
  const out = join(runtime.outputRoot ?? join(process.cwd(), 'eval-results'), runId);
  mkdirSync(out, { recursive: true });
  enableSpendMeter();
  const guard = beginGuard({
    runId,
    kind: 'v1-quality',
    projectedPence: SPELLING_PAIRS.length * 2 * 3,
    flags: noSpendFlags(),
    dir: runtime.guardDir,
    log: console.log,
  });
  if (!guard) return EXIT_SPEND;
  const release = releaseOnSignal(guard);
  let status = 'failed';
  try {
    const client = guardedClient(runtime.client ?? modelLayer(), guard, () => undefined);
    const rows = await runSpelling(client);
    writeFileSync(join(out, 'spelling.json'), JSON.stringify(rows, null, 2) + '\n');
    for (const row of rows)
      console.log(
        `${row.same && row.correct ? 'ok  ' : 'FAIL'} ${row.id}: well ${row.well} badly ${row.badly}`,
      );
    status = rows.every((row) => row.same && row.correct) ? 'passed' : 'failed';
    return status === 'passed' ? 0 : 1;
  } finally {
    guard.finish(status);
    release();
  }
}

/** Dependencies allow a scripted worker smoke check; the CLI never supplies them. */
export interface QualityRuntime {
  client?: ModelClient;
  guardDir?: string;
  outputRoot?: string;
  onReport?: (report: QualityReport) => void;
}
export async function qualityMain(
  args = process.argv.slice(2),
  runtime: QualityRuntime = {},
): Promise<number> {
  let limit = 30;
  let only: number[] | null = null;
  let spelling = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit') {
      limit = Number(args[++i]);
      if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('--limit must be 1–30');
    } else if (args[i] === '--only') {
      only = (args[++i] ?? '').split(',').map(Number);
      if (
        !only.length ||
        only.some((id) => !Number.isInteger(id) || id < 1 || id > 30) ||
        new Set(only).size !== only.length
      )
        throw new Error('--only needs unique scenario ids 1–30, comma separated');
    } else if (args[i] === '--spelling') spelling = true;
    else throw new Error(`Unknown argument ${args[i]}; caps and parallel bypass are not supported`);
  }
  if (spelling) return spellingMain(runtime);
  const runId = `v1-quality-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
  const out = join(runtime.outputRoot ?? join(process.cwd(), 'eval-results'), runId);
  mkdirSync(out, { recursive: true });
  const calls: unknown[] = [];
  const save = (report: QualityReport) => {
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    runtime.onReport?.(structuredClone(report));
  };
  enableSpendMeter();
  const resources: { database?: TestDatabase; business?: SeededBusiness } = {};
  try {
    const outcome = await runQuality({
      runId,
      dir: runtime.guardDir,
      scenarios: [...QUALITY_SCENARIOS, ...TONE_SCENARIOS]
        .filter((s) => only === null || only.includes(s.id))
        .slice(0, limit),
      save,
      log: console.log,
      drive: async (scenario, guard) => {
        if (!runtime.client && !hasModelKey(process.env))
          throw new Error(`No model credential configured (${modelKeyEnv(process.env)}). No model called.`);
        resources.database ??= await createTestDatabase();
        const t = resources.database;
        if (!resources.business) {
          resources.business = (await seedTestBusinesses(t.db)).first;
          await t.admin(
            "update event_outbox set status='delivered', delivered_at=now() where business_id=$1",
            [resources.business.businessId],
          );
        }
        const business = resources.business;
        const providers = createFakeProviders(randomUUID());
        const store = memoryObjectStore({ durability: 'stored' });
        const bytes = new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg')));
        const layer = runtime.client ?? modelLayer();
        let modelFailure: string | null = null;
        const client = guardedClient(layer, guard, (value) => {
          const kept = value as { output?: unknown; error?: string; toolUses?: unknown[] };
          // A lead agent's round that asks for tools has no closing output yet, and has not failed.
          if (kept.output === null && !kept.toolUses?.length)
            modelFailure = kept.error ?? 'Production model failed';
          calls.push({ scenarioId: scenario.id, ...(value as object) });
          writeFileSync(join(out, 'calls.json'), JSON.stringify(calls, null, 2) + '\n');
        });
        let partyId: string | null = null;
        let at = new Date();
        const questions: string[] = [];
        const deliveredMessages: { channel: string; body: string }[] = [];
        const errors: string[] = [];
        let last: QualityObservation | null = null;
        for (let turn = 0; turn < 6; turn++) {
          const arrived = await receiveMessage(
            t.db,
            business,
            {
              channel: 'whatsapp',
              from: `whatsapp:+447700900${String(950 + scenario.id).padStart(3, '0')}`,
              to: `whatsapp:${business.businessPhone}`,
              body:
                turn === 0
                  ? scenario.toneOnly
                    ? scenario.enquiry
                    : `${scenario.enquiry} Job location NG1 1AA.`
                  : scenario.reply,
              providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
              ...(scenario.id === 1 && turn === 0
                ? { media: [{ contentType: 'image/jpeg', ref: 'fixture/tap' }] }
                : {}),
            },
            { now: () => at },
          );
          if (arrived.outcome !== 'recorded') throw new Error(`Quality inbound ${arrived.outcome}`);
          partyId = arrived.partyId;
          if (turn === 0 && scenario.workerDelayMs) at = new Date(at.getTime() + scenario.workerDelayMs);
          const before = providers.messaging.sent.length;
          const queue = await workDeskQueue(t.db, business, {
            providers,
            quietMs: 0,
            now: () => at,
            locatePostcode: (postcode) =>
              postcode === 'NG1 1AA' ? { latitude: 52.9536, longitude: -1.1505 } : null,
            desk: { client },
            media: { store, provider: { read: async () => ({ bytes, contentType: 'image/jpeg' }) } },
            publicBaseUrl: 'https://quotes.example.invalid',
            // The desk as production runs it: the case router and the lead agent.
            ...PRODUCTION_DESK_FLAGS,
          });
          for (const message of providers.messaging.sent.slice(before)) {
            deliveredMessages.push({ channel: message.channel, body: message.body });
            for (const question of message.body.match(/[^.!?]*\?/g) ?? []) questions.push(question.trim());
          }
          writeFileSync(
            join(out, `messages-${scenario.id}.json`),
            JSON.stringify(deliveredMessages, null, 2) + '\n',
          );
          if (modelFailure) throw new Error(modelFailure);
          if (queue.turns.some((t) => t.outcome.outcome === 'failed'))
            errors.push('Worker failed a scoping turn');
          last = await withBusiness(t.db, business, async (scope) => {
            const stored = await openCaseFileOf(scope, partyId!);
            const assessment = stored ? recordedScope(stored.file)?.assessment : null;
            const exceptions = await listOpenExceptions(scope);
            const held = stored?.file.held ?? [];
            // Ben's call to every new lead (WP2) is routine, not the desk handing the case to him.
            const relevantExceptions = exceptions.filter(
              (e) =>
                e.reason !== 'call_task' &&
                (e.conversationId === stored?.conversationId || (stored?.jobId && e.jobId === stored.jobId)),
            );
            const handedToBen = held.length > 0 || relevantExceptions.length > 0;
            const versions = stored?.jobId
              ? await loadCurrentQuoteVersions(scope, [stored.jobId])
              : new Map<string, QuoteVersionView>();
            const version = versions.get(stored?.jobId ?? '');
            const settings = await loadPricingSettings(scope);
            return {
              complete: scenario.toneOnly
                ? !queue.turns.some((t) => t.outcome.outcome === 'failed')
                : handedToBen || !!version,
              deliveredMessages: [...deliveredMessages],
              handedToBen,
              handoverReasons: [...held.map((h) => h.reason), ...relevantExceptions.map((e) => e.reason)],
              scopeDecision: assessment?.decision ?? null,
              questions: [...questions],
              recordedAskCount: stored?.file.ledger.reduce((n, entry) => n + entry.askCount, 0) ?? 0,
              mediaRequested:
                stored?.file.ledger.some((entry) => entry.subject === 'media' && entry.askCount > 0) ?? false,
              // The lead agent records no scoping assessment: its work is the quote's lines.
              tasks:
                assessment?.lines ??
                version?.lines.map((line) => ({
                  task: line.description,
                  category: line.category,
                  minutesLow: line.minutes,
                  minutesHigh: line.minutes,
                })) ??
                [],
              quote: version
                ? {
                    pricing: version.pricing,
                    lines: version.lines.map((line) => ({
                      task: line.description,
                      category: line.category,
                      minutes: line.minutes,
                      aiMinutes: line.aiMinutes,
                      timeSource: line.timeSource,
                      labourPence: line.labourPence,
                      materialsPence: line.materialsPence,
                      floorPence: line.floorPence,
                      ceilingPence: line.ceilingPence,
                    })),
                    minutes: version.lines.reduce((n, l) => n + l.minutes, 0),
                    totalPence: version.totalPence,
                    labourPayPence: payOf(version, settings.settings.handymanLabourSharePercent),
                    materialChargePence: version.materialsPence,
                    reimbursementPence: 0,
                    estimatorFailed: version.lines.some((l) => l.timeSource === 'fallback')
                      ? 'Reference fallback used'
                      : null,
                  }
                : null,
              errors: [...errors],
            };
          });
          if (scenario.toneOnly || last.complete || errors.length || guard.add(0).stop) break;
          at = new Date(at.getTime() + 60000);
        }
        if (!last) throw new Error('No quality observation');
        if (!last.complete)
          last.errors.push('Six bounded customer turns ended without a draft or Ben handover');
        return last;
      },
    });
    console.log(
      `${outcome.report.status}: ${outcome.report.completed}/${outcome.report.requested}; ${outcome.report.spentPence}p. Report ${join(out, 'report.json')}`,
    );
    return outcome.exitCode;
  } finally {
    await resources.database?.close();
  }
}
// Importing the guarded adapter in deterministic tests never starts a paid run.
if (process.argv[1]?.endsWith('/quality-live.ts'))
  qualityMain().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
