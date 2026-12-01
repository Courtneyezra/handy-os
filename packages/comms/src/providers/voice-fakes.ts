/**
 * In-memory stand-ins for placing a call and transcribing one. Nothing here reaches a network.
 */
import { refuseProductionHost } from '@handy-os/contracts';
import type {
  CallTranscriptRequest,
  CallTranscriber,
  VoiceNoteAudio,
  VoiceNoteTranscriber,
} from './deepgram';
import type { VoiceCallRequest, VoiceProvider } from './voice';

export interface FakeVoiceProvider extends VoiceProvider {
  /** Every call the bridge asked for, in order. */
  readonly placed: VoiceCallRequest[];
  /** Every leg the bridge hung up, in order. */
  readonly ended: string[];
  /** The next `placeCall` or `endCall` throws, once. */
  failNext(): void;
}

export function createFakeVoiceProvider(): FakeVoiceProvider {
  refuseProductionHost('the fake voice provider');
  const placed: VoiceCallRequest[] = [];
  const ended: string[] = [];
  let fail = false;
  let n = 0;
  return {
    placed,
    ended,
    failNext: () => {
      fail = true;
    },
    async placeCall(request) {
      if (fail) {
        fail = false;
        throw new Error('fake voice refused the call');
      }
      placed.push(request);
      n += 1;
      return { sid: `CAfake${String(n).padStart(4, '0')}` };
    },
    async endCall(sid) {
      if (fail) {
        fail = false;
        throw new Error('fake voice refused to end the call');
      }
      ended.push(sid);
    },
  };
}

export interface FakeTranscriber extends CallTranscriber {
  readonly calls: CallTranscriptRequest[];
  /** What the next transcription returns. Null keeps the call without words. */
  text: string | null;
  /** The next transcription throws, once, the way a provider error does. */
  failNext(): void;
}

export function createFakeTranscriber(text: string | null = '[Handyman]: On my way.'): FakeTranscriber {
  refuseProductionHost('the fake transcriber');
  const calls: CallTranscriptRequest[] = [];
  let fail = false;
  const transcriber: FakeTranscriber = {
    calls,
    text,
    failNext: () => {
      fail = true;
    },
    async transcribe(call) {
      calls.push(call);
      if (fail) {
        fail = false;
        throw new Error('fake transcriber refused the recording');
      }
      return transcriber.text;
    },
  };
  return transcriber;
}

export interface FakeVoiceNoteTranscriber {
  readonly transcribe: VoiceNoteTranscriber;
  /** Every voice note it was handed, in order. */
  readonly heard: VoiceNoteAudio[];
}

/**
 * A voice-note transcriber that answers from a script: `words` is handed each voice note's audio
 * and returns its transcript, or null for a note that could not be transcribed.
 */
export function createFakeVoiceNoteTranscriber(
  words: (audio: VoiceNoteAudio) => string | null = () =>
    'Hiya, can someone come and look at a dripping tap?',
  seconds = 6,
): FakeVoiceNoteTranscriber {
  refuseProductionHost('the fake voice-note transcriber');
  const heard: VoiceNoteAudio[] = [];
  return {
    heard,
    async transcribe(audio) {
      heard.push(audio);
      const text = words(audio);
      return text
        ? { ok: true, text, seconds, model: 'fake-transcriber', durationMs: 0 }
        : { ok: false, reason: 'the fake transcriber could not hear the voice note' };
    },
  };
}
