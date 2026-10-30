/**
 * The escalation rule (WORK-PACKAGES.md WP1; PRD.md requirement 2): low confidence, a complaint,
 * safety or legal content, and an emergency go to Ben's queue before any reply beyond an
 * acknowledgement. An urgent job that is no emergency is answered as any other, and Ben is told on a
 * card that holds nothing (the captain, 26 Oct 2026; the worker's `classifyBurst`).
 * Pure: the route in, the reasons out, in that order. An empty list is a message the desk answers.
 */
import type { RouterEscalation, RouterIntent, UrgencyLevel } from '@handy-os/contracts';
import type { CaseBelts } from './belts';

export interface EscalationInput {
  intent: RouterIntent;
  urgency: UrgencyLevel;
  /** The reading was below the confidence floor and no belt decided it in code. */
  toHuman: boolean;
  belts: CaseBelts;
  angerAtUs?: boolean;
}

export function escalationsOf({
  intent,
  urgency,
  toHuman,
  belts,
  angerAtUs,
}: EscalationInput): RouterEscalation[] {
  const out: RouterEscalation[] = [];
  if (toHuman) out.push('low_confidence');
  if (intent === 'complaint' || angerAtUs) out.push('complaint');
  if (belts.safety) out.push('safety');
  if (belts.legal) out.push('legal');
  if (urgency === 'emergency') out.push('urgent');
  return out;
}
