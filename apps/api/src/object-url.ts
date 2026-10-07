/** A memory-store path is relative to this API. An S3 URL is already absolute. */
export function absoluteObjectUrl(requestUrl: string, signed: string): string {
  if (/^https?:\/\//i.test(signed)) return signed;
  return new URL(signed, requestUrl).href;
}
