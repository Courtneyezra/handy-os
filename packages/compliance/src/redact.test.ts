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
