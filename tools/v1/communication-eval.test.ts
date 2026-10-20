import { expect, it } from 'vitest';
import { FakeModelClient } from '@handy-os/agents/testing';
import {
  communicationFixtures,
  evaluateCommunication,
  validateCommunicationFixtures,
} from './communication-eval';
import { detectOptOut } from '@handy-os/comms';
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
