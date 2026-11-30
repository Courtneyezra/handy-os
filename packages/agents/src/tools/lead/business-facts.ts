/**
 * The knowledge base as the agents read it (rulings 11, 168, 182, 267): the business's approved
 * answers about itself, written and signed on Ben's desk and kept by @handy-os/desk
 * (`knowledge-base.ts`). It replaced the business facts file this module once read: there is one
 * source, and only an approved entry, in its approved words, ever reaches a model. A draft never does.
 *
 * The instruction and send-acceptance contract is documented in packages/agents/README.md,
 * “The knowledge base”. Citation markers stay in the text rather than a new tool field because
 * the lead's request is at the provider's compiled-grammar limit.
 *
 * `business_facts` still answers a topic from the same entries (`approvedFacts`). The eval set
 * beside this module (`business-facts.eval.json`) names the topic each customer question belongs to,
 * and `tools.test.ts` holds the repository seed to it.
 */
import type { KbTopic } from '@handy-os/contracts';
import type { ApprovedKnowledge } from '@handy-os/desk';
import type { FactAnswer } from './types';

/**
 * The topics `business_facts` takes. The list is part of the lead's strict tool schema, which has a
 * grammar limit (`grammar-budget.test.ts`).
 */
export const FACT_TOPICS = [
  'insurance',
  'coverage',
  'guarantee',
  'hours',
  'payment',
  'deposit_refund',
  'materials',
  'services',
  'pricing',
] as const satisfies readonly KbTopic[];
export type FactTopic = (typeof FACT_TOPICS)[number];

export function approvedFacts(entries: readonly ApprovedKnowledge[], topic: string): FactAnswer[] {
  return entries.filter((e) => e.topic === topic).map((e) => ({ key: e.key, answer: e.words }));
}

/**
 * The knowledge base block of an agent's instructions. Stable for the same entries: ordered by key,
 * resolved words determine its content, including changes to token values.
 */
export function knowledgeBlock(entries: readonly ApprovedKnowledge[]): string {
  const shown = [...entries].sort((a, b) => a.key.localeCompare(b.key));
  return [
    'The knowledge base: the business’s approved answers about itself, the only source of a fact about the business (insurance, payment and the deposit, the area we cover, what we do and do not do, guarantees, how pricing works, booking). Say such a fact only as an entry below has it, in its approved words verbatim, in the "we" voice, and put the entry’s key in square brackets with kb: straight after the sentence that says it, written [kb:<key>] with the key from the list; the brackets are taken out before the customer sees the reply. A business question no entry answers: say honestly that we don’t have that detail to hand, never promise to come back, carry on, and flag_human with fact_not_approved, which puts it on Ben’s knowledge-gaps list; never guess.',
    ...shown.map((e) => `[kb:${e.key}] ${e.question} ${e.words}`),
  ].join('\n');
}

const RE_CITATION = /\s*\[kb:([a-z][a-z0-9_]{0,47})\]/gi;

/** The keys a reply cites, each once, in order. */
export function citationsIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(RE_CITATION), (m) => m[1]!.toLowerCase()))];
}

/** The reply as the customer reads it: every citation taken out, and the space it left. */
export function withoutCitations(text: string): string {
  return text
    .replace(RE_CITATION, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * The knowledge base as a reference for an agent whose words are not sent by `send_message` (the
 * quote agent's explanation): the approved entries only, to stay consistent with, and nothing to cite.
 */
export function knowledgeReference(entries: readonly ApprovedKnowledge[]): string {
  const shown = [...entries].sort((a, b) => a.key.localeCompare(b.key));
  return [
    'What the business says of itself, approved: where your words touch the business (what the price includes, materials, guarantees), stay consistent with these and never add to them.',
    ...shown.map((e) => `- ${e.question} ${e.words}`),
  ].join('\n');
}
