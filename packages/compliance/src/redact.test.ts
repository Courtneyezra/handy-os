import { expect, it } from 'vitest';
import { redactWords } from './redact';

it('erases lowercase free text in nested case-file fields while retaining structure', () => {
  expect(
    redactWords({
      stage: 'scoping',
      held: [{ asked: 'alice', reason: 'alice', failures: ['alice'] }],
      companyName: 'alice',
      extra: 'alice',
    }),
  ).toEqual({
    stage: 'scoping',
    held: [{ asked: '[erased]', reason: '[erased]', failures: ['[erased]'] }],
    companyName: '[erased]',
    extra: '[erased]',
  });
});

it('removes the entire customer picture, evidence history and presentation derivatives on erasure', () => {
  const redacted = redactWords({
    id: 'case-1',
    context: {
      picture: {
        version: 4,
        facts: [{ value: 'landlord' }],
        history: [{ value: 'concise' }],
        evidence: [{ quote: 'My rental' }],
      },
      presentations: [{ directives: { leadWith: 'scope_certainty' } }],
    },
  });
  expect(redacted).toEqual({ id: 'case-1', context: null });
});
