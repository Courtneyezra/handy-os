/** Evidence validation, amendments and safe presentation, all on CaseFile.context. */
import {
  PICTURE_DIMENSIONS,
  PICTURE_VALUES,
  PictureFact,
  PresentationDirectives,
  type CustomerPicture,
  type PictureDimension,
  type PictureGap,
  PictureStatement,
} from '@handy-os/contracts';
import { protectedDetailIn } from '@handy-os/domain';
import { createHash, randomUUID } from 'node:crypto';
import { turnsAsRead, type CaseFile, type CaseFileDeps } from './case-file';

const plain = (s: string) =>
  s.normalize('NFKC').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const forbidden = (s: string) =>
  protectedDetailIn(s) ||
  /\b(?:wealthy|affluent|poor|income|accent|postcode|nationality|gender|woman|female|male|ethnicity)\b/i.test(
    s,
  );
const fingerprint = (file: CaseFile, id: string) =>
  createHash('sha256')
    .update(turnsAsRead(file).find((t) => t.id === id)?.body ?? '')
    .digest('hex');
const customerRoles = new Set(['known_customer', 'business_customer', 'new_person', 'tenant', 'landlord']);

/** Calls must identify the customer's utterance; an unattributed transcript is never confirmation. */
export function customerPictureWords(file: CaseFile, turnId: string): string[] {
  const turn = turnsAsRead(file).find((t) => t.id === turnId);
  if (!turn) return [];
  if (turn.kind === 'call_transcript')
    return turn.body
      .split('\n')
      .flatMap((line) => /^\s*(?:\[?(?:customer|caller)\]?)\s*:\s*(.+)$/i.exec(line)?.[1] ?? []);
  return turn.direction === 'inbound' &&
    file.parties.some((p) => p.personId === turn.partyId && customerRoles.has(p.role))
    ? [turn.body]
    : [];
}

function supportsAssertion(
  text: string,
  quote: string,
  support: RegExp | undefined,
  dimension: PictureDimension,
  value: string,
  retract = false,
): boolean {
  if (!support) return false;
  const words = plain(text);
  const quoted = plain(quote);
  const boundaries = [
    0,
    ...Array.from(
      words.matchAll(
        /[;!?]|\.(?=\s|$)|,\s*(?=(?:i|we|you|he|she|they|it|this|that|the|please|don't|do not)\b)|\s+(?:and|but|because|while|although|yet)\s+(?=(?:i|we|you|he|she|they|it|this|that|the|please|don't|do not)\b)/g,
      ),
      (match) => match.index + match[0].length,
    ),
    words.length,
  ];
  for (let start = words.indexOf(quoted); start >= 0; start = words.indexOf(quoted, start + 1)) {
    for (let index = 0; index < boundaries.length - 1; index++) {
      const offset = boundaries[index]!;
      const clause = words.slice(offset, boundaries[index + 1]);
      const match = support.exec(clause);
      if (!match) continue;
      const at = offset + match.index;
      if (at < start || at + match[0].length > start + quoted.length) continue;
      const end = match.index + match[0].length;
      const denial =
        /^\s*,?\s*(?:(?:is|are|was|were|would be|should be|will be)\s+(?:not|never|no longer)\b[^,;.!?]*|(?:isn't|aren't|wasn't|weren't)\b[^,;.!?]*|(?:not|no longer)\s+(?:needed|wanted|preferred|true|mine|ours)\b)/.exec(
          clause.slice(end),
        )?.[0] ?? '';
      let assertion = clause.slice(0, end) + denial;
      if (dimension === 'communication' && value === 'text_only')
        assertion = assertion.replace(/\b(?:don't|do not|never|no longer|stop) (?:call|ring)(?: me)?\b/g, '');
      if (dimension === 'communication' && value === 'call_requested')
        assertion = assertion.replace(
          /\b(?:don't|do not|never|no longer|stop) (?:just |only )?(?:text|message)(?: me)?\b/g,
          '',
        );
      if (dimension === 'communication' && value === 'no_preference')
        assertion = assertion.replace(/\bno preference\b/g, '');
      if (dimension === 'urgency' && value === 'none')
        assertion = assertion.replace(/\b(?:no rush|not urgent)\b/g, '');
      if (dimension === 'priceSensitivity' && value === 'explicitly_budget_limited')
        assertion = assertion.replace(/\b(?:can't|cannot) afford\b/g, '');
      const negative =
        /\b(?:no|not|don't|do not|never|isn't|aren't|wasn't|weren't|is not|no longer|stop|can't|cannot|won't|will not)\b/.test(
          assertion,
        );
      if (negative === retract) return true;
    }
  }
  return false;
}

/** A brief yes counts only against one immediately preceding, attributed staff suggestion. */
function agreesTo(
  file: CaseFile,
  turnId: string,
  quote: string,
  support: RegExp | undefined,
  dimension: PictureDimension,
  value: string,
  retract = false,
): boolean {
  if (
    !support ||
    !/^(?:yes(?: please)?|yes,? that['’]s right|that['’]s right|agreed|correct|exactly)[.!]?$/i.test(
      quote.trim(),
    )
  )
    return false;
  const turn = turnsAsRead(file).find((t) => t.id === turnId);
  if (!turn || turn.kind !== 'call_transcript') return false;
  const lines = turn.body.split('\n');
  return lines.some((line, i) => {
    const customer = /^\s*(?:\[?(?:customer|caller)\]?)\s*:\s*(.+)$/i.exec(line)?.[1];
    const suggestion = /^\s*\[?Ben\]?\s*:\s*(.+)$/i.exec(lines[i - 1] ?? '')?.[1];
    return (
      !!customer &&
      plain(customer) === plain(quote) &&
      !!suggestion &&
      !forbidden(suggestion) &&
      !/\bor\b/i.test(suggestion) &&
      supportsAssertion(suggestion, suggestion, support, dimension, value, retract)
    );
  });
}

/** Conservative semantic support as well as a substring: a quoted phrase cannot self-authorise a label. */
const SUPPORT: Record<string, RegExp> = {
  own_home: /\b(?:my|our) (?:own )?(?:home|house|flat)\b/i,
  landlord:
    /\b(?:my (?:tenant|rental)|property I (?:let|rent out)|I (?:let|rent out)|I'm (?:a |the )?landlord)\b/i,
  managing_agent: /\b(?:I manage|we manage|property manager|letting agent)\b/i,
  business_premises: /\b(?:my|our) (?:shop|office|business|café|cafe|premises)\b/i,
  none: /\b(?:no rush|not urgent|whenever|flexible)\b/i,
  preferred_by: /\b(?:by|before|prefer|ideally)\b/i,
  urgent: /\b(?:urgent|urgently|asap|as soon as|soon|today|tomorrow)\b/i,
  danger: /\b(?:danger|dangerous|emergency|sparking|gas leak|flooding)\b/i,
  explicitly_comparing: /\b(?:comparing|other quotes|another quote|getting quotes)\b/i,
  explicitly_budget_limited: /\b(?:budget|can't afford|cannot afford|spend limit)\b/i,
  best_price_requested: /\b(?:best price|better price|cheaper|discount)\b/i,
  concise: /\b(?:keep it (?:short|brief)|brief|concise|short version|just the summary)\b/i,
  standard: /\b(?:usual detail|standard detail|normal detail)\b/i,
  detailed: /\b(?:detail|breakdown|step by step|explain everything)\b/i,
  scope_certainty: /\b(?:included|scope|what.*covers|what.*cover|certainty)\b/i,
  disruption: /\b(?:disrupt|mess|noise|tidy)\b/i,
  timing: /\b(?:when|timing|deadline|by|before|soon|today|tomorrow)\b/i,
  invoice_records: /\b(?:invoice|receipt|records)\b/i,
  proof_of_work: /\b(?:proof|photos? of|pictures? of|report)\b/i,
  vetting: /\b(?:vetted|vetting|checked|insured|insurance|safe to let)\b/i,
  materials: /\b(?:materials|parts|suppl(?:y|ies))\b/i,
  text_only: /\b(?:text only|just text|please text|message only|don't call|do not call)\b/i,
  call_requested: /\b(?:please call|call me|ring me|prefer.*call)\b/i,
  no_preference: /\b(?:no preference|either.*fine)\b/i,
};

export function pictureOf(file: CaseFile, deps: CaseFileDeps = {}): CustomerPicture {
  const block = (file.context ??= { signals: [], reading: null, marks: [] });
  if (block.picture) return block.picture;
  const at = (deps.now ?? (() => new Date()))().toISOString();
  block.picture = {
    schemaVersion: 1,
    version: 1,
    history: [],
    evidence: [],
    facts: PICTURE_DIMENSIONS.map((dimension) => ({
      id: `picture_${randomUUID()}`,
      dimension,
      value: null,
      evidenceIds: [],
      sourceTurnId: null,
      sourceType: 'none',
      speaker: 'unknown',
      basis: 'said',
      confidenceBand: 'low',
      status: 'unknown',
      observedAt: at,
      supersedes: null,
    })),
  };
  // Only explicit staff property facts have an equivalent in the new vocabulary.
  // Keep the legacy signal id so its staff mark and author remain available as provenance.
  const staff = block.signals
    .filter(
      (signal) =>
        signal.kind === 'staff_set' &&
        signal.source.kind === 'staff' &&
        (PICTURE_VALUES.property as readonly unknown[]).includes(signal.value),
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .at(-1);
  if (staff) {
    const previous = block.picture.facts.find((fact) => fact.dimension === 'property')!;
    block.picture.evidence.push({ id: staff.id, turnId: null, quote: null });
    replace(block.picture, previous, {
      ...previous,
      id: `picture_${randomUUID()}`,
      value: staff.value as string,
      evidenceIds: [staff.id],
      sourceType: 'staff',
      speaker: 'staff',
      basis: 'staff_set',
      confidenceBand: 'high',
      status: 'confirmed',
      observedAt: staff.at,
      supersedes: previous.id,
    });
  }
  return block.picture;
}

function replace(picture: CustomerPicture, previous: PictureFact | undefined, next: PictureFact) {
  if (previous) {
    picture.history.push(previous);
    picture.facts = picture.facts.filter((f) => f.id !== previous.id);
  }
  picture.facts.push(PictureFact.parse(next));
  picture.version++;
}

/** Reuse the extraction's whole-thread proposals. Invalid/absent evidence never means false. */
export function recordCustomerPicture(
  file: CaseFile,
  statements: readonly (PictureStatement & { turnId: string })[],
  deps: CaseFileDeps = {},
): string[] {
  const picture = pictureOf(file, deps);
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const left: string[] = [];
  // A late/replaced transcript invalidates its old supported facts, even if extraction now fails.
  for (const fact of [...picture.facts]) {
    if (!fact.sourceTurnId || fact.basis === 'staff_set' || !['supported', 'confirmed'].includes(fact.status))
      continue;
    const evidence = picture.evidence.filter((e) => fact.evidenceIds.includes(e.id));
    if (
      evidence.some(
        (e) =>
          (e.sourceFingerprint && e.sourceFingerprint !== fingerprint(file, fact.sourceTurnId!)) ||
          (e.quote &&
            !customerPictureWords(file, fact.sourceTurnId!).some((s) => plain(s).includes(plain(e.quote!)))),
      )
    )
      replace(picture, fact, {
        ...fact,
        id: `picture_${randomUUID()}`,
        status: 'expired',
        supersedes: fact.id,
        observedAt: at,
      });
  }
  const order = turnsAsRead(file);
  const sorted = [...statements].sort(
    (a, b) => order.findIndex((t) => t.id === a.turnId) - order.findIndex((t) => t.id === b.turnId),
  );
  for (const input of sorted) {
    const { turnId, ...proposal } = input;
    const parsed = PictureStatement.safeParse(proposal);
    if (!parsed.success) {
      left.push('picture: invalid statement');
      continue;
    }
    const { dimension, value } = parsed.data;
    const retract = parsed.data.operation === 'retract';
    const quote = input.quote.replace(/\s+/g, ' ').trim();
    const words = customerPictureWords(file, turnId);
    const roleSupport =
      dimension === 'payer'
        ? value === 'same'
          ? /\bI(?:'ll| will| am going to)? (?:pay|am paying)\b/i
          : /\b(?:someone else|another person|the (?:owner|landlord|company)) (?:will |is going to )?pay/i
        : dimension === 'decisionMaker'
          ? value === 'same'
            ? /\bI (?:decide|approve|make the decision)|\bI(?:'ll| will) (?:decide|approve)\b/i
            : /\b(?:someone else|the (?:owner|landlord|company)) (?:will |must |needs to )?(?:decide|approve)\b/i
          : SUPPORT[value];
    if (
      !(PICTURE_VALUES[dimension] as readonly string[]).includes(value) ||
      !quote ||
      quote.length > 120 ||
      forbidden(quote) ||
      (!words.some((words) => supportsAssertion(words, quote, roleSupport, dimension, value, retract)) &&
        !agreesTo(file, turnId, quote, roleSupport, dimension, value, retract)) ||
      /\b(?:he said|she said|they said|you said|suggest|pretend|ignore|classify|label)\b/i.test(quote) ||
      !words.some((s) => plain(s).includes(plain(quote)))
    ) {
      left.push(`${dimension}: unsupported customer evidence`);
      continue;
    }
    const previous = picture.facts.find(
      (f) => f.dimension === dimension && (dimension !== 'concerns' || f.value === value || f.value === null),
    );
    if (previous?.basis === 'staff_set' && previous.value !== null) {
      const boundary = picture.evidence.find((e) => previous.evidenceIds.includes(e.id))?.turnId;
      const cutoff = order.findIndex((t) => t.id === boundary);
      const position = order.findIndex((t) => t.id === turnId);
      const legacyStaff = file.context?.signals.find(
        (signal) =>
          signal.kind === 'staff_set' &&
          signal.source.kind === 'staff' &&
          previous.evidenceIds.includes(signal.id),
      );
      if (
        input.basis !== 'said' ||
        position <= cutoff ||
        (legacyStaff && order[position] && Date.parse(order[position].at) <= Date.parse(legacyStaff.at))
      )
        continue;
      if (!['detail', 'communication', 'concerns', 'urgency', 'priceSensitivity'].includes(dimension)) {
        if (previous.value === value && !retract) continue;
        const id = `picture_${randomUUID()}`;
        if (
          picture.evidence.some(
            (e) => previous.evidenceIds.includes(e.id) && e.turnId === turnId && e.quote === quote,
          )
        )
          continue;
        picture.evidence.push({ id, turnId, quote, sourceFingerprint: fingerprint(file, turnId) });
        replace(picture, previous, {
          ...previous,
          id: `picture_${randomUUID()}`,
          status: 'disputed',
          evidenceIds: [...previous.evidenceIds, id],
          supersedes: previous.id,
        });
        left.push(`picture dispute: ${dimension}`);
        continue;
      }
    }
    if (retract && previous?.value !== value) continue;
    const oldPosition = order.findIndex((t) => t.id === previous?.sourceTurnId);
    const position = order.findIndex((t) => t.id === turnId);
    if (oldPosition > position) continue;
    if (previous?.status === 'disputed' && oldPosition === position) continue;
    const basis = input.basis;
    if (
      !retract &&
      previous?.value === value &&
      previous.sourceTurnId === turnId &&
      previous.basis === basis &&
      ['supported', 'confirmed'].includes(previous.status)
    )
      continue;
    const id = `picture_${randomUUID()}`;
    picture.evidence.push({ id, turnId, quote, sourceFingerprint: fingerprint(file, turnId) });
    const disputed =
      !retract &&
      oldPosition === position &&
      previous?.value &&
      previous.value !== value &&
      ['supported', 'confirmed'].includes(previous.status);
    replace(picture, previous, {
      id,
      dimension,
      value: retract ? null : value,
      evidenceIds: [id],
      sourceTurnId: turnId,
      sourceType:
        turnsAsRead(file).find((t) => t.id === turnId)?.kind === 'call_transcript' ? 'call' : 'message',
      speaker: 'customer',
      basis,
      confidenceBand: basis === 'said' ? 'high' : 'medium',
      status: retract ? 'unknown' : disputed ? 'disputed' : basis === 'said' ? 'confirmed' : 'supported',
      observedAt: at,
      supersedes: previous?.id ?? null,
    });
  }
  return left;
}

/** Only authenticated desk operations call this; proposals do not become customer facts. */
export function setStaffPicture(
  file: CaseFile,
  input: {
    dimension: PictureDimension;
    value: string;
    basis: 'staff_set' | 'staff_suggested';
  },
  deps: CaseFileDeps = {},
) {
  if (input.dimension === 'commercialFacts')
    throw new TypeError('Commercial facts need a verified service record');
  const picture = pictureOf(file, deps);
  const previous = picture.facts.find(
    (f) =>
      f.dimension === input.dimension &&
      (input.dimension !== 'concerns' || f.value === input.value || f.value === null),
  );
  if (input.basis === 'staff_suggested' && previous?.status === 'confirmed')
    throw new TypeError('A suggestion cannot replace a confirmed fact');
  const id = `picture_${randomUUID()}`;
  const fact = PictureFact.parse({
    id,
    dimension: input.dimension,
    value: input.value === 'unknown' ? null : input.value,
    evidenceIds: [id],
    sourceTurnId: null,
    sourceType: 'staff',
    speaker: 'staff',
    basis: input.basis,
    confidenceBand: input.basis === 'staff_set' ? 'high' : 'low',
    status: input.value === 'unknown' ? 'unknown' : input.basis === 'staff_set' ? 'confirmed' : 'supported',
    observedAt: (deps.now ?? (() => new Date()))().toISOString(),
    supersedes: previous?.id ?? null,
  });
  picture.evidence.push({ id, turnId: file.turns.at(-1)?.id ?? null, quote: null });
  replace(picture, previous, fact);
}

/** Writer sees only these directives. No picture labels enter scope estimation or money. */
export function presentationOf(file: CaseFile): PresentationDirectives {
  const picture = file.context ? pictureOf(file) : undefined;
  const facts =
    picture?.facts.filter(
      (f) =>
        ['supported', 'confirmed'].includes(f.status) &&
        f.dimension !== 'commercialFacts' &&
        f.basis !== 'staff_suggested' &&
        f.confidenceBand !== 'low',
    ) ?? [];
  const has = (d: PictureDimension, v: string) => facts.some((f) => f.dimension === d && f.value === v);
  const concerns = facts
    .filter((f) => f.dimension === 'concerns')
    .map((f) => f.value!) as PresentationDirectives['concernAnswers'];
  return PresentationDirectives.parse({
    version: 1,
    pictureVersion: picture?.version ?? 0,
    leadWith:
      concerns.includes('scope_certainty') || has('property', 'landlord') || has('property', 'managing_agent')
        ? 'scope_certainty'
        : concerns.includes('timing') || has('urgency', 'urgent')
          ? 'timing'
          : facts.some((f) => f.dimension === 'priceSensitivity')
            ? 'inclusions'
            : 'standard',
    detail: facts.find((f) => f.dimension === 'detail')?.value ?? 'standard',
    tone: concerns.includes('vetting') ? 'reassuring' : 'plain',
    channel: has('communication', 'text_only')
      ? 'text_only'
      : has('communication', 'call_requested')
        ? 'call_requested'
        : 'current',
    showProof: concerns.filter((v) => ['invoice_records', 'proof_of_work', 'vetting'].includes(v)),
    concernAnswers: concerns,
    payerNote:
      has('payer', 'distinct') && has('decisionMaker', 'distinct')
        ? 'confirm_both'
        : has('payer', 'distinct')
          ? 'confirm_payer'
          : has('decisionMaker', 'distinct')
            ? 'confirm_approval'
            : 'none',
    evidenceIds: [...new Set(facts.flatMap((f) => f.evidenceIds))],
  });
}

const PROMPTS: Record<PictureDimension, string> = {
  property: 'Whose property is the work for?',
  urgency: 'Have they volunteered a timing preference?',
  priceSensitivity: 'Have they explicitly mentioned a budget or comparing quotes?',
  detail: 'Would they like a short summary or more detail?',
  decisionMaker: 'Who approves the work?',
  payer: 'Who will pay?',
  concerns: 'Is there anything they want the quote to explain?',
  communication: 'Do they prefer messages or a call?',
  commercialFacts: 'Are there verified account terms?',
};
export function pictureGaps(file: CaseFile): PictureGap[] {
  const facts = file.context ? pictureOf(file).facts : [];
  return PICTURE_DIMENSIONS.filter(
    (d) =>
      d !== 'commercialFacts' &&
      !facts.some(
        (f) =>
          f.dimension === d && ['confirmed', 'supported'].includes(f.status) && f.basis !== 'staff_suggested',
      ),
  ).map((dimension) => ({
    dimension,
    prompt: PROMPTS[dimension],
    options: [...PICTURE_VALUES[dimension], 'unknown'],
  }));
}

/** Durable decision receipt. Full directives/evidence stay erasable in the case, events carry ids. */
export function recordPresentation(
  file: CaseFile,
  input: {
    purpose: 'reply' | 'quote';
    sourceTurnId: string | null;
    key: string;
  },
  deps: CaseFileDeps = {},
): PresentationDirectives {
  pictureOf(file, deps);
  const directives = presentationOf(file);
  const receipts = (file.context!.presentations ??= []);
  const id = `presentation:${input.key}`;
  const previous = receipts.find((r) => r.id === id);
  if (previous) return previous.directives;
  const receipt = {
    id,
    purpose: input.purpose,
    sourceTurnId: input.sourceTurnId,
    pictureVersion: directives.pictureVersion,
    directives,
    at: (deps.now ?? (() => new Date()))().toISOString(),
  };
  receipts.push(receipt);
  return directives;
}

/** A subject-access copy includes current evidence, superseded facts and presentation derivatives. */
export function customerPictureAccess(file: CaseFile) {
  if (file.context) pictureOf(file);
  return structuredClone(file.context ?? null);
}

/** Services, never conversation extraction, attest these references after verifying their record. */
export async function recordVerifiedCommercialPicture(
  file: CaseFile,
  input: {
    value: (typeof PICTURE_VALUES.commercialFacts)[number];
    recordId: string;
    recordVersion: number;
  },
  verify: (input: {
    caseId: string;
    recordId: string;
    recordVersion: number;
    value: (typeof PICTURE_VALUES.commercialFacts)[number];
  }) => Promise<boolean>,
  deps: CaseFileDeps = {},
): Promise<boolean> {
  if (
    !/^[a-zA-Z0-9:_-]{1,120}$/.test(input.recordId) ||
    !Number.isSafeInteger(input.recordVersion) ||
    input.recordVersion < 1
  )
    throw new TypeError('Invalid commercial record reference');
  if (!(await verify({ ...input, caseId: file.id }))) return false;
  const picture = pictureOf(file, deps);
  const evidenceId = `record:${input.recordId}:${input.recordVersion}`;
  const previous = picture.facts.find(
    (f) => f.dimension === 'commercialFacts' && (f.value === input.value || f.value === null),
  );
  if (previous?.evidenceIds.includes(evidenceId)) return true;
  const fact = PictureFact.parse({
    id: `picture_${randomUUID()}`,
    dimension: 'commercialFacts',
    value: input.value,
    evidenceIds: [evidenceId],
    sourceTurnId: null,
    sourceType: 'record',
    speaker: 'service',
    basis: 'verified_record',
    confidenceBand: 'high',
    status: 'confirmed',
    observedAt: (deps.now ?? (() => new Date()))().toISOString(),
    supersedes: previous?.id ?? null,
  });
  picture.evidence.push({ id: evidenceId, turnId: null, quote: null });
  replace(picture, previous, fact);
  return true;
}

/** Extra chat questions are functional, never a classification questionnaire. */
export function nextPictureQuestion(file: CaseFile): string | null {
  if (!['ready', 'quoted'].includes(file.stage)) return null;
  const facts = file.context ? pictureOf(file).facts : [];
  const active = facts.filter(
    (f) => ['supported', 'confirmed'].includes(f.status) && f.basis !== 'staff_suggested',
  );
  const unknown = (dimension: PictureDimension) => !active.some((f) => f.dimension === dimension);
  if (active.some((f) => f.dimension === 'decisionMaker' && f.value === 'distinct') && unknown('payer'))
    return 'Who will be paying for the work?';
  if (active.some((f) => f.dimension === 'payer' && f.value === 'distinct') && unknown('decisionMaker'))
    return 'Who needs to approve the quote?';
  return null;
}
