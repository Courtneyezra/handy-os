/**
 * Upload one job file: ask for a signed URL, PUT the bytes there, then confirm the object exists.
 * The phone's bytes never go on the JSON command. A file already confirmed comes back as stored,
 * with nothing to PUT.
 */
import type { ApiClient } from '../api/client';
import { sha256Hex } from './photo';

export type UploadKind = 'before' | 'after' | 'receipt' | 'signature' | 'price_photo';

export async function uploadJobFile(
  client: ApiClient,
  jobId: string,
  file: File,
  kind: UploadKind,
  taskId?: string,
) {
  const granted = await client.post(
    'jobFileUpload',
    { jobId },
    {
      kind,
      contentType: file.type.toLowerCase(),
      byteLength: file.size,
      sha256: await sha256Hex(file),
      ...(taskId ? { taskId } : {}),
    },
  );
  if (!('uploadUrl' in granted)) return granted;
  await client.put(granted.uploadUrl, file, granted.headers);
  return client.post('jobFileStored', { jobId, documentId: granted.documentId }, {});
}
