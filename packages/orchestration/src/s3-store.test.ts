import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createS3DocumentStore, createS3ObjectStore } from './s3-store';

const bytes = new TextEncoder().encode('a job photo');
const hash = createHash('sha256').update(bytes).digest('hex');

function config(secret: string, fetchImpl: typeof fetch) {
  return {
    endpoint: 'https://storage.example.invalid',
    bucket: 'handy',
    region: 'eu-central-1',
    accessKeyId: 'AKIAexample',
    secretAccessKey: secret,
    fetch: fetchImpl,
    now: () => new Date('2026-10-07T12:00:00Z'),
  };
}

function recordingFetch() {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    calls.push({ url: request.url, method: request.method, headers });
    if (request.url.includes('/missing/')) return new Response(null, { status: 404 });
    return new Response(Uint8Array.from([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });
  };
  return { fetchImpl, calls };
}

describe('S3 stores', () => {
  it('puts on a path-style URL and signs the payload hash', async () => {
    const left = recordingFetch();
    const right = recordingFetch();
    await createS3DocumentStore(config('secret-one', left.fetchImpl)).put(
      'invoices/one',
      bytes,
      'application/pdf',
    );
    await createS3DocumentStore(config('secret-two', right.fetchImpl)).put(
      'invoices/one',
      bytes,
      'application/pdf',
    );
    const call = left.calls[0];
    expect(call).toBeDefined();
    const url = new URL(call!.url);
    expect(url.hostname).toBe('storage.example.invalid');
    expect(url.pathname).toBe('/handy/invoices/one');
    expect(call!.headers['x-amz-content-sha256']).toBe(hash);
    expect(call!.headers['x-amz-content-sha256']).not.toBe('UNSIGNED-PAYLOAD');
    expect(call!.headers.authorization).not.toBe(right.calls[0]?.headers.authorization);
  });

  it('does not fetch an unsafe key, and presigns a safe one', async () => {
    const recorded = recordingFetch();
    const documents = createS3DocumentStore(config('secret-one', recorded.fetchImpl));
    const objects = createS3ObjectStore(config('secret-one', recorded.fetchImpl));
    expect(await documents.get('a/../b')).toBeNull();
    expect(objects.readUrl('../secret')).toBeNull();
    expect(recorded.calls).toHaveLength(0);
    const url = objects.readUrl('invoices/one');
    expect(url).toContain('https://storage.example.invalid/handy/invoices/one');
    // Independent SigV4 vector: browser GETs use the unsigned payload contract.
    expect(new URL(url!).searchParams.get('X-Amz-Signature')).toBe(
      'e523835b3d3d9e9bac6f948ac57ff074bed666dd514df2b7943bc72fa1be7100',
    );
    expect(await documents.get('missing/file')).toBeNull();
    const found = await documents.get('recordings/one');
    expect(found?.contentType).toBe('audio/wav');
    expect(found?.bytes).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it('reports stored durability', () => {
    const recorded = recordingFetch();
    expect(createS3DocumentStore(config('secret-one', recorded.fetchImpl)).durability).toBe('stored');
  });
});
