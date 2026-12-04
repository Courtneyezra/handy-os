/**
 * A call recording transcribed by Deepgram, behind one function. The bridge is handed a
 * `CallTranscriber` and never this URL. Tests hand `fetch` in, so no key and no network.
 *
 * A stereo recording is two channels. Channel 0 is the leg the provider was already on (the
 * assignee, on a call we placed; the customer, on a call they placed) and channel 1 is the party
 * who was dialled.
 *
 * TECHNICAL-DECISIONS 12: Nova-3 in UK English (`en-GB`), batch, with diarisation and keyterm
 * prompting from the business's trade vocabulary (`call.keyterms`). Recordings stay on Deepgram
 * directly (ruling 197).
 */

/** The speech-to-text model every call recording and voicemail is read with. */
export const DEEPGRAM_MODEL = 'nova-3';
export const DEEPGRAM_LANGUAGE = 'en-GB';

/** The prerecorded request's query: model, language, the two legs as channels, and the keyterms. */
export function deepgramQuery(keyterms: readonly string[] = []): string {
  const query = new URLSearchParams({
    model: DEEPGRAM_MODEL,
    language: DEEPGRAM_LANGUAGE,
    smart_format: 'true',
    punctuate: 'true',
    multichannel: 'true',
    diarize: 'true',
  });
  for (const term of keyterms) query.append('keyterm', term);
  return query.toString();
}

export interface CallTranscriptRequest {
  bridgeId: string;
  recordingDocumentId: string | null;
  /**
   * Spoken labels for channel 0 and channel 1. Channel 0 is the leg already on the call: the
   * handyman when we placed it, the customer when they called in.
   */
  speakers?: readonly [string, string];
  /** Trade words to listen for: the business's `call.keyterms`. */
  keyterms?: readonly string[];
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

interface DeepgramWord {
  word?: unknown;
  punctuated_word?: unknown;
  /** Seconds from the start of the recording; both channels share the one clock. */
  start?: unknown;
  end?: unknown;
}
interface DeepgramAlternative {
  transcript?: unknown;
  words?: DeepgramWord[];
}
interface DeepgramChannel {
  alternatives?: DeepgramAlternative[];
}
interface DeepgramBody {
  results?: { channels?: DeepgramChannel[] };
}

/**
 * A silence this long, in seconds, ends what one leg was saying even with no full stop, so the other
 * leg's reply lands after it.
 */
const PAUSE_SECONDS = 1;

interface Phrase {
  channel: number;
  start: number;
  words: string[];
}

/** One leg's words as phrases, or null when they carry no usable text and times. */
function phrasesOf(channel: number, words: readonly DeepgramWord[]): Phrase[] | null {
  const phrases: Phrase[] = [];
  let open: Phrase | null = null;
  let heard = 0;
  for (const word of words) {
    const text = word.punctuated_word ?? word.word;
    if (typeof text !== 'string' || typeof word.start !== 'number' || typeof word.end !== 'number')
      return null;
    if (!open || word.start - heard >= PAUSE_SECONDS) {
      open = { channel, start: word.start, words: [] };
      phrases.push(open);
    }
    open.words.push(text);
    heard = word.end;
    if (/[.?!]$/.test(text)) open = null;
  }
  return phrases.length ? phrases : null;
}

/**
 * The labelled transcript Deepgram's prerecorded response carries, or null when nobody spoke.
 * Channels with no words are left out. A line is one leg's turn, in the order the turns began: each
 * channel's own `transcript` is everything that leg said, so only the word times can interleave them.
 * With a spoken leg missing those times, each leg is one line, in channel order.
 */
export function transcriptFromDeepgram(
  body: unknown,
  speakers: readonly [string, string] = ['Handyman', 'Customer'],
): string | null {
  const channels = (body as DeepgramBody | null)?.results?.channels;
  if (!Array.isArray(channels)) return null;
  const spoken = channels.flatMap((channel, index) => {
    const alternative = channel.alternatives?.[0];
    const text = typeof alternative?.transcript === 'string' ? alternative.transcript.trim() : '';
    return text ? [{ index, text, phrases: phrasesOf(index, alternative?.words ?? []) }] : [];
  });
  if (!spoken.length) return null;
  const turns: { channel: number; text: string }[] = [];
  if (spoken.every((leg) => leg.phrases))
    for (const phrase of spoken.flatMap((leg) => leg.phrases!).sort((a, b) => a.start - b.start)) {
      const last = turns.at(-1);
      if (last?.channel === phrase.channel) last.text += ` ${phrase.words.join(' ')}`;
      else turns.push({ channel: phrase.channel, text: phrase.words.join(' ') });
    }
  else turns.push(...spoken.map((leg) => ({ channel: leg.index, text: leg.text })));
  return turns
    .map((turn) => `[${speakers[turn.channel] ?? `Speaker ${turn.channel + 1}`}]: ${turn.text}`)
    .join('\n');
}

/**
 * Transcribe a bridge's recording. No audio, or a transcript with no words, is null: the call is
 * then kept without one. A provider error throws, so the caller can leave the call untranscribed
 * and try again.
 */
export function createDeepgramCallTranscriber(config: DeepgramConfig): CallTranscriber {
  if (!config.apiKey) throw new Error('the Deepgram transcriber needs an API key');
  const doFetch = config.fetch ?? globalThis.fetch;
  const base = `${(config.apiUrl ?? 'https://api.deepgram.com').replace(/\/$/, '')}/v1/listen`;
  return {
    async transcribe(call) {
      const speakers = call.speakers ?? config.speakers ?? ['Handyman', 'Customer'];
      const audio = await config.readAudio(call);
      if (!audio || audio.bytes.byteLength === 0) return null;
      let response: Response;
      try {
        response = await doFetch(`${base}?${deepgramQuery(call.keyterms)}`, {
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

/** A voice note's request query: one speaker on one channel, so no channels and no diarisation. */
export function deepgramVoiceNoteQuery(keyterms: readonly string[] = []): string {
  const query = new URLSearchParams({
    model: DEEPGRAM_MODEL,
    language: DEEPGRAM_LANGUAGE,
    smart_format: 'true',
    punctuate: 'true',
  });
  for (const term of keyterms) query.append('keyterm', term);
  return query.toString();
}

export interface VoiceNoteAudio {
  bytes: Uint8Array;
  /** The type the provider served it as: WhatsApp's is `audio/ogg`. */
  mime: string;
  keyterms?: readonly string[];
}

/** What a voice note's transcription came to: its words and the seconds of audio billed, or why not. */
export type VoiceNoteTranscript =
  | { ok: true; text: string; seconds: number; model: string; durationMs: number }
  | { ok: false; reason: string };

/** The model layer's transcribe route for voice notes (ruling 206). Never throws. */
export type VoiceNoteTranscriber = (audio: VoiceNoteAudio) => Promise<VoiceNoteTranscript>;

/**
 * A customer's voice note transcribed by Deepgram: the same model and language as a call, one
 * channel, the business's keyterms. Nobody speaking is a failure, so the desk asks for it typed
 * rather than reading an empty message. Nothing is kept here: the audio is sent and dropped.
 */
export function createDeepgramVoiceNoteTranscriber(config: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiUrl?: string;
}): VoiceNoteTranscriber {
  if (!config.apiKey) throw new Error('the Deepgram transcriber needs an API key');
  const doFetch = config.fetch ?? globalThis.fetch;
  const base = `${(config.apiUrl ?? 'https://api.deepgram.com').replace(/\/$/, '')}/v1/listen`;
  return async (audio) => {
    if (audio.bytes.byteLength === 0) return { ok: false, reason: 'the voice note is empty' };
    const started = Date.now();
    let response: Response;
    try {
      response = await doFetch(`${base}?${deepgramVoiceNoteQuery(audio.keyterms)}`, {
        method: 'POST',
        headers: { authorization: `Token ${config.apiKey}`, 'content-type': audio.mime },
        body: Buffer.from(audio.bytes),
        signal: AbortSignal.timeout(config.timeoutMs ?? 30_000),
      });
    } catch (error) {
      return {
        ok: false,
        reason: `Deepgram could not be reached: ${error instanceof Error ? error.name : 'error'}`,
      };
    }
    const payload = (await response.json().catch(() => null)) as
      (DeepgramBody & { metadata?: { duration?: unknown } }) | null;
    if (!response.ok) return { ok: false, reason: `Deepgram refused the voice note (${response.status})` };
    const said = payload?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
    const text = typeof said === 'string' ? said.trim() : '';
    if (!text) return { ok: false, reason: 'nobody spoke in the voice note' };
    const duration = payload?.metadata?.duration;
    return {
      ok: true,
      text,
      seconds: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0,
      model: DEEPGRAM_MODEL,
      durationMs: Date.now() - started,
    };
  };
}
