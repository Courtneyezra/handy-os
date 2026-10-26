import { transcriptionCostPence } from '@handy-os/domain';
import type { ModelCallRecord } from './case-file';

export function transcriptionCall(model: string, seconds: number, durationMs: number): ModelCallRecord {
  return {
    role: 'transcribe',
    model,
    effort: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costPence: transcriptionCostPence(seconds),
    audioSeconds: seconds,
    durationMs,
  };
}
