/** Individual customer requests. Identity comes from the source turn and ask ordinal, never words. */
import { recordFact, type CaseFile, type Intent, type Turn } from './case-file';

export interface CustomerRequest {
  id: string;
  turnId: string;
  sourceTurnIds: string[];
  supersededByTurnId?: string;
  ordinal: number;
  intent: Intent;
  words: string;
  outcome: 'unresolved' | 'answered' | 'clarification' | 'action' | 'human' | 'superseded';
  evidenceId: string | null;
}

export function registerRequests(
  file: CaseFile,
  turn: Turn,
  asks: readonly { intent: Intent; asked: string }[],
): CustomerRequest[] {
  const records = (file.requests ??= []);
  return asks.map((ask, ordinal) => {
    const id = `request:${turn.id}:${ordinal}`;
    const previous = records.find((request) => request.id === id);
    if (previous) return previous;
    const request: CustomerRequest = {
      id,
      turnId: turn.id,
      sourceTurnIds: turn.burst ?? [turn.id],
      ordinal,
      intent: ask.intent,
      words: ask.asked,
      outcome: 'unresolved',
      evidenceId: null,
    };
    records.push(request);
    return request;
  });
}

/** Narrow explicit preferences; ambiguous language remains the specialist's sourced reading. */
export function explicitTextPreference(text: string): boolean {
  return /\b(?:don['’]?t|do not|never|please\s+no)\s+(?:call|ring|phone)(?:\s+me)?\b|\bno\s+(?:phone\s+)?calls\b|\b(?:text|messages?|whats\s?app)\s+only\b|\b(?:prefer|rather)\s+(?:to\s+)?(?:text|messages?|whats\s?app)\b/i.test(
    text,
  );
}

export function applyCommunicationPreference(file: CaseFile, turn: Turn): void {
  if (!explicitTextPreference(turn.body)) return;
  const sourceTurn = turn.burst
    ? (file.turns.findLast(
        (candidate) => turn.burst!.includes(candidate.id) && explicitTextPreference(candidate.body),
      ) ?? turn)
    : turn;
  const party = file.parties.find((candidate) => candidate.personId === turn.partyId);
  if (!party || party.role === 'internal') return;
  party.prefersText = true;
  if (
    file.facts.some(
      (fact) =>
        fact.key === 'prefers_text' && fact.source.kind === 'thread' && fact.source.turnId === sourceTurn.id,
    )
  )
    return;
  recordFact(file, {
    key: 'prefers_text',
    value: 'true',
    source: { kind: 'thread', turnId: sourceTurn.id },
    by: 'desk',
  });
}

/** Explicit amendment language is held even when model extraction misses the changed task. */
export function changesQuotedScope(text: string): boolean {
  return /(?:^|[.!;\n])\s*(?:please\s+)?(?:remove|withdraw|cancel|drop|replace|change|update|revise)\b[^.?!\n]{0,100}\b(?:quote|work|job|fitting|repair|blinds?|tap|scope)\b/i.test(
    text,
  );
}

export function restrictedScopeReview(text: string): 'explicit' | 'uncertain' | null {
  if (changesQuotedScope(text)) return 'explicit';
  const statements = text.split(/(?<=[.?!;])|\n/);
  return statements.some((part) =>
    /^\s*not\b|,\s*not\b|\bnot\b.+\bbut\b|\b(?:actually|instead|correction|incorrect(?:ly)?|wrong)\b/i.test(
      part,
    ),
  )
    ? 'uncertain'
    : null;
}

export function supersedePricedScopeRequests(file: CaseFile, turn: Turn): void {
  for (const request of file.requests ?? []) {
    if (request.turnId !== turn.id && request.intent === 'quote_request' && request.outcome === 'action')
      request.supersededByTurnId = turn.id;
  }
}
