/** Smoke the live runner's worker/DB/report path with metered scripted model responses only. */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CASE_ROUTER_SYSTEM,
  EXTRACTION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  emptyRecord,
  resetSpendMeterForTests,
} from '@handy-os/agents';
import { FakeModelClient, scopingReading, composerWrites, boundedScope } from '@handy-os/agents/testing';
import { createFakeModel } from '@handy-os/quoting/testing';
import { qualityMain } from './quality-live';
import type { QualityReport } from './quality-run';
import { leadScript, leadSend, metered, routerScript } from './scripted-production';

/** The lead agent's brief field, as `update_brief` takes it: stated outright in the customer's first message. */
const said = (value: unknown) => ({ value, confidence: 0.95, evidence_message: 1 });

const base = join(process.cwd(), 'eval-results', 'quality-worker-tests');
mkdirSync(base, { recursive: true });
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  resetSpendMeterForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('runs a selected scenario through intake, the production drafter and persisted quality output', async () => {
  const location = mkdtempSync(join(base, 'run-'));
  dirs.push(location);
  const quoting = createFakeModel();
  const fake = new FakeModelClient({
    router: routerScript,
    // The lead agent records the shelf job's brief, so the gate passes and the quote is drafted.
    lead: leadScript(() => [
      {
        name: 'update_brief',
        input: {
          category: 'shelving',
          fields: {
            job_type: said('Hang one small shelf'),
            shelf_count: said('1'),
            wall_type: said('plasterboard'),
            customer_supplies_shelves: said('yes'),
            postcode: said('NG1 1AA'),
          },
        },
      },
      { name: 'transition', input: { to_stage: 'ready' } },
      leadSend('Thanks, that is everything I need. Your quote will follow.'),
    ]),
    // The quote message composer (`QUOTE_MESSAGE_SYSTEM`) shares the role: an empty message is refused by
    // its framework and the short fixed message goes.
    composer: () => ({ ...composerWrites('Thanks for the details.'), message: '' }),
    specialist: (call) => {
      // The lead agent's brief, read from the conversation: the shelf job's fields, as the customer said them.
      if (call.system === EXTRACTION_SYSTEM) {
        if (call.user.startsWith('Choose the job category')) return { category: 'shelving' };
        const said = (value: unknown) => ({ value, basis: 'said', message: 1 });
        return {
          statements: [
            { message: 1, fact: 'hang a single shelf', kind: 'job_detail', recorded_as: 'job_type' },
          ],
          fields: [
            { key: 'postcode', ...said('NG1 1AA') },
            { key: 'job_type', ...said('hang one small shelf') },
            { key: 'shelf_count', ...said(1) },
            { key: 'wall_type', ...said('plasterboard') },
            { key: 'customer_supplies_shelves', ...said(true) },
          ],
          flags: [],
          counts: [],
          terms: [],
        };
      }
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
      // The quote agent drafts the scoped job: it is the production worker's default drafter.
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM))
        return {
          lines: [
            {
              line_key: null,
              description: 'Put up one customer-supplied shelf',
              hours: 0.5,
              materials: [],
              confidence: 0.8,
              assumptions: ['Existing wall supports suitable fixings'],
              category: 'shelving',
              not_included: [],
              scope_steps: ['Mark and drill the fixings', 'Fit the shelf level', 'Clear away'],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: 'We will put up your shelf on the plasterboard wall.',
          headline: 'Your shelf, up and level',
          job_top_line: 'One shelf put up',
        };
      throw new Error('Unscripted specialist request');
    },
  });
  const client = metered(fake, async (call) => {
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
  });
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
  // The production desk ran: the case router read the enquiry and the lead agent scoped it.
  expect(fake.calls.some((call) => call.system === CASE_ROUTER_SYSTEM)).toBe(true);
  expect(fake.calls.some((call) => call.role === 'lead')).toBe(true);
}, 120000);

it('processes the five tone cases through intake and retains delivered responses', async () => {
  const location = mkdtempSync(join(base, 'tone-'));
  dirs.push(location);
  const fake = new FakeModelClient({
    router: routerScript,
    lead: leadScript(() => [leadSend('Thanks, I have your message. What needs doing?')]),
    // The lead agent's brief: no job category fits these messages.
    specialist: ({ user }) =>
      user.startsWith('Choose the job category')
        ? { category: null }
        : { statements: [], fields: [], flags: [], counts: [], terms: [] },
    composer: () => composerWrites('Ben will review your enquiry.'),
  });
  const reports: QualityReport[] = [];
  const client = metered(fake);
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

// The owner's approved plan: a flag is only a note, and a refused reply is rewritten once; a
// second refusal is held for Ben as a fault, which the runner records as handed to him.
it('records a reply refused twice as handed to Ben, and stops before asking the customer again', async () => {
  const location = mkdtempSync(join(base, 'ben-'));
  dirs.push(location);
  const fake = new FakeModelClient({
    router: routerScript,
    lead: leadScript(() => [
      { name: 'flag_human', input: { reason: 'customer_request', note: 'Customer asks for a call' } },
      leadSend('No problem, I will give you a ring.'),
    ]),
    // The lead agent's brief: no job category fits a few unnamed bits.
    specialist: ({ user }) =>
      user.startsWith('Choose the job category')
        ? { category: null }
        : { statements: [], fields: [], flags: [], counts: [], terms: [] },
    composer: () => composerWrites('Ben will review your enquiry.'),
  });
  const client = metered(fake);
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
  expect(report.rows[0]!.observation.handoverReasons?.length).toBeGreaterThan(0);
  expect(report.rows[0]!.observation.errors).toEqual([]);
  expect(report.rows[0]!.observation.handoverReasons).toContain('communication_unresolved_hold');
  expect(report.rows[0]!.observation.deliveredMessages).toEqual([]);
  // One customer turn: the tool round and its closing answers, then the one rewrite before the hold
  // (a send refused with nothing staged gets it too), and no second turn.
  expect(fake.calls.filter((call) => call.role === 'lead')).toHaveLength(6);
}, 120000);
