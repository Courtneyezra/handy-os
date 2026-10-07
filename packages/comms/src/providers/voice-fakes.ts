/**
 * In-memory stand-ins for placing a call and transcribing one. Nothing here reaches a network.
 */
import { refuseProductionHost } from '@handy-os/contracts';
import type { CallTranscriptRequest, CallTranscriber } from './deepgram';
import type { VoiceCallRequest, VoiceProvider } from './voice';

export interface FakeVoiceProvider extends VoiceProvider {
  /** Every call the bridge asked for, in order. */
  readonly placed: VoiceCallRequest[];
  /** The next `placeCall` throws, once. */
  failNext(): void;
}

export function createFakeVoiceProvider(): FakeVoiceProvider {
  refuseProductionHost('the fake voice provider');
  const placed: VoiceCallRequest[] = [];
  let fail = false;
  let n = 0;
  return {
    placed,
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
