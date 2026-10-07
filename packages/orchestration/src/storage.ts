/**
 * The job's files live in the one object store (@handy-os/money). Re-exported here so a job command
 * does not grow a second store. The memory store is what tests and a local run use.
 */
export {
  isMemoryObjectStore,
  memoryObjectStore,
  objectStoreFromEnv,
  type MemoryObjectStore,
  type ObjectStore,
  type SignedUpload,
} from '@handy-os/money';

/** The key a document row points at. The business and the job are in it, so two businesses cannot collide. */
export function documentStorageKey(input: {
  businessId: string;
  jobId: string;
  kind: string;
  taskId: string | null;
  sha256: string;
}): string {
  return `${input.businessId}/${input.jobId}/${input.kind}/${input.taskId ?? 'job'}/${input.sha256}`;
}
