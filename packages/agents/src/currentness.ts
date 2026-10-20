/** Superseded work is retried from current input by the queue, never converted into a successful hold. */
export function rethrowObsoleteWork(error: unknown): void {
  if (
    error instanceof Error &&
    (('code' in error && error.code === 'stale_desk_input') || error.name === 'LostQueueClaimError')
  )
    throw error;
}
