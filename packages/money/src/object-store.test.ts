import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  documentStoreFromEnv,
  documentStoreFromObjectStore,
  memoryObjectStore,
  objectStoreFromEnv,
  ObjectStoreError,
  presignQuery,
  s3ObjectStore,
} from './object-store';

const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const ACCESS_KEY = 'AKIAIOSFODNN7EXAMPLE';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('presignQuery', () => {
  it('matches the published Signature Version 4 presigned GET', () => {
    const query = presignQuery({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      canonicalUri: '/test.txt',
      accessKeyId: ACCESS_KEY,
      secretAccessKey: SECRET,
      region: 'us-east-1',
      expiresSeconds: 86400,
      now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(query).toContain(
      'X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request',
    );
    expect(query).toContain('X-Amz-Date=20130524T000000Z');
    expect(query).toContain('X-Amz-Expires=86400');
    expect(query).toContain('X-Amz-SignedHeaders=host');
    expect(query).toContain(
      'X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });
});

describe('memoryObjectStore', () => {
  it('keeps an upload and hands out a read, and refuses a grant that does not match', async () => {
    const store = memoryObjectStore({ durability: 'stored' });
    expect(store.durability).toBe('stored');
    const upload = await store.signUpload({
      storageKey: 'biz/job/receipt/abc',
      contentType: 'image/jpeg',
      byteLength: 4,
      sha256: sha256(Uint8Array.from([1, 2, 3, 4])),
    });
    expect(upload.url).toMatch(/^\/object-uploads\//);
    const token = upload.url.slice('/object-uploads/'.length);
    expect(await store.receive(token, Uint8Array.from([1, 2, 3]), 'image/jpeg')).toBe(false);
    expect(await store.receive(token, Uint8Array.from([1, 2, 3, 4]), 'image/png')).toBe(false);
    expect(await store.receive(token, Uint8Array.from([4, 3, 2, 1]), 'image/jpeg')).toBe(false);
    expect(await store.head('biz/job/receipt/abc')).toBeNull();
    expect(await store.receive(token, Uint8Array.from([1, 2, 3, 4]), 'image/jpeg')).toBe(true);
    expect(await store.head('biz/job/receipt/abc')).toEqual({ byteLength: 4, contentType: 'image/jpeg' });
    const read = await store.signRead('biz/job/receipt/abc');
    expect(read).toMatch(/^\/object-reads\//);
    expect(await store.readGranted(read!.slice('/object-reads/'.length))).toEqual({
      bytes: Uint8Array.from([1, 2, 3, 4]),
      contentType: 'image/jpeg',
    });
    expect(await store.signRead('missing')).toBeNull();
  });

  it('refuses a grant once it has expired', async () => {
    let clock = new Date('2026-10-07T12:00:00Z');
    const store = memoryObjectStore({ now: () => clock });
    const upload = await store.signUpload({
      storageKey: 'key',
      contentType: 'image/png',
      byteLength: 1,
      sha256: sha256(Uint8Array.from([1])),
    });
    clock = new Date(clock.getTime() + 11 * 60 * 1000);
    const token = upload.url.slice('/object-uploads/'.length);
    expect(await store.receive(token, Uint8Array.from([1]), 'image/png')).toBe(false);
  });
});

describe('objectStoreFromEnv', () => {
  it('uses the memory store when nothing is configured, and refuses a partial set', () => {
    expect(objectStoreFromEnv({}).durability).toBe('local_only');
    expect(documentStoreFromEnv({}).durability).toBe('local_only');
    expect(() => objectStoreFromEnv({ FILE_STORE_BUCKET: 'files' })).toThrow(ObjectStoreError);
    expect(() => objectStoreFromEnv({ FILE_STORE_BUCKET: 'files' })).toThrow(
      'the file store needs FILE_STORE_ENDPOINT, FILE_STORE_ACCESS_KEY_ID, FILE_STORE_SECRET_ACCESS_KEY',
    );
    expect(() =>
      objectStoreFromEnv({
        FILE_STORE_ENDPOINT: 'not a url',
        FILE_STORE_BUCKET: 'b',
        FILE_STORE_ACCESS_KEY_ID: 'k',
        FILE_STORE_SECRET_ACCESS_KEY: 's',
      }),
    ).toThrow(/http/);
  });

  it('refuses to boot in production without the file store, naming each missing variable', () => {
    expect(() => objectStoreFromEnv({ NODE_ENV: 'production' })).toThrow(
      'the file store needs FILE_STORE_ENDPOINT, FILE_STORE_BUCKET, FILE_STORE_ACCESS_KEY_ID, FILE_STORE_SECRET_ACCESS_KEY',
    );
    expect(() => documentStoreFromEnv({ NODE_ENV: 'production', FILE_STORE_BUCKET: 'files' })).toThrow(
      'the file store needs FILE_STORE_ENDPOINT, FILE_STORE_ACCESS_KEY_ID, FILE_STORE_SECRET_ACCESS_KEY',
    );
    expect(
      objectStoreFromEnv({
        NODE_ENV: 'production',
        FILE_STORE_ENDPOINT: 'https://fsn1.your-objectstorage.com',
        FILE_STORE_BUCKET: 'handy-files',
        FILE_STORE_ACCESS_KEY_ID: ACCESS_KEY,
        FILE_STORE_SECRET_ACCESS_KEY: SECRET,
      }).durability,
    ).toBe('stored');
  });

  it('builds an S3 store from the four variables and does not call the network to sign', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const store = objectStoreFromEnv(
      {
        FILE_STORE_ENDPOINT: 'https://fsn1.your-objectstorage.com',
        FILE_STORE_BUCKET: 'handy-files',
        FILE_STORE_ACCESS_KEY_ID: ACCESS_KEY,
        FILE_STORE_SECRET_ACCESS_KEY: SECRET,
        FILE_STORE_REGION: 'fsn1',
      },
      { fetch, now: () => new Date('2026-10-07T12:00:00Z') },
    );
    expect(store.durability).toBe('stored');
    const upload = await store.signUpload({
      storageKey: 'biz/job/before/abc',
      contentType: 'image/jpeg',
      byteLength: 4,
      sha256: sha256(Uint8Array.from([1, 2, 3, 4])),
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(upload.url).toMatch(
      /^https:\/\/fsn1\.your-objectstorage\.com\/handy-files\/biz\/job\/before\/abc\?/,
    );
    expect(upload.headers).toEqual({
      'content-type': 'image/jpeg',
      'x-amz-checksum-sha256': Buffer.from(sha256(Uint8Array.from([1, 2, 3, 4])), 'hex').toString('base64'),
    });
    expect(upload.url).toContain(
      'X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bx-amz-checksum-sha256',
    );
    expect(await store.signRead('biz/job/before/abc')).toMatch(
      /^https:\/\/fsn1\.your-objectstorage\.com\/handy-files\/biz\/job\/before\/abc\?/,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(
      documentStoreFromEnv({
        FILE_STORE_ENDPOINT: 'https://fsn1.your-objectstorage.com',
        FILE_STORE_BUCKET: 'handy-files',
        FILE_STORE_ACCESS_KEY_ID: ACCESS_KEY,
        FILE_STORE_SECRET_ACCESS_KEY: SECRET,
      }).durability,
    ).toBe('stored');
  });
});

describe('s3ObjectStore', () => {
  it('puts and reads through the injected fetch, and treats 404 as absent', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetch = vi.fn(async (url: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' });
      if (init?.method === 'PUT') return new Response(null, { status: 200 });
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-length': '3', 'content-type': 'image/png' },
        });
      }
      if (String(url).includes('missing')) return new Response(null, { status: 404 });
      return new Response(Uint8Array.from([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    const store = s3ObjectStore({
      endpoint: 'https://account.r2.cloudflarestorage.com/',
      bucket: 'files',
      accessKeyId: ACCESS_KEY,
      secretAccessKey: SECRET,
      region: 'auto',
      fetch,
      now: () => new Date('2026-10-07T12:00:00Z'),
    });
    await store.put('a/b', Uint8Array.from([1, 2, 3]), 'image/png');
    expect(calls[0]).toMatchObject({ method: 'PUT' });
    expect(calls[0]?.url.startsWith('https://account.r2.cloudflarestorage.com/files/a/b')).toBe(true);
    const authorization = (fetch.mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>;
    expect(authorization.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
    expect(authorization.authorization).not.toContain(SECRET);
    expect(await store.head('a/b')).toEqual({ byteLength: 3, contentType: 'image/png' });
    expect((await store.get('a/b'))?.bytes).toEqual(Uint8Array.from([1, 2, 3]));
    expect(await store.get('missing')).toBeNull();
  });
});

describe('deleting an object', () => {
  it('removes it from the memory store, and a second delete is not an error', async () => {
    const store = memoryObjectStore();
    await store.put('biz/job/photo', Uint8Array.from([1, 2]), 'image/jpeg');
    await store.delete('biz/job/photo');
    expect(await store.get('biz/job/photo')).toBeNull();
    expect(await store.signRead('biz/job/photo')).toBeNull();
    await expect(store.delete('biz/job/photo')).resolves.toBeUndefined();
  });

  it('signs a DELETE to S3, treats 404 as already gone and throws on a refusal', async () => {
    const answers = [204, 404, 403];
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetch = vi.fn(async (url: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        headers: init?.headers as Record<string, string>,
      });
      return new Response(null, { status: answers.shift() ?? 500 });
    });
    const store = s3ObjectStore({
      endpoint: 'https://account.r2.cloudflarestorage.com',
      bucket: 'files',
      accessKeyId: ACCESS_KEY,
      secretAccessKey: SECRET,
      fetch,
      now: () => new Date('2026-10-07T12:00:00Z'),
    });
    await store.delete('a/b');
    await store.delete('a/b');
    await expect(store.delete('a/b')).rejects.toThrow(/403 for a delete/);
    expect(calls[0]).toMatchObject({
      method: 'DELETE',
      url: 'https://account.r2.cloudflarestorage.com/files/a/b',
    });
    expect(calls[0]?.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
  });
});

describe('documentStoreFromObjectStore', () => {
  it('round-trips bytes and reports the store’s durability', async () => {
    const documents = documentStoreFromObjectStore(memoryObjectStore({ durability: 'stored' }));
    expect(documents.durability).toBe('stored');
    await documents.put('invoice-pdf/token.pdf', Uint8Array.from([9]), 'application/pdf');
    expect(await documents.get('invoice-pdf/token.pdf')).toEqual({
      bytes: Uint8Array.from([9]),
      contentType: 'application/pdf',
    });
  });
});
