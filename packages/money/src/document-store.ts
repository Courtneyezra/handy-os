/**
 * Where a document's bytes are kept, under the `storageKey` its `documents` row points at. The row is
 * written in the same transaction the bytes are put in, so a row never points at nothing.
 *
 * The in-memory fake below is what tests and an unconfigured host use. The durable store is
 * `object-store.ts`: the same S3 bucket, selected by `documentStoreFromEnv` when the file-store
 * variables are set. A row claims that store's durability.
 *
 * The balance invoice's PDF is kept under a key with a token in it. The token is the customer's whole
 * credential for the link: it carries the business it belongs to, so a request can be put in that
 * business's scope before anything is read, and a random part that cannot be guessed.
 */
import { randomBytes } from 'node:crypto';
import { isUuid, refuseProductionHost, type DocumentDurability } from '@handy-os/contracts';

export interface DocumentStore {
  /** What a row pointing into this store may claim: `local_only` until the store survives a restart. */
  readonly durability: DocumentDurability;
  /** Keep these bytes under this key. Putting the same key again replaces them. */
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** The bytes under this key, or null when nothing is kept there. */
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
}

export interface FakeDocumentStore extends DocumentStore {
  readonly kept: ReadonlyMap<string, { bytes: Uint8Array; contentType: string }>;
}

export function createFakeDocumentStore(): FakeDocumentStore {
  refuseProductionHost('the fake document store');
  const kept = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    durability: 'local_only',
    kept,
    async put(key, bytes, contentType) {
      kept.set(key, { bytes: Uint8Array.from(bytes), contentType });
    },
    async get(key) {
      return kept.get(key) ?? null;
    },
  };
}

const SECRET_BYTES = 16;
const BUSINESS_CHARS = 22;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{44}$/;

/** A new token for a balance invoice's PDF of this business. */
export function newInvoicePdfToken(businessId: string): string {
  if (!isUuid(businessId)) throw new TypeError('an invoice belongs to a business: businessId must be a uuid');
  const business = Buffer.from(businessId.replaceAll('-', ''), 'hex').toString('base64url');
  return business + randomBytes(SECRET_BYTES).toString('base64url');
}

/** The business a token says it belongs to, or null when it is not a token at all. Proves nothing by itself. */
export function businessOfInvoicePdfToken(token: unknown): string | null {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const hex = Buffer.from(token.slice(0, BUSINESS_CHARS), 'base64url').toString('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return isUuid(id) ? id : null;
}

/** The storage key of a balance invoice's PDF, from its token. */
export const invoicePdfStorageKey = (token: string): string => `invoice-pdf/${token}.pdf`;
