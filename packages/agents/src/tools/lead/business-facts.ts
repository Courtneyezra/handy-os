/**
 * The business facts file (`packages/agents/facts/business-facts.json`): the answers the lead agent
 * may give about the business itself, insurance, coverage, guarantees, hours and payment terms
 * (PRD.md requirement 10). Data in the repository, reviewed like code (docs/handover/README.md
 * rule 7). Only an answer marked `approved` is ever handed to the model; the wording is an open
 * question (PRD.md section 11), so every answer starts unapproved and the agent says Ben will
 * confirm. The eval set beside it (`business-facts.eval.json`) names the topic each customer
 * question belongs to, and `business-facts.test.ts` holds the file to it.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { FactAnswer } from './types';

export const FACT_TOPICS = [
  'insurance',
  'coverage',
  'guarantee',
  'hours',
  'payment',
  'deposit_refund',
  'materials',
  'services',
] as const;
export type FactTopic = (typeof FACT_TOPICS)[number];

export const BusinessFactsFile = z.strictObject({
  version: z.literal(1),
  note: z.string().min(1),
  facts: z.array(
    z.strictObject({
      key: z.string().regex(/^[a-z][a-z0-9_]*$/),
      topic: z.enum(FACT_TOPICS),
      answer: z.string().trim().min(1).max(400),
      approved: z.boolean(),
    }),
  ),
});
export type BusinessFactsFile = z.infer<typeof BusinessFactsFile>;

export const BUSINESS_FACTS_PATH = new URL('../../../facts/business-facts.json', import.meta.url);

/** The repository's facts file, checked against its schema. */
export function loadBusinessFacts(path: URL | string = BUSINESS_FACTS_PATH): BusinessFactsFile {
  return BusinessFactsFile.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/** The approved answers on a topic: what `business_facts` hands the model. */
export function approvedFacts(file: BusinessFactsFile, topic: string): FactAnswer[] {
  return file.facts
    .filter((f) => f.approved && f.topic === topic)
    .map((f) => ({ key: f.key, answer: f.answer }));
}
