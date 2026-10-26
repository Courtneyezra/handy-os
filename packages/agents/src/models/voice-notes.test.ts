/** A voice note reaches its transcriber through the model layer's transcribe route, and is priced by its seconds. */
import { describe, expect, it } from 'vitest';
import { createFakeVoiceNoteTranscriber } from '@handy-os/comms/testing';
import { DEEPGRAM_USD_PER_MINUTE, USD_TO_GBP } from './cost';
import { modelLayer } from './layer';
import { FakeModelClient } from './clients';
import { recordFromTranscription } from './shape';
import { transcribeRoute, voiceNotesThroughTheLayer } from './voice-notes';

describe('voice notes through the layer (ruling 206)', () => {
  it('hands the audio, its type and the keyterms to the route and returns the words with what was billed', async () => {
    const fake = createFakeVoiceNoteTranscriber(() => 'The bath tap is loose.', 12);
    const layer = modelLayer({ text: new FakeModelClient({}), transcribe: transcribeRoute(fake.transcribe) });
    const transcribe = voiceNotesThroughTheLayer(layer);
    expect(
      await transcribe({ bytes: Uint8Array.from([1, 2]), mime: 'audio/ogg', keyterms: ['artex'] }),
    ).toEqual({
      ok: true,
      text: 'The bath tap is loose.',
      seconds: 12,
      model: 'fake-transcriber',
      durationMs: 0,
    });
    expect(fake.heard).toEqual([{ bytes: Buffer.from([1, 2]), mime: 'audio/ogg', keyterms: ['artex'] }]);
  });

  it('comes back with the reason when no route is configured, so the desk asks for it typed', async () => {
    const transcribe = voiceNotesThroughTheLayer(modelLayer({ text: new FakeModelClient({}) }));
    expect(await transcribe({ bytes: Uint8Array.from([1]), mime: 'audio/ogg' })).toEqual({
      ok: false,
      reason: 'no transcription route is configured',
    });
  });

  it('meters a transcription as a call on the turn, priced by the seconds of audio', () => {
    const record = recordFromTranscription('nova-3', 90, 1200);
    expect(record).toMatchObject({ role: 'transcribe', model: 'nova-3', audioSeconds: 90, durationMs: 1200 });
    expect(record.costPence).toBeCloseTo(1.5 * DEEPGRAM_USD_PER_MINUTE * USD_TO_GBP * 100, 9);
  });
});
