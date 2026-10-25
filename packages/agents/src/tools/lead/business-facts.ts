/**
 * The knowledge base as the agents read it (rulings 11, 168, 182, 267): the business's approved
 * answers about itself, written and signed on Ben's desk and kept by @handy-os/desk
 * (`knowledge-base.ts`). It replaced the business facts file this module once read: there is one
 * source, and only an approved entry, in its approved words, ever reaches a model. A draft never does.
 *
 * Every approved entry goes into the agent's instructions (`knowledgeBlock`), one block that stays
 * the same from turn to turn until an approval changes it, so it sits under the prompt cache. A reply
 * that states a business fact cites the entry it came from with a `[kb:<key>]` marker in the text;
 * `send_message` checks each cited key is an approved entry, and refuses a claim about the business
 * that cites none, then takes the markers out before anything is staged (`citationsIn`,
 * `withoutCitations`). The citation rides in the text rather than in a new tool field: the lead's
 * request is at the provider's compiled-grammar limit, so its tool schemas do not grow.
 *
 * `business_facts` still answers a topic from the same entries (`approvedFacts`), with the same
 * topics it always took. The eval set beside this module (`business-facts.eval.json`) names the
 * topic each customer question belongs to, and `tools.test.ts` holds the repository seed to it.
 */
import type { KbTopic } from '@handy-os/contracts';
import type { ApprovedKnowledge } from '@handy-os/desk';
import type { FactAnswer } from './types';

/** The topics `business_facts` takes. Its schema is the provider's, so this list does not grow. */
export const FACT_TOPICS = [
  'insurance',
  'coverage',
  'guarantee',
  'hours',
  'payment',
  'deposit_refund',
  'materials',
  'services',
] as const satisfies readonly KbTopic[];
export type FactTopic = (typeof FACT_TOPICS)[number];

/**
 * What the code itself settles, as an entry the agent may cite: everyday work in a home is ours, and
 * regulated or structural work is not. The same rule as the system prompt and `SERVICES_SCOPE`,
 * reviewed like code, so declining gas work never waits on Ben's desk.
 */
export const BUILT_IN_KNOWLEDGE: readonly ApprovedKnowledge[] = [
  {
    key: 'services_scope',
    topic: 'services',
    question: 'Is this work you do?',
    words:
      'Everyday handyman work in a home is ours. Gas work, electrical installation, asbestos and other regulated or structural work is not: it needs a registered engineer, electrician or specialist.',
  },
];

/** The entries an agent is shown: the approved ones, then the built-in, each key once. */
export function knowledgeOf(approved: readonly ApprovedKnowledge[]): ApprovedKnowledge[] {
  const keys = new Set(approved.map((e) => e.key));
  return [...approved, ...BUILT_IN_KNOWLEDGE.filter((e) => !keys.has(e.key))];
}

/**
 * The approved answers on a topic: what `business_facts` hands the model. The built-in scope is not
 * one: with no approved services entry the tool gives the scope rule itself (`SERVICES_SCOPE`).
 */
export function approvedFacts(entries: readonly ApprovedKnowledge[], topic: string): FactAnswer[] {
  return entries
    .filter((e) => e.topic === topic && !BUILT_IN_KNOWLEDGE.includes(e))
    .map((e) => ({ key: e.key, answer: e.words }));
}

/**
 * The knowledge base block of an agent's instructions. Stable for the same entries: ordered by key,
 * and nothing in it moves from turn to turn.
 */
export function knowledgeBlock(entries: readonly ApprovedKnowledge[]): string {
  const shown = [...knowledgeOf(entries)].sort((a, b) => a.key.localeCompare(b.key));
  return [
    'The knowledge base: the business’s approved answers about itself, the only source of a fact about the business (insurance, payment and the deposit, the area we cover, what we do and do not do, guarantees, how pricing works, booking). Say such a fact only as an entry below has it, in its words or close to them, in the "we" voice, and put the entry’s key in square brackets with kb: straight after the sentence that says it, written [kb:<key>] with the key from the list; the brackets are taken out before the customer sees the reply. A business question no entry answers: say you will check and come back to them, and flag_human with fact_not_approved; never guess.',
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
