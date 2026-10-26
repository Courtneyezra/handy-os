export const USD_TO_GBP = 0.78;

/**
 * Deepgram Nova-3, pre-recorded and monolingual, with keyterm prompting: $0.0043 a minute plus $0.0013
 * for the keyterms, pay as you go. Read 26 Oct 2026 from published price summaries, not Deepgram's own
 * page; confirm there and change this one number if it differs. Billed by the second of audio.
 */
export const DEEPGRAM_USD_PER_MINUTE = 0.0043 + 0.0013;

/** A transcription's cost in fractional pence, from the seconds of audio it billed. */
export function transcriptionCostPence(seconds: number): number {
  return (Math.max(0, seconds) / 60) * DEEPGRAM_USD_PER_MINUTE * USD_TO_GBP * 100;
}
