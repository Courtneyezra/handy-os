import { describe, expect, it } from 'vitest';
import { COMPLETION_SIGNOFF, completionGate, type CompletionInput } from './completion-gate';

const ready: CompletionInput = {
  taskIds: ['task-a', 'task-b'],
  photos: [
    { taskId: 'task-a', phase: 'before' },
    { taskId: 'task-a', phase: 'after' },
    { taskId: 'task-b', phase: 'before' },
    { taskId: 'task-b', phase: 'after' },
  ],
  signOff: { signature: true, verdict: null, reason: null },
  leftover: { nothingToReport: true, snags: null, extras: null, accessNotes: null },
};

describe('completion gate', () => {
  it('names the sign-off rule: a signature or the customer’s confirmation', () => {
    expect(COMPLETION_SIGNOFF).toBe('signature_or_customer_confirmation');
  });

  it('passes on a signature, and on a happy confirmation with no signature', () => {
    expect(completionGate(ready).ready).toBe(true);
    expect(
      completionGate({
        ...ready,
        signOff: { signature: false, verdict: 'happy', reason: null },
      }).ready,
    ).toBe(true);
  });

  it('refuses a missing photo per task, a sign-off with no reason, and a leftover report nobody answered', () => {
    const result = completionGate({
      ...ready,
      photos: [{ taskId: 'task-a', phase: 'before' }],
      signOff: { signature: false, verdict: 'not_happy', reason: '  ' },
      leftover: { nothingToReport: false, snags: null, extras: null, accessNotes: null },
    });
    expect(result.ready).toBe(false);
    expect(result.failures).toEqual([
      'photo_after:task-a',
      'photo_before:task-b',
      'photo_after:task-b',
      'sign_off_reason',
      'leftover',
    ]);
  });

  it('a not-happy confirmation with a reason still completes, and a job with no tasks needs one finished photo', () => {
    expect(
      completionGate({
        ...ready,
        signOff: { signature: false, verdict: 'not_happy', reason: 'The silicone is messy' },
      }).ready,
    ).toBe(true);
    expect(
      completionGate({
        taskIds: [],
        photos: [],
        signOff: { signature: true, verdict: null, reason: null },
        leftover: { nothingToReport: false, snags: 'One tile is proud', extras: null, accessNotes: null },
      }).failures,
    ).toEqual(['photo_finished']);
    expect(
      completionGate({
        taskIds: [],
        photos: [{ taskId: null, phase: 'after' }],
        signOff: { signature: false, verdict: 'happy', reason: null },
        leftover: { nothingToReport: true, snags: null, extras: null, accessNotes: null },
      }).ready,
    ).toBe(true);
  });
});
