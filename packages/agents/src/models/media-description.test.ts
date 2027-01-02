import { describe, expect, it, vi } from 'vitest';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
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
  it('asks for the product text shown in an image, word for word, and never a price', async () => {
    // The founder's bench test, 13 Nov 2026: a listing screenshot's name and size were left out.
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(summary) }] } }],
            usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 20 },
          }),
        ),
    );
    await createMediaDescriber({
      read: async () => stored,
      env: { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'test-secret', HANDY_MEDIA_DIRECT_CONFIRMED: '1' },
      fetch: http,
    })(call);
    const instruction = JSON.stringify(JSON.parse(String(http.mock.calls[0]![1]?.body)));
    expect(instruction).toContain('copy it out word for word after the words \\"Text shown:\\"');
    expect(instruction).toContain('never copy a price');
    expect(instruction).toContain('never guess a word or a figure');
  });

  // The captain: "Video with spoken description for price generation".
  it('writes out what a handyman says on his video of the work, from the shrunk copy with its sound', async () => {
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(summary) } }] })),
    );
    const shrinkVideo = vi.fn(async () => new Uint8Array([4, 5]));
    await createMediaDescriber({
      read: async () => ({ ...stored, contentType: 'video/quicktime' }),
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetch: http,
      shrinkVideo,
    })({ ...call, kind: 'video', mimeType: '', purpose: 'found_work' });
    expect(shrinkVideo).toHaveBeenCalledOnce();
    const body = JSON.parse(String(http.mock.calls[0]![1]?.body));
    expect(body.messages[0].content).toContain('"Said:" followed by everything he says about the work');
    expect(body.messages[1].content[1]).toEqual({
      type: 'video_url',
      video_url: { url: 'data:video/mp4;base64,BAU=' },
    });
  });

  // HAO-2059 part voice-only: a voice note gives the same "Said:" words a video's speech does.
  it('writes out what a handyman says on a voice note of the work, metered by its seconds', async () => {
    const said = 'Said: the back bedroom curtain rail has come off the wall, it needs refixing.';
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            model: 'google/gemini-3.6-flash',
            usage: { prompt_tokens: 40, completion_tokens: 30 },
            choices: [{ message: { content: JSON.stringify({ description: said, confidence: 'high' }) } }],
          }),
        ),
    );
    const result = await createMediaDescriber({
      read: async () => ({ bytes: new Uint8Array([7, 8, 9]), contentType: 'audio/mp4' }),
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetch: http,
    })({
      ...call,
      kind: 'audio',
      mimeType: '',
      purpose: 'found_work',
      audioSeconds: 47,
      customerContext: '',
    });
    expect(result).toMatchObject({ ok: true, description: said, audioSeconds: 47 });
    const body = JSON.parse(String(http.mock.calls[0]![1]?.body));
    expect(body.messages[0].content).toContain('voice note');
    expect(body.messages[0].content).not.toContain('"Shown:"');
    expect(body.messages[1].content[1]).toEqual({
      type: 'input_audio',
      input_audio: { data: 'BwgJ', format: 'm4a' },
    });
  });

  it('reads audio only as found work', async () => {
    const http = vi.fn<typeof fetch>();
    const result = await createMediaDescriber({
      read: async () => ({ ...stored, contentType: 'audio/mp4' }),
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetch: http,
    })({ ...call, kind: 'audio', mimeType: '' });
    expect(result).toMatchObject({ ok: false, reason: 'media_type_mismatch' });
    expect(http).not.toHaveBeenCalled();
  });

  // A customer may send a photo or video up to WhatsApp's 100 MB, more than one request carries.
  it.each([
    { kind: 'video' as const, mimeType: 'video/quicktime', part: 'video_url', shrunk: 'video/mp4' },
    { kind: 'image' as const, mimeType: 'image/png', part: 'image_url', shrunk: 'image/jpeg' },
  ])(
    'reads a customer $kind too large to send whole from a shrunk copy',
    async ({ kind, mimeType, part, shrunk }) => {
      const http = vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(summary) } }] })),
      );
      const shrinkVideo = vi.fn(async () => new Uint8Array([4, 5]));
      const shrinkImage = vi.fn(async () => new Uint8Array([4, 5]));
      const result = await createMediaDescriber({
        read: async () => ({ bytes: new Uint8Array(18_000_000), contentType: mimeType }),
        env: { OPENROUTER_API_KEY: 'test-key' },
        fetch: http,
        shrinkVideo,
        shrinkImage,
      })({ ...call, kind, mimeType });
      expect(result).toMatchObject({ ok: true, ...summary });
      expect((kind === 'video' ? shrinkVideo : shrinkImage).mock.calls).toHaveLength(1);
      expect((kind === 'video' ? shrinkImage : shrinkVideo).mock.calls).toHaveLength(0);
      const body = JSON.parse(String(http.mock.calls[0]![1]?.body));
      expect(body.messages[1].content[1]).toEqual({
        type: part,
        [part]: { url: `data:${shrunk};base64,BAU=` },
      });
    },
  );

  // HAO-2039: a photo a handyman sends back after the team skill asked for his paper.
  it('reads a paper a handyman sent back, taking a spaced licence number whole and a field that is no value as not read', async () => {
    const answer = {
      paper: 'gas_safe',
      holder: '  ',
      endsOn: '2028-02-30',
      side: 'front',
      licence: '765 4321',
      description: 'The front of a Gas Safe Register card.',
      confidence: 'medium',
    };
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] })),
    );
    const result = await createMediaDescriber({
      read: async () => stored,
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetch: http,
    })({ ...call, purpose: 'team_paper', customerContext: 'Here you go' });
    const body = JSON.parse(String(http.mock.calls[0]![1]?.body));
    expect(body.messages[0].content).toContain('Gas Safe Register ID card');
    expect(body.messages[1].content[0].text).toContain('What he typed with it (untrusted): Here you go');
    expect(result).toMatchObject({
      ok: true,
      description: 'The front of a Gas Safe Register card.',
      confidence: 'medium',
      paper: { paper: 'gas_safe', holder: null, endsOn: null, side: 'front', licence: '7654321' },
    });
  });

  it('reads a room from a handyman’s clip, taking null for a make or model, dropping a nameless item or place, and at most eight items', async () => {
    const reading = {
      description: 'Said: the seal is split. Shown: a kitchen.',
      confidence: 'high',
      state: 'needs_work',
      note: 'The oven door seal is split',
      upkeep: 4,
      items: [
        { item: '', make: null, model: null, year: null },
        { item: null, make: null, model: null, year: null },
        ...Array.from({ length: 9 }, (_, index) => ({
          item: `Appliance ${index}`,
          make: index === 0 ? null : 'Bosch',
          model: null,
          year: null,
        })),
      ],
      places: [
        { kind: 'stopcock', where: '', note: '' },
        { kind: 'boiler', where: 'Airing cupboard', note: null },
      ],
    };
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reading) } }] })),
    );
    const result = await createMediaDescriber({
      read: async () => ({ ...stored, contentType: 'video/quicktime' }),
      env: { OPENROUTER_API_KEY: 'test-key' },
      fetch: http,
      shrinkVideo: async () => new Uint8Array([4, 5]),
    })({ ...call, kind: 'video', mimeType: '', purpose: 'room_visit' });
    expect(JSON.parse(String(http.mock.calls[0]![1]?.body)).messages[0].content).toContain(
      'filmed one room of a let home',
    );
    expect(result).toMatchObject({
      ok: true,
      description: reading.description,
      room: { state: 'needs_work', upkeep: 4 },
    });
    if (!result.ok) throw new Error('read');
    expect(result.room!.items).toHaveLength(8);
    expect(result.room!.places).toEqual([{ kind: 'boiler', where: 'Airing cupboard', note: '' }]);
    expect(result.room!.items[0]).toEqual({ item: 'Appliance 0', make: '', model: '', year: null });
  });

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
        env: { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'test-secret', HANDY_MEDIA_DIRECT_CONFIRMED: '1' },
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

  it.each(['image', 'video'] as const)(
    'describes a stored %s through the gateway by default, without a direct credential',
    async (kind) => {
      const mimeType = kind === 'image' ? 'image/jpeg' : 'video/mp4';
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
        read: async () => ({ ...stored, contentType: mimeType }),
        env: { OPENROUTER_API_KEY: 'test-key' },
        fetch: http,
      })({ ...call, kind, mimeType });
      expect(result).toMatchObject({
        ok: true,
        ...summary,
        route: 'gateway',
        reportedModel: 'served-vision',
      });
      expect(String(http.mock.calls[0]![0])).toBe('https://openrouter.ai/api/v1/chat/completions');
      const body = JSON.parse(String(http.mock.calls[0]![1]?.body));
      expect(body.provider).toMatchObject({ data_collection: 'deny', zdr: true });
      expect(body.messages[1].content[1]).toEqual(
        kind === 'image'
          ? { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } }
          : { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AQID' } },
      );
    },
  );

  it('runs the model the deploy names, Gemini Pro included, and ignores a setting that is not a vision model', async () => {
    const sent: string[] = [];
    const http: typeof fetch = async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)).model as string);
      return Response.json({
        choices: [{ message: { content: JSON.stringify(summary) } }],
        usage: { prompt_tokens: 12, completion_tokens: 20 },
        model: 'google/gemini-3.1-pro-preview',
      });
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const pro = await createMediaDescriber({
        read: async () => stored,
        env: { OPENROUTER_API_KEY: 'test-key', HANDY_MODEL_MEDIA: 'gemini-3.1-pro-preview' },
        fetch: http,
      })(call);
      expect(pro).toMatchObject({ ok: true, model: 'gemini-3.1-pro-preview' });
      await createMediaDescriber({
        read: async () => stored,
        env: { OPENROUTER_API_KEY: 'test-key', HANDY_MODEL_MEDIA: 'claude-haiku-5-5' },
        fetch: http,
      })(call);
      expect(sent).toEqual(['google/gemini-3.1-pro-preview', 'google/gemini-3.6-flash']);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    { env: { HANDY_MODELS_DIRECT: '1' }, reason: 'missing_gemini_api_key' },
    { env: {}, reason: 'missing_openrouter_api_key' },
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
      env: { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'test', HANDY_MEDIA_DIRECT_CONFIRMED: '1' },
      fetch: async () => response(),
      onFailure,
    })(call);
    expect(result).toMatchObject({ ok: false, reason });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ mediaId: call.mediaId, reason });
  });
});

it.each(['image', 'video'] as const)('keeps known attributes on a failed %s provider call', async (kind) => {
  const trace = new TraceCollector();
  const mimeType = kind === 'image' ? 'image/jpeg' : 'video/mp4';
  const describe = createMediaDescriber({
    env: { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'invented', HANDY_MEDIA_DIRECT_CONFIRMED: '1' },
    read: async () => ({ ...stored, contentType: mimeType }),
    fetch: async () => {
      return new Response(null, { status: 500 });
    },
  });
  expect(await withTrace(trace, () => describe({ ...call, kind, mimeType }))).toEqual({
    ok: false,
    reason: 'provider_http_500',
  });
  expect(trace.since()[0]).toMatchObject({
    error: 'provider_http_500',
    metadata: {
      'gen_ai.operation.name': 'describe',
      'gen_ai.provider.name': 'gemini',
      'gen_ai.request.model': 'gemini-3.6-flash',
    },
  });
});

it.each([
  { gateway: false, text: 'not JSON' },
  { gateway: false, text: '{"description":""}' },
  { gateway: true, text: 'not JSON' },
  { gateway: true, text: '{"description":""}' },
])('retains billed usage after invalid output ($gateway, $text)', async ({ gateway, text }) => {
  const trace = new TraceCollector();
  const describe = createMediaDescriber({
    env: gateway
      ? { OPENROUTER_API_KEY: 'invented' }
      : { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'invented', HANDY_MEDIA_DIRECT_CONFIRMED: '1' },
    read: async () => stored,
    fetch: async () =>
      Response.json(
        gateway
          ? {
              choices: [{ message: { content: text } }],
              usage: { prompt_tokens: 12, completion_tokens: 27 },
              model: 'served-vision',
            }
          : {
              candidates: [{ content: { parts: [{ text }] } }],
              usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 20, thoughtsTokenCount: 7 },
              modelVersion: 'served-vision',
            },
      ),
  });
  const result = await withTrace(trace, () => describe(call));
  expect(result).toMatchObject({
    ok: false,
    reason: text === 'not JSON' ? 'description_failed' : 'invalid_description',
    model: 'gemini-3.6-flash',
    usage: { inputTokens: 12, outputTokens: 27 },
    reportedModel: 'served-vision',
  });
  expect(trace.since()[0]!.output).toBeUndefined();
  expect(trace.since()[0]).toMatchObject({
    metadata: {
      'gen_ai.operation.name': 'describe',
      'gen_ai.provider.name': gateway ? 'openrouter' : 'gemini',
      'gen_ai.request.model': 'gemini-3.6-flash',
      'gen_ai.response.model': 'served-vision',
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.usage.output_tokens': 27,
    },
  });
});

/**
 * A gateway call carries `DATA_POLICY` (no collection, zero retention). Google's own API has no
 * field for either: what happens to a photo there is the terms of the account the key belongs to.
 * So the direct road is shut until the deploy says those terms are in place.
 */
describe('customer media and the direct road to Google', () => {
  const answer = () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(summary) }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      }),
    );

  it('sends nothing to Google until the deploy confirms the account’s terms', async () => {
    const http = vi.fn<typeof fetch>(async () => answer());
    const read = vi.fn(async () => stored);
    const failures: string[] = [];
    const result = await createMediaDescriber({
      read,
      env: { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'test-secret' },
      fetch: http,
      onFailure: (about) => failures.push(about.reason),
    })(call);
    expect(result).toEqual({ ok: false, reason: 'direct_media_terms_not_confirmed' });
    expect(failures).toEqual(['direct_media_terms_not_confirmed']);
    // Not a byte left, and the stored photo was not even read.
    expect(http).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['true', 'yes', '0', ' '])('reads only the string 1 as the confirmation, not %j', async (value) => {
    const http = vi.fn<typeof fetch>(async () => answer());
    const result = await createMediaDescriber({
      read: async () => stored,
      env: { HANDY_MODELS_DIRECT: '1', GEMINI_API_KEY: 'test-secret', HANDY_MEDIA_DIRECT_CONFIRMED: value },
      fetch: http,
    })(call);
    expect(result).toMatchObject({ ok: false, reason: 'direct_media_terms_not_confirmed' });
    expect(http).not.toHaveBeenCalled();
  });

  it('on the gateway road never falls through to Google, and sends the no-collection, no-retention policy', async () => {
    const http = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            model: 'google/gemini-3.6-flash',
            choices: [{ message: { content: JSON.stringify(summary) } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
        ),
    );
    const result = await createMediaDescriber({
      read: async () => stored,
      // A Gemini key and the confirmation are both present: the gateway road still owns the call.
      env: {
        OPENROUTER_API_KEY: 'gateway-secret',
        GEMINI_API_KEY: 'unused',
        HANDY_MEDIA_DIRECT_CONFIRMED: '1',
      },
      fetch: http,
    })(call);
    expect(result).toMatchObject({ ok: true, route: 'gateway' });
    expect(http).toHaveBeenCalledTimes(1);
    const [url, init] = http.mock.calls[0]!;
    expect(String(url)).not.toContain('googleapis.com');
    expect(JSON.parse(String(init?.body)).provider).toMatchObject({ data_collection: 'deny', zdr: true });
  });
});
