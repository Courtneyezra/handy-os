import type { ObjectStore, PhotoSigner } from '@handy-os/orchestration';
import { signDocumentRead } from '@handy-os/orchestration';

/** A memory-store path is relative to this API. An S3 URL is already absolute. */
export function absoluteObjectUrl(requestUrl: string, signed: string): string {
  if (/^https?:\/\//i.test(signed)) return signed;
  return new URL(signed, requestUrl).href;
}

/** The reader of an inventory photo's address, for a view of a home's file. */
export const photoSigner =
  (store: ObjectStore, requestUrl: string): PhotoSigner =>
  async (document) => {
    const signed = await signDocumentRead(store, document);
    return signed ? absoluteObjectUrl(requestUrl, signed) : null;
  };
