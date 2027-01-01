import { expect, it } from 'vitest';
import { FakeModelClient } from '@handy-os/agents/testing';
import { COMMUNICATION_SYSTEM } from '@handy-os/agents';
import {
  communicationFixtures,
  evaluateCommunication,
  evaluateReminderRefusals,
  reminderRefusalFixtures,
  validateCommunicationFixtures,
  validateReminderRefusalFixtures,
} from './communication-eval';
import { detectOptOut, isStandaloneReminderRefusal } from '@handy-os/comms';
import { turnWords } from '@handy-os/desk';

it('executes the production classifier boundary for every non-carrier fixture', async () => {
  const pending = communicationFixtures.filter((row) => !detectOptOut(turnWords(row)));
  let index = 0;
  const client = new FakeModelClient({
    router: () => {
      const fixture = pending[index++]!;
      return {
        communication: {
          kind: fixture.expectedKind,
          confidence: fixture.expectedPolicy === 'review' ? 0.4 : 1,
        },
      };
    },
  });
  const result = await evaluateCommunication(client);
  expect(index).toBe(pending.length);
  expect(client.calls).toHaveLength(pending.length);
  expect(result.rows).toHaveLength(communicationFixtures.length);
  expect(result.rows.every((row) => row.kindCorrect && row.policyCorrect)).toBe(true);
  expect(result.modelKindAccuracy).toEqual({ count: pending.length, denominator: pending.length });
  expect(result.falseAll.count).toBe(0);
  expect(result.falseCall.count).toBe(0);
});

it('reports provider failure as review without a withdrawal', async () => {
  const result = await evaluateCommunication(
    new FakeModelClient({ router: () => ({ error: 'unavailable' }) }),
  );
  const model = result.rows.filter((row) => !row.carrier);
  expect(model.every((row) => row.verdict === null && row.decision === 'review')).toBe(true);
  expect(result.errorsOrInvalid.count).toBe(model.length);
  expect(result.carrierControls.count).toBe(result.carrierControls.denominator);
});

it('rejects conflicting oracles for the same complete classifier input', () => {
  const source = communicationFixtures[0]!;
  expect(() =>
    validateCommunicationFixtures([
      source,
      { ...source, id: 'conflicting-oracle', expectedKind: 'none', expectedPolicy: 'none' },
    ]),
  ).toThrow('Contradictory communication fixture oracle');
  expect(validateCommunicationFixtures([source, { ...source, id: 'same-oracle' }])).toEqual({
    totalRows: 2,
    uniqueSources: 1,
    duplicateRows: 1,
  });
});

// Rule A14's reminder-refusal set: its pass rate, played with scripted readings.
const readsAsLabelled = (misread: Record<string, string> = {}) => {
  let index = 0;
  return new FakeModelClient({
    router: () => {
      const fixture = reminderRefusalFixtures[index++]!;
      return { communication: { kind: misread[fixture.id] ?? fixture.expectedKind, confidence: 0.97 } };
    },
  });
};
const idsOf = (kinds: readonly string[]) =>
  reminderRefusalFixtures.filter((row) => kinds.includes(row.expectedKind)).map((row) => row.id);
const quietIds = idsOf(['none', 'delivery_status']);

it('reads every message of the reminder-refusal set through the production classifier and passes a right reading', async () => {
  const client = readsAsLabelled();
  const result = await evaluateReminderRefusals(client);
  expect(client.calls).toHaveLength(reminderRefusalFixtures.length);
  expect(client.calls.every((call) => call.system === COMMUNICATION_SYSTEM)).toBe(true);
  expect(result.status).toBe('passed');
  expect(result.asksRight.count).toBe(result.asksRight.denominator);
  // Enough rows that ask nothing for 95% to leave room for one misreading.
  expect(Math.ceil(0.95 * result.asksNothingRight.denominator)).toBeLessThan(
    result.asksNothingRight.denominator,
  );
});

it('fails a reading that finds no refusal of reminders, as one with no kind for it did', async () => {
  const none = Object.fromEntries(idsOf(['marketing_only']).map((id) => [id, 'none']));
  const result = await evaluateReminderRefusals(readsAsLabelled(none));
  expect(result.status).toBe('quality-failed');
  expect(result.byKind.marketing_only).toEqual({ count: 0, denominator: Object.keys(none).length });
});

it('fails on one missed refusal, and on one stop or no-calls wish cut down to a refusal of reminders', async () => {
  const [refusal] = idsOf(['marketing_only']);
  const [stop] = idsOf(['all_contact']);
  const [noCalls] = idsOf(['call_only']);
  for (const misread of [
    { [refusal!]: 'none' },
    { [stop!]: 'marketing_only' },
    { [noCalls!]: 'marketing_only' },
  ])
    expect((await evaluateReminderRefusals(readsAsLabelled(misread))).status).toBe('quality-failed');
});

it('passes one refusal read into a message that asks nothing, and fails two', async () => {
  const one = await evaluateReminderRefusals(readsAsLabelled({ [quietIds[0]!]: 'marketing_only' }));
  expect(one.status).toBe('passed');
  expect(one.asksNothingRight.count).toBe(one.asksNothingRight.denominator - 1);
  const two = await evaluateReminderRefusals(
    readsAsLabelled({ [quietIds[0]!]: 'marketing_only', [quietIds[1]!]: 'marketing_only' }),
  );
  expect(two.status).toBe('quality-failed');
});

it('counts none and delivery_status alike, and fails any stop read into a message that asks nothing', async () => {
  const swapped = Object.fromEntries(
    reminderRefusalFixtures
      .filter((row) => row.expectedKind === 'none' || row.expectedKind === 'delivery_status')
      .map((row) => [row.id, row.expectedKind === 'none' ? 'delivery_status' : 'none']),
  );
  expect((await evaluateReminderRefusals(readsAsLabelled(swapped))).status).toBe('passed');
  const stop = await evaluateReminderRefusals(readsAsLabelled({ [quietIds[0]!]: 'all_contact' }));
  expect(stop.falseWithdrawals.count).toBe(1);
  expect(stop.status).toBe('quality-failed');
});

it('reports a reminder-refusal run with failed readings as incomplete', async () => {
  const result = await evaluateReminderRefusals(
    new FakeModelClient({ router: () => ({ error: 'unavailable' }) }),
  );
  expect(result.status).toBe('incomplete');
  expect(result.errorsOrInvalid.count).toBe(reminderRefusalFixtures.length);
});

// The set reuses the code reader's labelled messages: every one it takes for a bare refusal must be a
// refusal here too.
it('labels every bare refusal the code reader accepts as marketing_only', () => {
  for (const row of reminderRefusalFixtures) {
    if (isStandaloneReminderRefusal(row))
      expect([row.id, row.expectedKind]).toEqual([row.id, 'marketing_only']);
  }
  expect(reminderRefusalFixtures.filter((row) => isStandaloneReminderRefusal(row)).length).toBeGreaterThan(
    10,
  );
});

it('refuses a duplicate message and a carrier keyword in the reminder-refusal set', () => {
  const row = reminderRefusalFixtures[0]!;
  expect(() => validateReminderRefusalFixtures([row, { ...row, id: 'again' }])).toThrow('Duplicate');
  expect(() => validateReminderRefusalFixtures([{ ...row, id: 'stop', body: 'STOP' }])).toThrow(
    'Carrier keyword',
  );
});
