import { RecordedScope } from '@handy-os/contracts';
import { factFor, isReady, type CaseFile } from './case-file';

export const SCOPING_ASSESSMENT_KEY = 'scoping_assessment';

export function scopeFactIds(file: CaseFile): string[] {
  return file.facts
    .filter((f) => ['job_type', 'job_detail', 'location'].includes(f.key) || f.key.startsWith('media_'))
    .map((f) => f.id);
}

export function recordedScope(file: CaseFile): RecordedScope | null {
  const fact = factFor(file, SCOPING_ASSESSMENT_KEY);
  if (!fact) return null;
  try {
    const parsed = RecordedScope.safeParse(JSON.parse(fact.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function scopeCurrent(file: CaseFile): boolean {
  const record = recordedScope(file);
  return !!record && JSON.stringify(record.scopeFactIds) === JSON.stringify(scopeFactIds(file));
}

/** Both the turn path and the quiet clock require a defensible assessment before drafting. */
export function scopedReady(file: CaseFile): boolean {
  const assessment = recordedScope(file)?.assessment;
  return (
    isReady(file) &&
    scopeCurrent(file) &&
    assessment?.decision === 'ready_to_draft' &&
    assessment.unknowns.length === 0 &&
    assessment.lines.length > 0 &&
    assessment.lines.every(
      (line) => line.minutesLow !== null && line.minutesHigh !== null && line.confidence !== 'low',
    )
  );
}
