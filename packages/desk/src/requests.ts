/** Individual customer requests. Identity comes from the source turn and ask ordinal, never words. */
import type { Channel } from '@handy-os/contracts';
import { recordFact, type CaseFile, type Intent, type Turn } from './case-file';

/** The words of a turn as the desk reads them. A new email's subject is part of what they wrote. */
export function turnWords(turn: { channel: Channel; subject?: string | null; body: string }): string {
  const subject = turn.channel === 'email' ? (turn.subject ?? '').trim() : '';
  return subject ? `${subject}\n\n${turn.body}`.trim() : turn.body;
}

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

export function applyCommunicationPreference(
  file: CaseFile,
  turn: Pick<Turn, 'id' | 'partyId' | 'burst'>,
  prefersText = true,
): void {
  const sourceTurn = turn.burst ? (file.turns.find((source) => source.id === turn.burst![0]) ?? turn) : turn;
  const party = file.parties.find((candidate) => candidate.personId === turn.partyId);
  if (!party || party.role === 'internal') return;
  party.prefersText = prefersText;
  if (
    file.facts.some(
      (fact) =>
        fact.key === 'prefers_text' && fact.source.kind === 'thread' && fact.source.turnId === sourceTurn.id,
    )
  )
    return;
  recordFact(file, {
    key: 'prefers_text',
    value: String(prefersText),
    source: {
      kind: 'thread',
      turnId: sourceTurn.id,
      ...(turn.burst ? { sourceTurnIds: [...turn.burst] } : {}),
    },
    by: 'desk',
  });
}

/** Compare only a sourced quantity contrast with the same quantity/noun phrase on a quoted line. */
function quotedQuantityChanged(text: string, lineTitles: readonly string[]): boolean {
  const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const quantity = `(?:[0-9]+|${numbers.join('|')})`;
  const normalized = (value: string) => {
    const word = numbers.indexOf(value.toLowerCase());
    return word < 0 ? Number(value) : word;
  };
  const contrast = new RegExp(
    `\\b(${quantity})\\s+([a-z]+(?:[ -][a-z]+)*?),\\s*not\\s+(${quantity})\\b`,
    'gi',
  );
  for (const match of text.matchAll(contrast)) {
    if (normalized(match[1]!) === normalized(match[3]!)) continue;
    const subject = match[2]!.replace(/[ -]+/g, '[ -]+');
    const quoted = new RegExp(`\\b(${quantity})\\s+${subject}\\b`, 'gi');
    if (
      lineTitles.some((title) =>
        [...title.matchAll(quoted)].some((old) => normalized(old[1]!) === normalized(match[3]!)),
      )
    )
      return true;
  }
  return false;
}

/** A customer's own contact field: a phone number, an email address, a name, contact details. */
const contactField =
  /\b(?:(?:phone|mobile|telephone|landline)\s+(?:number|no)|e-?mail\s+address|contact\s+(?:number|details?)|(?:my|our|the|a|new)\s+(?:(?:new|updated|correct|right|different|other|current|full|first|last|mobile|phone|telephone|contact)\s+)*(?:number|e-?mail|(?:sur)?name|phone|mobile)|(?:my|our)\s+details)\b/i;

/** Work evidence beyond the quote or job it is on: what a contact-only clause never mentions. */
const workEvidence = /\b(?:work|scope|blinds?|tap|wall|plaster|tiles?|tiled|fixing|surface|measurements?)\b/i;

/**
 * A clause that changes only who the customer is or how to reach them, though it names the quote:
 * "Please update the quote with my new phone number." Its sentence names no work, and the clause
 * withdraws nothing, so the quoted work is unchanged.
 */
function contactOnly(clause: string, sentence: string): boolean {
  return (
    contactField.test(clause) &&
    !workEvidence.test(sentence) &&
    !/\b(?:cancel|withdraw|remove|drop|replace)\b|\b(?:no\s+longer|don['’]t|do\s+not)\s+want\b/i.test(clause)
  );
}

export function restrictedScopeReview(
  text: string,
  quotedLineTitles: readonly string[] = [],
): 'explicit' | 'uncertain' | 'clarify' | null {
  const scopeEvidence =
    /\b(?:work|job|quote|scope|blinds?|tap|wall|plaster|tiles?|tiled|fixing|surface|measurements?)\b/i;
  const statements = text.split(/[.?!;\n]+/).flatMap((statement) => {
    const normalized = statement
      .trim()
      .replace(
        /(?:^|,\s*|\s+(?:and|but)\s+)(?:(?:actually|instead)[,:]?\s*)?(?:please\s+)?(?:do\s+not|don['’]t|never)\s+(?:cancel|withdraw|remove|drop|change|replace)\b[^,]*?(?=,\s*|\s+(?:and|but)\s+|$)/gi,
        ' ',
      );
    const clauses: string[] = [];
    let start = 0;
    for (const boundary of normalized.matchAll(
      /,(?!\s*not\b)\s*|\s+(?:and|but)\s+(?=(?:i|you|it|we|they|the|there|this|that|does|do|is|are|can|could|would|will|what|when|where|how|please|cancel|withdraw|remove|drop|replace|change|update|revise|actually|instead)\b)/gi,
    )) {
      const prefix = normalized.slice(start, boundary.index);
      if (/^(?:actually|instead)$/i.test(prefix.trim())) continue;
      if (
        /\bnot\s+[^,]+,?\s*$/i.test(prefix) &&
        scopeEvidence.test(prefix) &&
        /^(?:,\s*)?\s*but\b/i.test(normalized.slice(boundary.index))
      )
        continue;
      clauses.push(prefix);
      start = boundary.index + boundary[0].length;
    }
    clauses.push(normalized.slice(start));
    return clauses.filter((clause) => !contactOnly(clause, normalized));
  });
  for (const statement of statements) {
    const correctionCue = /^(?:actually|instead)\b/i.test(statement.trim());
    const part = statement
      .trim()
      .replace(/^(?:actually|instead)[,:]?\s*/i, '')
      .replace(/^[,\s]*(?:(?:and|but)\s+)?/i, '')
      .replace(
        /\b(?:(?:needs?|requires?)\s+(?:no|not\s+any)|(?:(?:do|does|did)\s+not|don['’]t|doesn['’]t|didn['’]t|never)\s+(?:need|require))\s+(?:(?:any|a|further|additional|more|new|other)\s+)*(?:changes?|corrections?|amendments?|revisions?)\b/gi,
        ' ',
      )
      .replace(
        /\b(?:not|never|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\s+(?:(?:actually|really|at\s+all)\s+)?(?:wrong|incorrect(?:ly)?)\b|\bno\s+(?:(?:further|additional|more|new|other)\s+)*(?:corrections?|errors?)\b/gi,
        ' ',
      );
    if (
      /^(?:please\s+)?(?:cancel|withdraw|remove|drop)\s+(?:(?:the|my|these|those)\s+)?(?:(?:both|either|other)\s+(?:(?:of\s+)?(?:the|my)\s+)?jobs?|jobs)\b/i.test(
        part,
      )
    )
      return 'clarify';
    if (
      /^(?:please\s+)?(?:remove|withdraw|cancel|drop|replace|change|update|revise)\s+(?:(?:all|of|the|this|my|quoted)\s+)*(?:everything|all\s+of\s+it|quote|work|job|fitting|repair|blinds?|tap|scope|items?|quantit(?:y|ies)|materials?)\b/i.test(
        part,
      ) ||
      /^(?:i\s+)?(?:no\s+longer\s+want|don['’]t\s+want|do\s+not\s+want)\s+(?:(?:any|all)\s+of\s+it|everything|(?:this|the)\s+(?:work|job|quote))\b/i.test(
        part,
      )
    )
      return 'explicit';
    const linkedContrast = /\bnot\s+(.+?)(?:,\s*|\s+)but\s+(.+)/i.exec(part);
    if (linkedContrast) {
      const subject = part.slice(0, linkedContrast.index).split(',').at(-1) ?? '';
      if (scopeEvidence.test(subject) || scopeEvidence.test(linkedContrast[1]!)) return 'uncertain';
    }
    const excludedValue = /,\s*not\s+(.+)/i.exec(part)?.[1];
    if (
      excludedValue &&
      scopeEvidence.test(part) &&
      (scopeEvidence.test(excludedValue) ||
        /^(?:\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\b/i.test(
          excludedValue,
        ))
    )
      return 'uncertain';
    const informational = /^(?:does|do|is|are|can|could|would|will|what|when|where|how)\b/i.test(part);
    if (quotedQuantityChanged(part, quotedLineTitles)) return 'uncertain';
    if (!informational && /^\s*not\b|,\s*not\b|\bnot\b.+\bbut\b/i.test(part) && scopeEvidence.test(part))
      return 'uncertain';
    if (
      !informational &&
      (/\b(?:correction|incorrect(?:ly)?|wrong|instead)\b/i.test(part) ||
        (correctionCue &&
          (/\b(?:needs?|requires?)\b/i.test(part) ||
            /\b(?:is|are|was|were)\s+(?:(?:a|an)\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|pair|tiled|plaster|tiles?|brick|timber|wood|concrete)\b/i.test(
              part,
            )))) &&
      scopeEvidence.test(part)
    )
      return 'uncertain';
  }
  return null;
}

export function supersedePricedScopeRequests(file: CaseFile, turn: Turn): void {
  for (const request of file.requests ?? []) {
    if (request.turnId !== turn.id && request.intent === 'quote_request' && request.outcome === 'action')
      request.supersededByTurnId = turn.id;
  }
}
