import { createHash } from 'node:crypto';

/** The same UUID for the same text: a purchase's record key as the cause of the pay change it made. */
export function uuidOfKey(key: string): string {
  const hex = createHash('sha256').update(key).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
