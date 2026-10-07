/**
 * An S3-compatible object store. `fetch` is handed in by tests, so nothing here reaches a network
 * unless the caller uses the process fetch. Requests are path-style and sign the payload hash.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { DocumentStore } from '@handy-os/money';
import type { ObjectStore } from './storage';

export interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** A key that stays inside the bucket: no empty segment, no `.` or `..`. */
export function safeObjectKey(key: string): boolean {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('?') || key.includes('#'))
    return false;
  return key.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function sha256Hex(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function signingKey(secret: string, day: string, region: string): Buffer {
  return hmacSha256(hmacSha256(hmacSha256(hmacSha256(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
}

function stamp(now: Date): { amz: string; day: string } {
  const amz = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return { amz, day: amz.slice(0, 8) };
}

function originOf(endpoint: string): { origin: string; host: string } {
  const url = new URL(endpoint);
  return { origin: url.origin, host: url.host };
}

function canonicalUri(bucket: string, key: string): string {
  return `/${encodeURIComponent(bucket)}/${key
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')}`;
}

interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

function sign(
  config: S3Config,
  method: string,
  key: string,
  payloadHash: string,
  contentType: string | null,
  now: Date,
): SignedRequest {
  const { origin, host } = originOf(config.endpoint);
  const { amz, day } = stamp(now);
  const uri = canonicalUri(config.bucket, key);
  const headers: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amz,
  };
  if (contentType) headers['content-type'] = contentType;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]!.trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = [method, uri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${config.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amz, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(config.secretAccessKey, day, config.region))
    .update(stringToSign)
    .digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const outbound: Record<string, string> = { ...headers, authorization };
  delete outbound.host;
  return { url: `${origin}${uri}`, headers: outbound };
}

function presignGet(config: S3Config, key: string, now: Date): string {
  const { origin, host } = originOf(config.endpoint);
  const { amz, day } = stamp(now);
  const uri = canonicalUri(config.bucket, key);
  const scope = `${day}/${config.region}/s3/aws4_request`;
  const names: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${scope}`],
    ['X-Amz-Date', amz],
    ['X-Amz-Expires', '900'],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  const query = names
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');
  const payloadHash = 'UNSIGNED-PAYLOAD';
  const canonical = ['GET', uri, query, `host:${host}\n`, 'host', payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amz, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(config.secretAccessKey, day, config.region))
    .update(stringToSign)
    .digest('hex');
  return `${origin}${uri}?${query}&X-Amz-Signature=${encodeURIComponent(signature)}`;
}

function client(config: S3Config): { fetch: typeof fetch; now: () => Date } {
  return { fetch: config.fetch ?? globalThis.fetch, now: config.now ?? (() => new Date()) };
}

async function putObject(
  config: S3Config,
  key: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  if (!safeObjectKey(key)) throw new Error('object storage refused an unsafe key');
  const { fetch: doFetch, now } = client(config);
  const signed = sign(config, 'PUT', key, sha256Hex(bytes), contentType, now());
  const response = await doFetch(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: Buffer.from(bytes),
  });
  if (!response.ok) throw new Error(`object storage refused the upload (${response.status})`);
}

/** Photos and signatures. The key is minted here, so a caller cannot choose one that escapes the bucket. */
export function createS3ObjectStore(config: S3Config): ObjectStore {
  const { now } = client(config);
  return {
    async put({ businessId, bytes, contentType }) {
      const storageKey = `objects/${businessId}/${randomUUID()}`;
      await putObject(config, storageKey, bytes, contentType);
      return { storageKey, contentHash: sha256Hex(bytes) };
    },
    readUrl(storageKey) {
      if (!safeObjectKey(storageKey)) return null;
      return presignGet(config, storageKey, now());
    },
  };
}

/** Documents whose row says `stored`. An unsafe key is not fetched. */
export function createS3DocumentStore(config: S3Config): DocumentStore {
  const { fetch: doFetch, now } = client(config);
  return {
    durability: 'stored',
    put: (key, bytes, contentType) => putObject(config, key, bytes, contentType),
    async get(key) {
      if (!safeObjectKey(key)) return null;
      const signed = sign(config, 'GET', key, sha256Hex(''), null, now());
      const response = await doFetch(signed.url, { method: 'GET', headers: signed.headers });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`object storage refused the read (${response.status})`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { bytes, contentType: response.headers.get('content-type') ?? 'application/octet-stream' };
    },
  };
}
