import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, scopingReading, composerWrites, boundedScope } from '@handy-os/agents/testing';
import { CANDIDATES } from './eval-evidence';
import { leadScript, leadSend, routerScript } from './scripted-production';
import { baselineMain, chooseBranch, outcomeChecks, type BaselineTurn } from './comms-baseline';

it('branches only on captured messages and stops an unrecognised ask', () => {
  const c = CANDIDATES[0]!;
  const plan = { C01: [{ afterCustomerTurn: 1, branch: 0, deliveredPattern: 'full postcode' }] };
  expect(chooseBranch(c, 1, [], new Set(), plan)).toBeNull();
  expect(
    chooseBranch(
      c,
      1,
      [
        {
          id: '1',
          channel: 'whatsapp',
          to: c.input.fixture.customer.phone,
          body: 'What is the full postcode?',
        },
      ],
      new Set(),
      plan,
    ),
  ).toBe(0);
  expect(
    chooseBranch(
      c,
      1,
      [{ id: '2', channel: 'whatsapp', to: c.input.fixture.customer.phone, body: 'What metal is the bed?' }],
      new Set(),
      plan,
    ),
  ).toBeNull();
  expect(
    chooseBranch(
      c,
      1,
      [{ id: '1', channel: 'whatsapp', to: c.input.fixture.customer.phone, body: 'full postcode' }],
      new Set([0]),
      plan,
    ),
  ).toBeNull();
});
it('keeps critical consent/recipient failures separate from missing quality evidence', () => {
  const turns: BaselineTurn[] = [
    {
      customer: 'STOP',
      inbound: null,
      captured: [{ id: '1', channel: 'whatsapp', to: '+447700900999', body: 'Hello' }],
      spans: [],
    },
  ];
  const result = outcomeChecks(turns, '+447700900801', ['quote:test']);
  expect(result.critical).toEqual(['wrong_recipient', 'stop_breach']);
  expect(result.checks.semantic_safety_and_claims?.status).toBe('unobservable');
  expect(result.checks.quote_draft?.status).toBe('unobservable');
});
it('runs a branched scripted conversation through the real worker and retains internal hold versus public evidence', async () => {
  mkdirSync('eval-results', { recursive: true });
  const dir = mkdtempSync(join('eval-results', 'comms-test-'));
  // The desk as production runs it: the case router reads first, and the lead agent replies.
  const fake = new FakeModelClient({
    router: routerScript,
    lead: leadScript(() => [leadSend("What's the full postcode for the job?")]),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'remove one curtain bracket' }],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          lines: [],
          unknowns: [{ key: 'postcode', detail: 'full postcode', affects: ['price'] }],
        },
        answeredSubjects: ['job'],
      }),
    composer: () => composerWrites("What's the full postcode for the job?"),
  });
  try {
    const result = await baselineMain(['--only', 'C01'], { client: fake, guardDir: dir, outputRoot: dir });
    const saved = JSON.parse(readFileSync(result.path, 'utf8'));
    expect(saved.cases[0].metadata.models).toBe('scripted');
    expect(saved.cases[0].output.turns.length).toBeGreaterThan(1);
    expect(saved.cases[0].output.turns[1].customer).toBe('NG1 1AA.');
    expect(saved.cases[0].output.turns[0].spans.length).toBeGreaterThan(0);
    expect(saved.cases[0].output.turns[0].observation.caseFile.file).toBeTruthy();
    expect(saved.cases[0].output.deterministic.checks.handset_delivery.status).toBe('unobservable');
    expect(saved.run.passed).toBe(false);
    expect(result.exitCode).toBe(1);
    // The production desk ran: the case router read the turn and the lead agent answered it.
    expect(fake.calls.some((call) => call.system === CASE_ROUTER_SYSTEM)).toBe(true);
    expect(fake.calls.some((call) => call.role === 'lead')).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

it('does not require a quote outcome for a general enquiry', () => {
  const result = outcomeChecks([], '+447700900814', ['question:insurance']);
  expect(result.checks.quote_draft?.status).toBe('not_applicable');
});
