/**
 * The one object store behind a document row. Bytes live here; the `documents` row points at them
 * by `storageKey` and may claim `stored` only when this store is the durable one.
 *
 * Two implementations. `memoryObjectStore` keeps bytes in the process: tests and a local run use
 * it, and a restart loses them, so its durability is `local_only` unless a test says otherwise.
 * `s3ObjectStore` speaks the S3 API to Hetzner Object Storage or Cloudflare R2. The endpoint, the
 * bucket and the keys come from the environment (`objectStoreFromEnv`); nothing here has a live
 * key of its own.
 *
 * A phone never sends the bytes to the API. `signUpload` is a PUT the job's assignee performs,
 * bound to the declared type, size and sha256 so the store refuses any other body, and `signRead` is a GET for someone the API has already allowed to see the document. The memory
 * store's URLs are paths (`/object-uploads/:token`, `/object-reads/:token`) the API serves. The
 * S3 store's URLs are on the bucket. The bucket has to allow the web app's origin to PUT and GET;
 * that is hosting, not a second store.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { refuseProductionHost, type DocumentDurability } from '@handy-os/contracts';
import type { DocumentStore } from './document-store';

const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
const EMPTY_PAYLOAD = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const ALGORITHM = 'AWS4-HMAC-SHA256';

export interface SignedUpload {
  /** Absolute on S3. A path on the memory store; the API makes it absolute for the browser. */
  url: string;
  headers: Record<string, string>;
}

export interface ObjectStore {
  /** What a document may claim once its object is in this store. */
  readonly durability: DocumentDurability;
  signUpload(input: {
    storageKey: string;
    contentType: string;
    byteLength: number;
    sha256: string;
  }): Promise<SignedUpload>;
  /**
   * A URL for the object. The memory store answers null when it does not hold it; the S3 store
   * signs without asking the bucket, so the caller reads a confirmed (`stored`) row first.
   */
  signRead(storageKey: string): Promise<string | null>;
  /** The size and type, or null when the object is absent. A store error is thrown, not hidden. */
  head(storageKey: string): Promise<{ byteLength: number; contentType: string } | null>;
  put(storageKey: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(storageKey: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  /**
   * Remove the object for good: erasure and retention (@handy-os/compliance). Removing one that is
   * already absent is not an error, so a retried erasure finishes. A store error is thrown.
   */
  delete(storageKey: string): Promise<void>;
}

export interface MemoryObjectStore extends ObjectStore {
  /** Take a PUT a `signUpload` URL pointed at. False when the token, type, size or hash does not match. */
  receive(token: string, bytes: Uint8Array, contentType: string): Promise<boolean>;
  /** The bytes a `signRead` URL points at, or null when the token is not live. */
  readGranted(token: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
}

export function isMemoryObjectStore(store: ObjectStore): store is MemoryObjectStore {
  return typeof (store as MemoryObjectStore).receive === 'function';
}

const GRANT_MS = 10 * 60 * 1000;

interface UploadGrant {
  storageKey: string;
  contentType: string;
  byteLength: number;
  sha256: string;
  expiresAt: number;
}

interface ReadGrant {
  storageKey: string;
  expiresAt: number;
}

/**
 * An in-memory store. `durability` is what a confirmed document may claim. The default is
 * `local_only`: the bytes die with the process. A test of the durable flip passes `stored`.
 */
export function memoryObjectStore(options?: {
  durability?: DocumentDurability;
  now?: () => Date;
}): MemoryObjectStore {
  refuseProductionHost('the memory object store');
  const durability = options?.durability ?? 'local_only';
  const now = options?.now ?? (() => new Date());
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const uploads = new Map<string, UploadGrant>();
  const reads = new Map<string, ReadGrant>();
  const token = (): string => randomBytes(24).toString('base64url');

  return {
    durability,
    async signUpload({ storageKey, contentType, byteLength, sha256 }) {
      const grant = token();
      uploads.set(grant, {
        storageKey,
        contentType,
        byteLength,
        sha256,
        expiresAt: now().getTime() + GRANT_MS,
      });
      return { url: `/object-uploads/${grant}`, headers: { 'content-type': contentType } };
    },
    async signRead(storageKey) {
      if (!objects.has(storageKey)) return null;
      const grant = token();
      reads.set(grant, { storageKey, expiresAt: now().getTime() + GRANT_MS });
      return `/object-reads/${grant}`;
    },
    async head(storageKey) {
      const object = objects.get(storageKey);
      return object ? { byteLength: object.bytes.byteLength, contentType: object.contentType } : null;
    },
    async put(storageKey, bytes, contentType) {
      objects.set(storageKey, { bytes: Uint8Array.from(bytes), contentType });
    },
    async get(storageKey) {
      const object = objects.get(storageKey);
      return object ? { bytes: Uint8Array.from(object.bytes), contentType: object.contentType } : null;
    },
    async delete(storageKey) {
      objects.delete(storageKey);
    },
    async receive(grant, bytes, contentType) {
      const upload = uploads.get(grant);
      if (!upload || upload.expiresAt <= now().getTime()) return false;
      if (upload.contentType !== contentType || upload.byteLength !== bytes.byteLength) return false;
      if (sha256Hex(bytes) !== upload.sha256) return false;
      objects.set(upload.storageKey, { bytes: Uint8Array.from(bytes), contentType });
      return true;
    },
    async readGranted(grant) {
      const read = reads.get(grant);
      if (!read || read.expiresAt <= now().getTime()) return null;
      const object = objects.get(read.storageKey);
      return object ? { bytes: Uint8Array.from(object.bytes), contentType: object.contentType } : null;
    },
  };
}

export class ObjectStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObjectStoreError';
  }
}

/** Encode one path segment the way Signature Version 4 encodes a URI. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodePath(value: string): string {
  return value.split('/').map(encodeRfc3986).join('/');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string | Uint8Array): string {
  const hash = createHash('sha256');
  if (typeof data === 'string') hash.update(data, 'utf8');
  else hash.update(data);
  return hash.digest('hex');
}

function signingKey(secret: string, dateStamp: string, region: string): Buffer {
  const date = hmac(`AWS4${secret}`, dateStamp);
  const regionKey = hmac(date, region);
  const service = hmac(regionKey, 's3');
  return hmac(service, 'aws4_request');
}

function amzTimes(now: Date): { amzDate: string; dateStamp: string } {
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD';
  host: string;
  canonicalUri: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  expiresSeconds: number;
  now: Date;
  /** Headers besides `host` that the signature covers. The caller must send them. */
  headers?: Record<string, string>;
}

/**
 * The query string of a presigned S3 URL, without the leading `?`. Exported so the published
 * Signature Version 4 example can pin it. No request is made.
 */
export function presignQuery(input: PresignInput): string {
  const { amzDate, dateStamp } = amzTimes(input.now);
  const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const credential = `${input.accessKeyId}/${scope}`;
  const headerNames = ['host', ...Object.keys(input.headers ?? {})].map((name) => name.toLowerCase());
  headerNames.sort();
  const signedHeaders = headerNames.join(';');
  const params: Array<[string, string]> = [
    ['X-Amz-Algorithm', ALGORITHM],
    ['X-Amz-Credential', credential],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(input.expiresSeconds)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];
  params.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  const canonicalQuery = params
    .map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(value)}`)
    .join('&');
  const canonicalHeaders =
    headerNames
      .map((name) => {
        const value =
          name === 'host' ? input.host : (input.headers?.[name] ?? input.headers?.[name.toLowerCase()] ?? '');
        return `${name}:${value.trim()}`;
      })
      .join('\n') + '\n';
  const canonical = [
    input.method,
    input.canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    UNSIGNED_PAYLOAD,
  ].join('\n');
  const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(input.secretAccessKey, dateStamp, input.region))
    .update(stringToSign, 'utf8')
    .digest('hex');
  return `${canonicalQuery}&X-Amz-Signature=${signature}`;
}

interface S3Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  fetch: typeof fetch;
  now: () => Date;
  expiresSeconds: number;
}

function s3Target(config: S3Config, key: string): { host: string; canonicalUri: string; url: string } {
  const endpoint = new URL(config.endpoint);
  const host = endpoint.host;
  const canonicalUri = `/${encodePath(config.bucket)}/${encodePath(key)}`;
  return { host, canonicalUri, url: `${endpoint.protocol}//${host}${canonicalUri}` };
}

function authorizationHeader(
  config: S3Config,
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE',
  canonicalUri: string,
  host: string,
  payloadHash: string,
  contentType: string | null,
  now: Date,
): Record<string, string> {
  const { amzDate, dateStamp } = amzTimes(now);
  const scope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const headers: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) headers['content-type'] = contentType;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]!.trim()}`).join('\n') + '\n';
  const signedHeaders = names.join(';');
  const canonical = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(config.secretAccessKey, dateStamp, config.region))
    .update(stringToSign, 'utf8')
    .digest('hex');
  return {
    ...headers,
    authorization: `${ALGORITHM} Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

async function s3Call(
  config: S3Config,
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE',
  key: string,
  body: Uint8Array | null,
  contentType: string | null,
): Promise<Response> {
  const target = s3Target(config, key);
  const payloadHash = body ? sha256Hex(body) : EMPTY_PAYLOAD;
  const headers = authorizationHeader(
    config,
    method,
    target.canonicalUri,
    target.host,
    payloadHash,
    contentType,
    config.now(),
  );
  if (contentType) headers['content-type'] = contentType;
  let response: Response;
  try {
    response = await config.fetch(target.url, {
      method,
      headers,
      ...(body ? { body: Buffer.from(body) } : {}),
    });
  } catch {
    throw new ObjectStoreError(`the file store could not be reached (${method})`);
  }
  return response;
}

/** A durable S3 store. Path-style, so one endpoint works for Hetzner Object Storage and for R2. */
export function s3ObjectStore(config: {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  expiresSeconds?: number;
}): ObjectStore {
  const resolved: S3Config = {
    endpoint: config.endpoint.replace(/\/+$/, ''),
    bucket: config.bucket,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region && config.region.trim() ? config.region.trim() : 'auto',
    fetch: config.fetch ?? fetch,
    now: config.now ?? (() => new Date()),
    expiresSeconds: config.expiresSeconds ?? GRANT_MS / 1000,
  };
  const presign = (method: 'GET' | 'PUT', key: string, headers?: Record<string, string>): string => {
    const target = s3Target(resolved, key);
    const query = presignQuery({
      method,
      host: target.host,
      canonicalUri: target.canonicalUri,
      accessKeyId: resolved.accessKeyId,
      secretAccessKey: resolved.secretAccessKey,
      region: resolved.region,
      expiresSeconds: resolved.expiresSeconds,
      now: resolved.now(),
      ...(headers ? { headers } : {}),
    });
    return `${target.url}?${query}`;
  };
  return {
    durability: 'stored',
    async signUpload({ storageKey, contentType, byteLength, sha256 }) {
      const headers = {
        'content-type': contentType,
        'x-amz-checksum-sha256': Buffer.from(sha256, 'hex').toString('base64'),
      };
      const url = presign('PUT', storageKey, { ...headers, 'content-length': String(byteLength) });
      return { url, headers };
    },
    async signRead(storageKey) {
      return presign('GET', storageKey);
    },
    async head(storageKey) {
      const response = await s3Call(resolved, 'HEAD', storageKey, null, null);
      if (response.status === 404) return null;
      if (!response.ok) throw new ObjectStoreError(`the file store answered ${response.status} for a head`);
      const byteLength = Number(response.headers.get('content-length') ?? '');
      const contentType = (response.headers.get('content-type') ?? 'application/octet-stream')
        .split(';')[0]!
        .trim();
      return { byteLength: Number.isInteger(byteLength) ? byteLength : 0, contentType };
    },
    async put(storageKey, bytes, contentType) {
      const response = await s3Call(resolved, 'PUT', storageKey, bytes, contentType);
      if (!response.ok) throw new ObjectStoreError(`the file store answered ${response.status} for a put`);
    },
    async get(storageKey) {
      const response = await s3Call(resolved, 'GET', storageKey, null, null);
      if (response.status === 404) return null;
      if (!response.ok) throw new ObjectStoreError(`the file store answered ${response.status} for a get`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const contentType = (response.headers.get('content-type') ?? 'application/octet-stream')
        .split(';')[0]!
        .trim();
      return { bytes, contentType };
    },
    async delete(storageKey) {
      // S3 answers 204 whether or not the key was there; some stores answer 404 for an absent one.
      const response = await s3Call(resolved, 'DELETE', storageKey, null, null);
      if (response.status === 404) return;
      if (!response.ok) throw new ObjectStoreError(`the file store answered ${response.status} for a delete`);
    },
  };
}

const present = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const FileStoreEnv = z.object({
  endpoint: z
    .url({ error: 'FILE_STORE_ENDPOINT must be an http(s) URL' })
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.pathname === '/' || url.pathname === '')
      );
    }, 'FILE_STORE_ENDPOINT must be an http(s) origin without credentials, path, query or fragment')
    .optional(),
  bucket: z.string().optional(),
  accessKeyId: z.string().optional(),
  secretAccessKey: z.string().optional(),
  region: z.string().optional(),
});

const REQUIRED_FILE_STORE_VARIABLES = [
  'FILE_STORE_ENDPOINT',
  'FILE_STORE_BUCKET',
  'FILE_STORE_ACCESS_KEY_ID',
  'FILE_STORE_SECRET_ACCESS_KEY',
] as const;

export interface ObjectStoreEnvOptions {
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * The store for this process. With no file-store variables, the memory stand-in, for tests and a
 * local run only. With all four of endpoint, bucket, access key and secret, the S3 store
 * (`FILE_STORE_REGION` defaults to `auto`, which R2 requires and Hetzner accepts when set to the
 * bucket's location). A partial set, or any missing variable in production (`NODE_ENV=production`),
 * refuses to boot and names what is missing rather than silently keeping files in memory.
 */
export function objectStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: ObjectStoreEnvOptions,
): ObjectStore {
  const missing = REQUIRED_FILE_STORE_VARIABLES.filter((name) => !present(env[name]));
  if (
    missing.length &&
    (missing.length < REQUIRED_FILE_STORE_VARIABLES.length || env.NODE_ENV === 'production')
  )
    throw new ObjectStoreError(`the file store needs ${missing.join(', ')}`);
  const parsed = FileStoreEnv.safeParse({
    endpoint: present(env.FILE_STORE_ENDPOINT),
    bucket: present(env.FILE_STORE_BUCKET),
    accessKeyId: present(env.FILE_STORE_ACCESS_KEY_ID),
    secretAccessKey: present(env.FILE_STORE_SECRET_ACCESS_KEY),
    region: present(env.FILE_STORE_REGION),
  });
  if (!parsed.success) {
    throw new ObjectStoreError(parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  const { endpoint, bucket, accessKeyId, secretAccessKey, region } = parsed.data;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return memoryObjectStore();
  return s3ObjectStore({
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    ...(region ? { region } : {}),
    ...(options?.fetch ? { fetch: options.fetch } : {}),
    ...(options?.now ? { now: options.now } : {}),
  });
}

/** The document store the invoice PDF writer already uses, over this object store. */
export function documentStoreFromObjectStore(store: ObjectStore): DocumentStore {
  return {
    durability: store.durability,
    put: (key, bytes, contentType) => store.put(key, bytes, contentType),
    get: (key) => store.get(key),
  };
}

/**
 * Where an invoice PDF's bytes go. The memory fake until the file store is configured, then the
 * same S3 bucket as every other document, and the row claims that store's durability.
 */
export function documentStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: ObjectStoreEnvOptions,
): DocumentStore {
  const store = objectStoreFromEnv(env, options);
  return documentStoreFromObjectStore(store);
}
