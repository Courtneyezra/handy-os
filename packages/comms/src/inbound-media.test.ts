import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { memoryObjectStore } from '@handy-os/money';
import { receiveMessage } from './inbound';
import {
  createCustomerMediaProvider,
  createResendCustomerMediaProvider,
  createTwilioCustomerMediaProvider,
  storeCustomerTurnMedia,
  validCustomerMedia,
  MAX_CUSTOMER_MEDIA_BYTES,
} from './inbound-media';

const png = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7C8AAAAASUVORK5CYII=',
    'base64',
  ),
);
const mp4 = new Uint8Array(Buffer.from('000000186674797069736f6d0000000069736f6d6d703432', 'hex'));
const messageSid = `SM${'a'.repeat(32)}`;
const mediaSid = `ME${'b'.repeat(32)}`;
const ref = `twilio/messages/${messageSid}/media/${mediaSid}`;
let t: TestDatabase;
let seeded: SeededBusinesses;
let serial = 730;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function arrival(contentType = 'image/png', mediaRef = `${ref}/${serial}`) {
  const result = await receiveMessage(t.db, seeded.first, {
    channel: 'whatsapp',
    from: `+447700900${serial++}`,
    to: seeded.first.businessPhone,
    body: '',
    providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    media: [{ contentType, ref: mediaRef }],
  });
  if (result.outcome !== 'recorded') throw new Error('test media did not arrive');
  return result;
}

describe('the customer media copy', () => {
  it('keeps verified bytes and a hash once, in this business, and records the stored event', async () => {
    const turn = await arrival();
    const store = memoryObjectStore({ durability: 'stored' });
    const provider = { read: vi.fn(async () => ({ bytes: png, contentType: 'image/png' })) };
    await storeCustomerTurnMedia(t.db, seeded.second, turn.turnId, { store, provider });
    expect(provider.read).not.toHaveBeenCalled();
    await storeCustomerTurnMedia(t.db, seeded.first, turn.turnId, { store, provider });
    await storeCustomerTurnMedia(t.db, seeded.first, turn.turnId, { store, provider });
    expect(provider.read).toHaveBeenCalledTimes(1);
    const [doc] = await t.admin<{
      id: string;
      storage_key: string;
      durability: string;
      content_hash: string;
    }>(
      `select d.id, d.storage_key, d.durability, d.content_hash from documents d join turns t on t.business_id=d.business_id and t.media ? d.id::text where t.id=$1`,
      [turn.turnId],
    );
    expect(doc!.durability).toBe('stored');
    expect(doc!.content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(doc!.storage_key).toBe(`${seeded.first.businessId}/customer-media/${doc!.id}`);
    expect(await store.get(doc!.storage_key)).toEqual({ bytes: png, contentType: 'image/png' });
    const events = await t.admin<{ payload: unknown }>(
      "select payload from events where subject_id=$1 and type='document.stored'",
      [doc!.id],
    );
    expect(events).toEqual([{ payload: { durability: 'stored' } }]);
  });

  it.each(['storage', 'download', 'validation', 'put', 'verification'])(
    'leaves a %s failure as an unreadable provider pointer',
    async (failure) => {
      const turn = await arrival('video/mp4');
      const store = memoryObjectStore({ durability: failure === 'storage' ? 'local_only' : 'stored' });
      const onFailure = vi.fn();
      const provider = {
        read: async () => {
          // How Node's fetch reports a connection the far side closed.
          if (failure === 'download')
            throw new TypeError('fetch failed', {
              cause: Object.assign(new Error('other side closed'), {
                name: 'SocketError',
                code: 'UND_ERR_SOCKET',
              }),
            });
          return { bytes: failure === 'validation' ? png : mp4, contentType: 'video/mp4' };
        },
      };
      if (failure === 'put')
        store.put = async () => {
          throw new Error('secret provider URL and credentials');
        };
      if (failure === 'verification') store.get = async () => ({ bytes: png, contentType: 'video/mp4' });
      await storeCustomerTurnMedia(t.db, seeded.first, turn.turnId, { store, provider, onFailure });
      const docs = await t.admin<{ durability: string; storage_key: string; content_hash: string | null }>(
        `select d.durability, d.storage_key, d.content_hash from documents d join turns t on t.business_id=d.business_id and t.media ? d.id::text where t.id=$1`,
        [turn.turnId],
      );
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ durability: 'local_only', content_hash: null });
      expect(docs[0]!.storage_key).toMatch(/^provider\//);
      expect(onFailure).toHaveBeenCalledExactlyOnceWith({
        turnId: turn.turnId,
        documentId: expect.any(String),
        stage: failure,
        ...(failure === 'download' ? { reason: 'network:UND_ERR_SOCKET' } : {}),
      });
    },
  );

  /** Twilio's media resource for a fresh WhatsApp file: a 307 to its CDN, which answers with the file. */
  async function whatsappVideo(file: Response) {
    const turn = await arrival(
      'video/mp4',
      `twilio/messages/MM${'c'.repeat(32)}/media/ME${randomUUID().replaceAll('-', '')}`,
    );
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { location: 'https://mms.twiliocdn.com/AC_test_only/0123456789abcdef0123456789abcdef' },
        }),
      )
      .mockResolvedValueOnce(file);
    const provider = createTwilioCustomerMediaProvider({
      accountSid: 'AC_test_only',
      authToken: 'test_only_token',
      fetch: fetcher,
    });
    return { turn, provider };
  }

  // Sweep err-2ceab479: WhatsApp videos over 16 MiB were refused, and the business asked to see
  // every photo and video a customer sends.
  it('copies an 18 MB WhatsApp video, over the old 16 MiB limit', async () => {
    const video = new Uint8Array(18_000_000);
    video.set(mp4);
    const { turn, provider } = await whatsappVideo(
      new Response(video, { headers: { 'content-type': 'video/mp4', 'content-length': '18000000' } }),
    );
    const store = memoryObjectStore({ durability: 'stored' });
    const onFailure = vi.fn();
    await storeCustomerTurnMedia(t.db, seeded.first, turn.turnId, { store, provider, onFailure });
    const [doc] = await t.admin<{ storage_key: string; durability: string }>(
      `select d.storage_key, d.durability from documents d join turns t on t.business_id=d.business_id and t.media ? d.id::text where t.id=$1`,
      [turn.turnId],
    );
    expect(onFailure).not.toHaveBeenCalled();
    expect(doc!.durability).toBe('stored');
    expect((await store.get(doc!.storage_key))!.bytes.byteLength).toBe(18_000_000);
  });

  // Sweep err-2ceab479: download failures were logged with nothing to say why.
  it('names why a download was refused, such as a file declared over the limit', async () => {
    const { turn, provider } = await whatsappVideo(
      new Response(new ReadableStream<Uint8Array>(), {
        headers: { 'content-type': 'video/mp4', 'content-length': String(MAX_CUSTOMER_MEDIA_BYTES + 1) },
      }),
    );
    const onFailure = vi.fn();
    await storeCustomerTurnMedia(t.db, seeded.first, turn.turnId, {
      store: memoryObjectStore({ durability: 'stored' }),
      provider,
      onFailure,
    });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      turnId: turn.turnId,
      documentId: expect.any(String),
      stage: 'download',
      reason: 'too_large',
    });
  });
});

describe('customer media validation', () => {
  it('accepts a photo and MP4 with agreeing signatures and refuses mismatched, empty, active or oversized content', () => {
    expect(validCustomerMedia('customer_photo', { bytes: png, contentType: 'image/png' })).toBe(true);
    expect(validCustomerMedia('customer_video', { bytes: mp4, contentType: 'video/mp4' })).toBe(true);
    expect(validCustomerMedia('customer_photo', { bytes: mp4, contentType: 'image/png' })).toBe(false);
    expect(validCustomerMedia('customer_video', { bytes: png, contentType: 'video/mp4' })).toBe(false);
    expect(validCustomerMedia('customer_photo', { bytes: new Uint8Array(), contentType: 'image/png' })).toBe(
      false,
    );
    expect(
      validCustomerMedia('customer_photo', {
        bytes: new TextEncoder().encode('<svg/>'),
        contentType: 'image/svg+xml',
      }),
    ).toBe(false);
    const oversized = new Uint8Array(MAX_CUSTOMER_MEDIA_BYTES + 1);
    oversized.set(mp4);
    expect(validCustomerMedia('customer_video', { bytes: oversized, contentType: 'video/mp4' })).toBe(false);
  });
});

describe('authenticated Twilio downloads', () => {
  const config = { accountSid: 'AC_test_only', authToken: 'test_only_token' };
  it('builds the account URL from ids, supplies credentials, and normalizes the content type', async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(png, { headers: { 'content-type': 'image/png; charset=binary' } }),
    );
    const provider = createTwilioCustomerMediaProvider({ ...config, fetch: fetcher });
    expect(await provider.read(ref)).toEqual({ bytes: png, contentType: 'image/png' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/AC_test_only/Messages/${messageSid}/Media/${mediaSid}`,
    );
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      redirect: 'manual',
      headers: { authorization: `Basic ${Buffer.from('AC_test_only:test_only_token').toString('base64')}` },
    });
    await expect(provider.read('https://evil.example.invalid/file')).rejects.toThrow('reference');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('follows a provider CDN redirect without leaking account credentials', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://media.twiliocdn.com/private-file?temporary=1' },
        }),
      )
      .mockResolvedValueOnce(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }));
    const provider = createTwilioCustomerMediaProvider({ ...config, fetch: fetcher });
    expect((await provider.read(ref)).bytes).toEqual(mp4);
    expect(fetcher.mock.calls[1]![1]!.headers).toEqual({});
  });
  it.each([
    'http://127.0.0.1/private',
    'https://evil.example.invalid/private',
    'https://twilio.com.evil.example.invalid/private',
  ])('refuses the redirect %s', async (location) => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 302, headers: { location } }),
    );
    await expect(createTwilioCustomerMediaProvider({ ...config, fetch: fetcher }).read(ref)).rejects.toThrow(
      'redirect refused',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  // Sweep err-2ceab479: refused on its declared size alone, the file's connection stayed open and
  // went on pulling megabytes nobody would read.
  it('stops downloading a file whose declared size is over the limit', async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'content-type': 'video/mp4', 'content-length': String(MAX_CUSTOMER_MEDIA_BYTES + 1) } },
    );
    const fetcher = vi.fn<typeof fetch>(async () => response);
    await expect(createTwilioCustomerMediaProvider({ ...config, fetch: fetcher }).read(ref)).rejects.toThrow(
      'too large',
    );
    expect(cancelled).toBe(true);
  });
  it('bounds a streamed response even without a content-length header', async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(MAX_CUSTOMER_MEDIA_BYTES + 1));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
    const fetcher = vi.fn<typeof fetch>(async () => response);
    await expect(createTwilioCustomerMediaProvider({ ...config, fetch: fetcher }).read(ref)).rejects.toThrow(
      'too large',
    );
    expect(cancelled).toBe(true);
  });
});

describe('Resend inbound attachment downloads', () => {
  const emailId = '4ef9a417-02e9-4d39-ad75-9611e0fcc33c';
  const attachmentId = '2a0c9ce0-3112-4728-976e-47ddcd16ca10';
  const resendRef = `resend/emails/${emailId}/attachments/${attachmentId}`;
  const described = (over: object = {}) =>
    new Response(
      JSON.stringify({
        object: 'attachment',
        id: attachmentId,
        content_type: 'image/png',
        size: png.length,
        download_url: 'https://inbound-cdn.example.invalid/file?token=temporary',
        ...over,
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  it('reads the attachment record with the key, then downloads without it', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(described())
      .mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'application/octet-stream' } }));
    const provider = createResendCustomerMediaProvider({ apiKey: 're_test', fetch: fetcher });
    expect(await provider.read(resendRef)).toEqual({ bytes: png, contentType: 'image/png' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(
      `https://api.resend.com/emails/receiving/${emailId}/attachments/${attachmentId}`,
    );
    expect(fetcher.mock.calls[0]![1]!.headers).toMatchObject({ authorization: 'Bearer re_test' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(
      'https://inbound-cdn.example.invalid/file?token=temporary',
    );
    expect(fetcher.mock.calls[1]![1]).toEqual(expect.objectContaining({ redirect: 'manual' }));
    expect(fetcher.mock.calls[1]![1]!.headers).toBeUndefined();
  });
  it.each(['http://cdn.example.invalid/file', 'https://user:pw@cdn.example.invalid/file', 'not a url'])(
    'refuses the download address %s',
    async (download_url) => {
      const fetcher = vi.fn<typeof fetch>(async () => described({ download_url }));
      await expect(
        createResendCustomerMediaProvider({ apiKey: 're_test', fetch: fetcher }).read(resendRef),
      ).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('refuses a declared size over the limit before downloading, and an unknown reference', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => described({ size: MAX_CUSTOMER_MEDIA_BYTES + 1 }));
    const provider = createResendCustomerMediaProvider({ apiKey: 're_test', fetch: fetcher });
    await expect(provider.read(resendRef)).rejects.toThrow('too large');
    await expect(provider.read('resend/emails/../attachments/x')).rejects.toThrow('reference');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('reports the provider status when the attachment cannot be read', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('{}', { status: 404 }));
    await expect(
      createResendCustomerMediaProvider({ apiKey: 're_test', fetch: fetcher }).read(resendRef),
    ).rejects.toThrow('(404)');
  });
  it('routes a pointer to the provider that holds it', async () => {
    const twilio = { read: vi.fn(async () => ({ bytes: png, contentType: 'image/png' })) };
    const resend = { read: vi.fn(async () => ({ bytes: mp4, contentType: 'video/mp4' })) };
    const provider = createCustomerMediaProvider({ twilio, resend });
    await provider.read(ref);
    await provider.read(resendRef);
    expect(twilio.read).toHaveBeenCalledWith(ref);
    expect(resend.read).toHaveBeenCalledWith(resendRef);
  });
});
