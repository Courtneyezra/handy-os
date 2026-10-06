/**
 * One shape, one layer: the product describes a model call in its own vocabulary and the layer
 * translates it to whoever serves it (ruling 194). Three things are proved here.
 *
 * 1. The call sites reach a model through the layer: describe_media and a voice note, run with no
 *    route handed to the layer, come back with the layer's own refusal in our shape, never a throw,
 *    and a route that is handed in is the one that serves the call.
 * 2. The layer opens nothing and reads no key until a call is made, so the whole suite runs with no
 *    credentials present and the desk costs nothing to build.
 * 3. A provider that cannot answer comes back in our shape, never as a throw.
 *
 * Nothing here reaches a provider: the one test that calls the direct client does so with no key
 * and with `fetch` replaced by one that throws.
 *
 * Lifted from handyservices-app `server/comms-v2/models/model-layer.test.ts`. The cases that drove
 * the Gemini and Deepgram routes went with those routes, which are now handed to the layer.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Turn } from '@handy-os/desk';
import { readTurnMedia } from '../scoping-tools';
import { keepingRawText, modelLayer } from './layer';
import { audioExtFor, emptyRecord, recordFromUsage, supportsEffort, type DescribeCall } from './shape';

const PROVIDER_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
] as const;

/** Runs with every provider key out of the environment and no network to reach. */
async function withoutKeysOrNetwork<T>(run: () => Promise<T> | T): Promise<T> {
  const saved = PROVIDER_KEYS.map((k) => [k, process.env[k]] as const);
  for (const k of PROVIDER_KEYS) delete process.env[k];
  vi.stubGlobal('fetch', async () => {
    throw new Error('no network in tests');
  });
  try {
    return await run();
  } finally {
    vi.unstubAllGlobals();
    for (const [k, v] of saved) if (v !== undefined) process.env[k] = v;
  }
}

/** A customer turn carrying one photo that has been fetched and not yet described. */
function photoTurn(): Turn {
  return {
    id: 't1',
    at: '2026-09-11T10:00:00.000Z',
    channel: 'whatsapp',
    direction: 'inbound',
    partyId: 'p1',
    kind: 'media',
    body: 'the tap',
    runId: null,
    approver: null,
    media: [
      {
        id: 'm1',
        kind: 'image',
        mime: 'image/png',
        path: '/media/photo.png',
        url: '/api/media/photo.png',
        description: null,
      },
    ],
  };
}

describe('the call sites reach a model through the layer', () => {
  it('describe_media with no route handed to the layer returns a photo it cannot describe as a failure, and writes nothing on the turn', async () => {
    const turn = photoTurn();
    const out = await withoutKeysOrNetwork(() => readTurnMedia(turn));
    expect(out.failures).toEqual([{ mediaId: 'm1', reason: 'no description route is configured' }]);
    expect(out.described).toEqual([]);
    expect(out.calls).toEqual([]);
    expect(out.fresh).toEqual([]);
    expect(turn.media[0]!.description).toBeNull();
  });

  it('a description route handed to the layer is the one that serves the call, in our own shape', async () => {
    const asked: DescribeCall[] = [];
    const layer = modelLayer(
      {
        describe: async (call) => {
          asked.push(call);
          return {
            ok: true,
            description: 'a mixer tap dripping at the spout',
            confidence: 'high',
            model: 'gemini-3.6-flash',
            usage: { inputTokens: 500, outputTokens: 50 },
            durationMs: 12,
            route: 'direct',
          };
        },
      },
      {},
    );
    const turn = photoTurn();
    const out = await readTurnMedia(turn, {
      describe: (call) => layer.describe(call),
      now: () => new Date('2026-09-11T10:00:05.000Z'),
    });
    expect(asked).toEqual([
      {
        path: '/media/photo.png',
        kind: 'image',
        mimeType: 'image/png',
        mediaId: 'm1',
        customerContext: 'the tap',
      },
    ]);
    expect(out.failures).toEqual([]);
    expect(out.described).toEqual([
      {
        mediaId: 'm1',
        kind: 'image',
        description: 'a mixer tap dripping at the spout',
        confidence: 'high',
        model: 'gemini-3.6-flash',
      },
    ]);
    expect(out.calls[0]).toMatchObject({
      role: 'vision',
      model: 'gemini-3.6-flash',
      inputTokens: 500,
      outputTokens: 50,
      route: 'direct',
    });
    // The tool reads and never writes: the description is the desk's to put on the turn.
    expect(turn.media[0]!.description).toBeNull();
  });

  it('a voice note and a recorded call with no route handed in come back as a reason, and no words are invented', async () => {
    const layer = modelLayer({}, {});
    const note = await layer.transcribe({
      bytes: Buffer.from('not audio'),
      mime: 'audio/ogg',
      filename: 'note.ogg',
    });
    expect(note).toEqual({ ok: false, reason: 'no transcription route is configured' });
    const recording = await layer.transcribeRecording({ bytes: Buffer.from('not audio'), audio: 'mulaw' });
    expect(recording).toEqual({ ok: false, reason: 'no transcription route is configured' });
  });

  it('the audio routes handed in serve every voice note and every recording', async () => {
    const layer = modelLayer(
      {
        transcribe: async () => ({ ok: true, text: 'the tap is dripping' }),
        transcribeRecording: async (call) => ({
          ok: true,
          text: `a ${call.audio} recording`,
          utterances: [],
        }),
      },
      {},
    );
    expect(
      await layer.transcribe({ bytes: Buffer.from('a'), mime: 'audio/ogg', filename: 'note.ogg' }),
    ).toEqual({ ok: true, text: 'the tap is dripping' });
    expect(await layer.transcribeRecording({ bytes: Buffer.from('a'), audio: 'file' })).toEqual({
      ok: true,
      text: 'a file recording',
      utterances: [],
    });
  });
});

describe('the layer is lazy', () => {
  it('builds with no credentials present and opens nothing until a call is made', async () => {
    await withoutKeysOrNetwork(() => {
      expect(() => modelLayer()).not.toThrow();
      expect(() => modelLayer({}, { COMMS_MODEL_GATEWAY: '1' })).not.toThrow();
    });
  });
});

describe('a provider that cannot answer comes back in our shape', () => {
  it('a structured call with no key returns its record and its error rather than throwing', async () => {
    const out = await withoutKeysOrNetwork(() =>
      modelLayer({}, {}).structured({
        role: 'router',
        model: 'claude-haiku-4-5',
        effort: 'low',
        system: 's',
        user: 'u',
        schema: z.object({ a: z.string() }),
      }),
    );
    expect(out.output).toBeNull();
    expect(out.refused).toBe(false);
    expect(out.error).toBeTruthy();
    expect(String(out.error).split('\n')).toHaveLength(1);
    expect(out.record).toMatchObject({
      role: 'router',
      model: 'claude-haiku-4-5',
      effort: 'low',
      route: 'direct',
    });
  });

  it("with the gateway switched on and no key anywhere, a customer turn's call comes back in our shape from the gateway, never retried on the direct key", async () => {
    for (const role of ['router', 'specialist', 'composer'] as const) {
      const out = await withoutKeysOrNetwork(() =>
        modelLayer({}, { COMMS_MODEL_GATEWAY: '1' }).structured({
          role,
          model: 'claude-sonnet-5',
          effort: 'medium',
          system: 's',
          user: 'u',
          schema: z.object({ a: z.string() }),
        }),
      );
      expect(out.output).toBeNull();
      expect(out.error).toBeTruthy();
      expect(out.failure).toBe('provider');
      expect(out.record.route).toBe('gateway');
    }
  });

  it('a gateway with no endpoint for the data policy is the end of the call: the words never go to a route without it', async () => {
    const asked: string[] = [];
    const saved = process.env.OPENROUTER_API_KEY;
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.ANTHROPIC_API_KEY = 'test-key';
    vi.stubGlobal('fetch', async (url: unknown) => {
      asked.push(String(url));
      return new Response(
        JSON.stringify({ error: { code: 404, message: 'No endpoints found for the requested parameters' } }),
        { status: 404 },
      );
    });
    try {
      const out = await modelLayer({}, { COMMS_MODEL_GATEWAY: '1' }).structured({
        role: 'composer',
        model: 'claude-sonnet-5',
        effort: 'medium',
        system: 's',
        user: 'the customer words',
        schema: z.object({ a: z.string() }),
      });
      expect(out.output).toBeNull();
      expect(out.record.route).toBe('gateway');
      expect(asked).toEqual(['https://openrouter.ai/api/v1/chat/completions']);
    } finally {
      vi.unstubAllGlobals();
      if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = saved;
      if (savedAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = savedAnthropic;
    }
  });
});

describe('the direct route keeps what the model wrote when the schema refuses it (answer 212)', () => {
  it('the text goes past the wrapper whether the schema accepts it or throws, and the wrapper changes nothing else', async () => {
    const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
    // The helper is declared over zod v3's type and implemented over v4's; the schema is v4.
    const asHelperSchema = (v: unknown) => v as Parameters<typeof zodOutputFormat>[0];
    const schema = z.object({ intent: z.enum(['quote_request', 'booking']) });
    const seen: string[] = [];
    const format = keepingRawText(zodOutputFormat(asHelperSchema(schema)), (text) => {
      seen.push(text);
    });
    // A reading the schema takes: the same parsed output as the helper's own, and the text kept beside it.
    expect(format.parse('{"intent":"booking"}')).toEqual({ intent: 'booking' });
    // A reading that names an exception where an intent belongs: the helper still throws, and the text
    // is kept, which is the only place the name it wrote survives (the error itself does not carry it).
    expect(() => format.parse('{"intent":"trust_doubt"}')).toThrow();
    expect(seen).toEqual(['{"intent":"booking"}', '{"intent":"trust_doubt"}']);
    // The proof that the text is needed at all: the schema's own complaint never says what it read.
    expect(schema.safeParse({ intent: 'trust_doubt' }).error?.message).not.toContain('trust_doubt');
    // The request the format goes into is unchanged, so nothing about the call to the provider moves.
    const plain = zodOutputFormat(asHelperSchema(schema));
    expect({ ...format, parse: undefined }).toEqual({ ...plain, parse: undefined });
  });
});

describe('the shape counts tokens in our own names', () => {
  it('records a call from our counts, whatever the provider calls its fields', () => {
    expect(
      recordFromUsage('vision', 'gemini-3.6-flash', null, { inputTokens: 500, outputTokens: 50 }, 10),
    ).toMatchObject({
      role: 'vision',
      model: 'gemini-3.6-flash',
      inputTokens: 500,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      durationMs: 10,
    });
    expect(recordFromUsage('router', 'claude-haiku-4-5', 'low', null, 3)).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(emptyRecord('composer', 'claude-sonnet-5', 'medium')).toMatchObject({
      costPence: null,
      durationMs: 0,
    });
  });

  it("keeps a call's cost in fractional pence, so a cheap router call is not recorded as free", () => {
    const router = recordFromUsage(
      'router',
      'claude-haiku-4-5',
      'low',
      { inputTokens: 1500, outputTokens: 100 },
      3,
    );
    expect(router.costPence).toBeGreaterThan(0);
    expect(router.costPence).toBeLessThan(0.5);
    expect(
      recordFromUsage('router', 'unknown-model', 'low', { inputTokens: 1500, outputTokens: 100 }, 3)
        .costPence,
    ).toBeNull();
  });

  it('knows which models take an effort control, and how an audio type is named', () => {
    expect(supportsEffort('claude-sonnet-5')).toBe(true);
    expect(supportsEffort('claude-haiku-4-5')).toBe(false);
    expect(audioExtFor('audio/ogg; codecs=opus')).toBe('.ogg');
    expect(audioExtFor('audio/mpeg')).toBe('.mp3');
    expect(audioExtFor('audio/unknown')).toBe('.ogg');
  });
});
