/**
 * The guarantee question is settled as asked only once it went (HAO-1119, review finding
 * guarantee-refused-question-settles-as-asked; desk rulebook B14: ask once, and nothing waits on a question
 * the customer never received).
 */
import { describe, expect, it } from 'vitest';
import { claimQuestionUnsent } from './desk-intake';

describe('the guarantee question the case router sends', () => {
  it('leaves the intake settled as asked when it went', () => {
    expect(claimQuestionUnsent({ claimQuestion: 'sent' })).toBeNull();
  });

  it('is settled as unsent when the gate held or refused it, so no answer is waited for', () => {
    expect(claimQuestionUnsent({ claimQuestion: 'held' })).toEqual({
      outcome: 'skipped',
      reason: 'claim_unsent',
    });
    expect(claimQuestionUnsent(undefined)).toEqual({ outcome: 'skipped', reason: 'claim_unsent' });
  });

  it('is thrown for the queue to retry when the send failed', () => {
    expect(() => claimQuestionUnsent({ claimQuestion: 'failed' })).toThrow('did not send');
  });
});
