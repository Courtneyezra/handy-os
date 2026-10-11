/**
 * The evidence and leftover-report gate. Final completion also requires validateCompletion.
 *
 * COMPLETION_SIGNOFF = 'signature_or_customer_confirmation'. The customer signs, or they confirm
 * (happy, or not happy with a reason). Either satisfies this local evidence gate. Final validation
 * holds `not_happy` for Ben; the reason stays on the completion row.
 *
 * Every task needs a before photo and an after photo. A job with no tasks needs one photo of the
 * finished work. The leftover report is answered: nothing to report, or a note of snags, extras or
 * access. Materials variance is not a gate.
 *
 * Pure: no IO, no clock. The caller loads the rows and stores the signature only after this passes.
 */

/** The legacy evidence gate's accepted sign-off forms. */
export const COMPLETION_SIGNOFF = 'signature_or_customer_confirmation' as const;

export interface CompletionPhoto {
  taskId: string | null;
  /** `before` and `after` are the two a task needs. `after` with no tasks is the finished-work photo. */
  phase: 'before' | 'after';
}

export interface CompletionSignOff {
  /** A signature image was handed over with the completion. */
  signature: boolean;
  verdict: 'happy' | 'not_happy' | null;
  /** Required when the verdict is `not_happy`. Not stored on the event. */
  reason: string | null;
}

export interface CompletionLeftover {
  nothingToReport: boolean;
  snags: string | null;
  extras: string | null;
  accessNotes: string | null;
}

export interface CompletionInput {
  taskIds: readonly string[];
  photos: readonly CompletionPhoto[];
  signOff: CompletionSignOff;
  leftover: CompletionLeftover;
}

const filled = (value: string | null): boolean => typeof value === 'string' && value.trim().length > 0;

/**
 * Whether the evidence and leftover report are ready. `failures` names what is missing: `photo_before:<taskId>`,
 * `photo_after:<taskId>`, `photo_finished`, `sign_off`, `sign_off_reason`, `leftover`.
 */
export function completionGate(input: CompletionInput): { ready: boolean; failures: string[] } {
  const failures: string[] = [];
  if (input.taskIds.length === 0) {
    if (!input.photos.some((photo) => photo.phase === 'after')) failures.push('photo_finished');
  } else {
    for (const taskId of input.taskIds) {
      const photos = input.photos.filter((photo) => photo.taskId === taskId);
      if (!photos.some((photo) => photo.phase === 'before')) failures.push(`photo_before:${taskId}`);
      if (!photos.some((photo) => photo.phase === 'after')) failures.push(`photo_after:${taskId}`);
    }
  }

  const { signature, verdict, reason } = input.signOff;
  if (verdict === 'not_happy' && !filled(reason)) failures.push('sign_off_reason');
  else if (!signature && verdict !== 'happy' && verdict !== 'not_happy') failures.push('sign_off');

  const { leftover } = input;
  if (
    !leftover.nothingToReport &&
    !filled(leftover.snags) &&
    !filled(leftover.extras) &&
    !filled(leftover.accessNotes)
  )
    failures.push('leftover');

  return { ready: failures.length === 0, failures };
}
