/**
 * A customer's voice note, transcribed through the model layer (ruling 206, "Deepgram, as built").
 * The channel layer holds the Deepgram adapter and the audio; the layer holds the route, so the call
 * is traced as the layer's `transcribe` and no call site names a provider (answer 194).
 */
import { DEEPGRAM_MODEL, type VoiceNoteTranscriber } from '@handy-os/comms';
import type { ModelLayerRoutes } from './layer';
import { audioExtFor, type ModelLayer } from './shape';

/** The layer's transcribe route, served by a channel-layer voice-note transcriber. */
export function transcribeRoute(
  transcriber: VoiceNoteTranscriber,
): NonNullable<ModelLayerRoutes['transcribe']> {
  return (call) => transcriber({ bytes: call.bytes, mime: call.mime, keyterms: call.keyterms ?? [] });
}

/** The intake's voice-note transcriber, asked of the layer in our own shape. */
export function voiceNotesThroughTheLayer(layer: Pick<ModelLayer, 'transcribe'>): VoiceNoteTranscriber {
  return async (audio) => {
    const result = await layer.transcribe({
      bytes: Buffer.from(audio.bytes),
      mime: audio.mime,
      filename: `voice-note${audioExtFor(audio.mime)}`,
      keyterms: audio.keyterms ?? [],
    });
    return result.ok
      ? {
          ok: true,
          text: result.text,
          seconds: result.seconds ?? 0,
          model: result.model ?? DEEPGRAM_MODEL,
          durationMs: result.durationMs ?? 0,
        }
      : result;
  };
}
