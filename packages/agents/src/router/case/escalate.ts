/**
 * The escalation rule (WORK-PACKAGES.md WP1; PRD.md requirement 2): low confidence, a complaint,
 * safety or legal content, and urgency go to Ben's queue before any reply beyond an acknowledgement.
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
}

export function escalationsOf({ intent, urgency, toHuman, belts }: EscalationInput): RouterEscalation[] {
  const out: RouterEscalation[] = [];
  if (toHuman) out.push('low_confidence');
  if (intent === 'complaint') out.push('complaint');
  if (belts.safety) out.push('safety');
  if (belts.legal) out.push('legal');
  if (urgency !== 'none') out.push('urgent');
  return out;
}
