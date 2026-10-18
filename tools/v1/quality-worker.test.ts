/** Smoke the live runner's worker/DB/report path with metered scripted model responses only. */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyRecord, noteModelCall, resetSpendMeterForTests, type ModelClient } from '@handy-os/agents';
import {
  FakeModelClient,
  routerReading,
  scopingReading,
  composerWrites,
  boundedScope,
} from '@handy-os/agents/testing';
import { createFakeModel } from '@handy-os/quoting/testing';
import { qualityMain } from './quality-live';
import type { QualityReport } from './quality-run';

const base = join(process.cwd(), 'eval-results', 'quality-worker-tests');
mkdirSync(base, { recursive: true });
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  resetSpendMeterForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('runs a selected scenario through intake, the actual estimator/engine and persisted quality output', async () => {
  const location = mkdtempSync(join(base, 'run-'));
  dirs.push(location);
  const quoting = createFakeModel();
  const fake = new FakeModelClient({
    router: () => routerReading(),
    composer: () => composerWrites('Thanks for the details.'),
    specialist: (call) => {
      if (call.system.includes('Scoping specialist'))
        return scopingReading({
          facts: [
            { key: 'job_type', value: 'Hang one small shelf' },
            { key: 'location', value: 'NG1 1AA' },
          ],
          answeredSubjects: ['job', 'postcode'],
          assessment: {
            ...boundedScope,
            lines: [{ ...boundedScope.lines[0]!, task: 'Hang one small shelf', category: 'shelving' }],
          },
        });
      if (call.tools?.some((tool) => tool.name === 'submit_build'))
        return {
          tool: 'submit_build',
          input: {
            lines: [{ lineIndex: 0, time: { minutes: 30, confidence: 'high', rangeMinutes: [20, 40] } }],
          },
        };
      if (call.user.startsWith('Customer:'))
        return {
          lines: [
            {
              title: 'Hang one small shelf',
              category: 'shelving',
              qty: 1,
              detail: null,
              assumptions: ['Existing wall supports suitable fixings'],
              notIncluded: [],
            },
          ],
          missing: [],
        };
      throw new Error('Unscripted specialist request');
    },
  });
  const client: ModelClient = {
    async structured(call) {
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'structured',
        usage: { inputTokens: 100, outputTokens: 50 },
      });
      // Quoting's public fake supplies each engine response; parse with the real requested schema.
      if (
        call.role === 'specialist' &&
        !call.system.includes('Scoping specialist') &&
        !call.tools?.some((tool) => tool.name === 'submit_build') &&
        !call.user.startsWith('Customer:')
      ) {
        for (const task of ['price_lines', 'polish_description', 'proposal_summary'] as const) {
          const candidate = await quoting.structured({
            task,
            system: call.system,
            user: call.user,
            schema: call.schema,
            maxTokens: call.maxTokens ?? 4000,
            temperature: 0,
          });
          const fit = call.schema.safeParse(candidate);
          if (fit.success)
            return {
              output: fit.data,
              record: emptyRecord(call.role, call.model, call.effort, 0),
              refused: false,
              error: null,
            };
        }
      }
      return fake.structured(call);
    },
  };
  const reports: QualityReport[] = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const exit = await qualityMain(['--only', '22'], {
    client,
    guardDir: location,
    outputRoot: location,
    onReport: (r) => reports.push(r),
  });
  const report = reports.at(-1)!;
  expect(report.error).toBeNull();
  expect(report.status).toBe('complete_needs_review');
  expect(report).toMatchObject({ requested: 1, completed: 1, passed: false });
  expect(exit).toBe(1);
  expect(report.spentPence).toBeGreaterThan(0);
  expect(report.rows[0]).toMatchObject({ id: 22, taskCoverage: true, categoryCoverage: true });
  expect(report.rows[0]!.observation.quote?.totalPence).toBeGreaterThan(0);
  expect(report.rows[0]!.observation.quote?.labourPayPence).toBeGreaterThan(0);
  expect(report.rows[0]!.observation.quote?.lines[0]?.timeSource).not.toBe('history');
}, 120000);

it('processes the five tone cases through intake and retains delivered responses', async () => {
  const location = mkdtempSync(join(base, 'tone-'));
  dirs.push(location);
  const fake = new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        assessment: {
          ...boundedScope,
          decision: 'needs_ben',
          reasons: ['Operator review required'],
          lines: [],
        },
      }),
    composer: () => composerWrites('Ben will review your enquiry.'),
  });
  const reports: QualityReport[] = [];
  const client: ModelClient = {
    async structured(call) {
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'structured',
        usage: { inputTokens: 100, outputTokens: 50 },
      });
      return fake.structured(call);
    },
  };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await qualityMain(['--only', '26,27,28,29,30'], {
    client,
    guardDir: location,
    outputRoot: location,
    onReport: (r) => reports.push(r),
  });
  const report = reports.at(-1)!;
  expect(report.error).toBeNull();
  expect(report.rows.map((r) => r.id)).toEqual([26, 27, 28, 29, 30]);
  expect(report.rows.every((r) => Array.isArray(r.observation.deliveredMessages))).toBe(true);
  expect(report.rows.find((r) => r.id === 29)!.observation.deliveredMessages).toEqual([]);
}, 120000);

it('records a durable scoping hold for Ben and stops before asking the customer again', async () => {
  const location = mkdtempSync(join(base, 'ben-'));
  dirs.push(location);
  const fake = new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        assessment: {
          ...boundedScope,
          decision: 'needs_ben',
          reasons: ['Task cannot be established'],
          lines: [],
        },
      }),
    composer: () => composerWrites('Ben will review your enquiry.'),
  });
  const client: ModelClient = {
    async structured(call) {
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'structured',
        usage: { inputTokens: 100, outputTokens: 50 },
      });
      return fake.structured(call);
    },
  };
  const reports: QualityReport[] = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await qualityMain(['--only', '11'], {
    client,
    guardDir: location,
    outputRoot: location,
    onReport: (r) => reports.push(r),
  });
  const report = reports.at(-1)!;
  expect(report).toMatchObject({
    completed: 1,
    requested: 1,
    status: 'complete_needs_review',
    passed: false,
  });
  expect(report.rows[0]!.observation.handedToBen).toBe(true);
  expect(report.rows[0]!.observation.scopeDecision).toBe('needs_ben');
  expect(report.rows[0]!.observation.handoverReasons?.length).toBeGreaterThan(0);
  expect(report.rows[0]!.observation.errors).toEqual([]);
  expect(fake.calls.filter((call) => call.role === 'specialist')).toHaveLength(1);
}, 120000);
