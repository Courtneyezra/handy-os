/**
 * A call recording transcribed by Deepgram, behind one function. The bridge is handed a
 * `CallTranscriber` and never this URL. Tests hand `fetch` in, so no key and no network.
 *
 * A stereo recording is two channels. Channel 0 is the leg the provider was already on (the
 * assignee, on a call we placed; the customer, on a call they placed) and channel 1 is the party
 * who was dialled.
 */

export interface CallTranscriptRequest {
  bridgeId: string;
  recordingDocumentId: string | null;
  /**
   * Spoken labels for channel 0 and channel 1. Channel 0 is the leg already on the call: the
   * handyman when we placed it, the customer when they called in.
   */
  speakers?: readonly [string, string];
}

/** What the bridge asks once a recorded call has audio, or null when there is nothing to read. */
export interface CallTranscriber {
  transcribe(call: CallTranscriptRequest): Promise<string | null>;
}

export interface DeepgramConfig {
  apiKey: string;
  fetch?: typeof fetch;
  /** Reads the stored recording. Null when the audio is not ours to fetch. */
  readAudio: (call: CallTranscriptRequest) => Promise<{ bytes: Uint8Array; contentType: string } | null>;
  /** Spoken labels for channel 0 and channel 1. */
  speakers?: readonly [string, string];
  timeoutMs?: number;
  apiUrl?: string;
}

interface DeepgramAlternative {
  transcript?: unknown;
}
interface DeepgramChannel {
  alternatives?: DeepgramAlternative[];
}
interface DeepgramBody {
  results?: { channels?: DeepgramChannel[] };
}

/**
 * The labelled transcript Deepgram's prerecorded response carries, or null when nobody spoke.
 * Channels with no words are left out. The order is the channel order, which is the two legs.
 */
export function transcriptFromDeepgram(
  body: unknown,
  speakers: readonly [string, string] = ['Handyman', 'Customer'],
): string | null {
  const channels = (body as DeepgramBody | null)?.results?.channels;
  if (!Array.isArray(channels)) return null;
  const lines = channels
    .map((channel, index) => {
      const text = channel.alternatives?.[0]?.transcript;
      const said = typeof text === 'string' ? text.trim() : '';
      if (!said) return null;
      return `[${speakers[index] ?? `Speaker ${index + 1}`}]: ${said}`;
    })
    .filter((line): line is string => !!line);
  return lines.length ? lines.join('\n') : null;
}

/**
 * Transcribe a bridge's recording. No audio, or a transcript with no words, is null: the call is
 * then kept without one. A provider error throws, so the caller can leave the call untranscribed
 * and try again.
 */
export function createDeepgramCallTranscriber(config: DeepgramConfig): CallTranscriber {
  if (!config.apiKey) throw new Error('the Deepgram transcriber needs an API key');
  const doFetch = config.fetch ?? globalThis.fetch;
  const endpoint = `${(config.apiUrl ?? 'https://api.deepgram.com').replace(/\/$/, '')}/v1/listen?model=nova-2&smart_format=true&multichannel=true&punctuate=true`;
  return {
    async transcribe(call) {
      const speakers = call.speakers ?? config.speakers ?? ['Handyman', 'Customer'];
      const audio = await config.readAudio(call);
      if (!audio || audio.bytes.byteLength === 0) return null;
      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: 'POST',
          headers: { authorization: `Token ${config.apiKey}`, 'content-type': audio.contentType },
          body: Buffer.from(audio.bytes),
          signal: AbortSignal.timeout(config.timeoutMs ?? 30_000),
        });
      } catch (error) {
        throw new Error(
          `Deepgram could not be reached: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(`Deepgram refused the recording (${response.status})`);
      return transcriptFromDeepgram(payload, speakers);
    },
  };
}
