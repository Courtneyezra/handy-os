/**
 * The gate the lead agent's `transition` to `ready` asks, until WP4's gate function over the
 * category taxonomy lands in @handy-os/domain (docs/handover/WORK-PACKAGES.md WP4). It holds the
 * desk's own readiness rule, the job and where it is, at the confidence a brief field must reach:
 * the narrowest rule that is already the product's, so WP4 tightens it per category and nothing
 * here decides a category's required fields. WP4 replaces `ports.gate` where it is wired.
 */
import type { LeadBrief } from '../tools/lead/types';

/** The confidence a field must reach to count, until the taxonomy sets one per field. */
export const SEAM_MIN_CONFIDENCE = 0.7;

const has = (brief: LeadBrief, ...keys: string[]) =>
  keys.some((key) => {
    const f = brief.fields[key];
    return !!f && f.confidence >= SEAM_MIN_CONFIDENCE && String(f.value).trim() !== '';
  });

export function seamGate(brief: LeadBrief): { pass: boolean; missing: string[] } {
  const missing = [
    ...(has(brief, 'job_type') || brief.category ? [] : ['job_type']),
    ...(has(brief, 'postcode', 'location') ? [] : ['postcode']),
  ];
  return { pass: missing.length === 0, missing };
}
