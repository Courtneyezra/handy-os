import { describe, expect, it, vi } from 'vitest';
import { createMediaDescriber } from './media-description';
import type { DescribeCall } from './shape';

const call: DescribeCall = {
  path: 'business/customer-media/photo',
  mediaId: 'photo',
  kind: 'image',
  mimeType: 'image/jpeg',
  customerContext: 'Please remove this fixture.',
};
const summary = { description: 'A wall-mounted fixture with visible screws.', confidence: 'high' };
const stored = { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' };

describe('the stored-media description route', () => {
  it.each(['image', 'video'] as const)(
    'describes a stored %s through the direct route and records billed thinking tokens',
    async (kind) => {
      const mimeType = kind === 'image' ? 'image/jpeg' : 'video/mp4';
      const http = vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: JSON.stringify(summary) }] } }],
              modelVersion: 'gemini-3.6-flash-version',
              usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 20, thoughtsTokenCount: 7 },
            }),
          ),
      );
      const read = vi.fn(async () => ({ ...stored, contentType: mimeType }));
      const result = await createMediaDescriber({
        read,
        env: { GEMINI_API_KEY: 'test-secret' },
        fetch: http,
      })({ ...call, kind, mimeType });
      expect(result).toMatchObject({
        ok: true,
        ...summary,
        route: 'direct',
        usage: { inputTokens: 12, outputTokens: 27 },
      });
      expect(read).toHaveBeenCalledExactlyOnceWith(call.path);
      const [url, request] = http.mock.calls[0]!;
      expect(String(url)).not.toContain('test-secret');
      expect(request?.headers).toMatchObject({ 'x-goog-api-key': 'test-secret' });
      expect(JSON.parse(String(request?.body)).contents[0].parts[1]).toEqual({
        inline_data: { mime_type: mimeType, data: 'AQID' },
      });
      expect(request?.signal).toBeInstanceOf(AbortSignal);
    },
  );

  it('uses the existing gateway for images when enabled, with the no-storage policy', async () => {
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(summary) } }],
            usage: { prompt_tokens: 12, completion_tokens: 20 },
            model: 'served-vision',
          }),
        ),
    );
    const result = await createMediaDescriber({
      read: async () => stored,
      env: { COMMS_MODEL_GATEWAY: '1', OPENROUTER_API_KEY: 'test-key' },
      fetch: http,
    })(call);
    expect(result).toMatchObject({ ok: true, ...summary, route: 'gateway', reportedModel: 'served-vision' });
    expect(String(http.mock.calls[0]![0])).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(JSON.parse(String(http.mock.calls[0]![1]?.body)).provider).toMatchObject({
      data_collection: 'deny',
      zdr: true,
    });
  });

  it('keeps videos on the direct line when the gateway switch is on', async () => {
    const onFailure = vi.fn();
    const http = vi.fn<typeof fetch>();
    expect(
      await createMediaDescriber({
        read: async () => stored,
        env: { COMMS_MODEL_GATEWAY: '1', OPENROUTER_API_KEY: 'gateway-only' },
        fetch: http,
        onFailure,
      })({ ...call, kind: 'video', mimeType: 'video/mp4' }),
    ).toEqual({ ok: false, reason: 'missing_gemini_api_key' });
    expect(http).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      mediaId: call.mediaId,
      reason: 'missing_gemini_api_key',
    });
  });

  it.each([
    { env: {}, reason: 'missing_gemini_api_key' },
    { env: { COMMS_MODEL_GATEWAY: '1' }, reason: 'missing_openrouter_api_key' },
  ])('reports $reason before reading media or making a provider call', async ({ env, reason }) => {
    const read = vi.fn(async () => stored);
    const http = vi.fn<typeof fetch>();
    const onFailure = vi.fn();
    expect(await createMediaDescriber({ read, env, fetch: http, onFailure })(call)).toEqual({
      ok: false,
      reason,
    });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ mediaId: call.mediaId, reason });
    expect(read).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it.each([
    { response: () => new Response('secret provider body', { status: 401 }), reason: 'provider_http_401' },
    { response: () => new Response(JSON.stringify({ candidates: [] })), reason: 'description_failed' },
    {
      response: () =>
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"description":""}' }] } }] }),
        ),
      reason: 'invalid_description',
    },
    {
      response: () => {
        throw new Error('secret provider error');
      },
      reason: 'description_failed',
    },
  ])('fails safely on $reason without leaking provider text', async ({ response, reason }) => {
    const onFailure = vi.fn();
    const result = await createMediaDescriber({
      read: async () => stored,
      env: { GEMINI_API_KEY: 'test' },
      fetch: async () => response(),
      onFailure,
    })(call);
    expect(result).toEqual({ ok: false, reason });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ mediaId: call.mediaId, reason });
  });
});
