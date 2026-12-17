/**
 * The desk rulebook (docs/desk-rulebook.md): the rules in force by stage of a chat. The journeys
 * cite its rules; this reads their ids so a citation of a rule it does not hold can fail.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DESK_RULEBOOK_FILE = fileURLToPath(new URL('../../../docs/desk-rulebook.md', import.meta.url));

/**
 * The fifteen desk-chat journeys the captain signed (decision Q6, 5 Oct 2026): the customer's chat
 * with the desk from first message to booked. The later journeys (the Feed, customer picks, the
 * make-safe visit, the landlord's own chat) are played on their own doors.
 */
export const DESK_JOURNEY_IDS = [
  'booked-job-questions',
  'call-first',
  'complaint',
  'date-change',
  'emergency-any-hour',
  'goes-quiet-then-returns',
  'knowledge-base-question',
  'landlord-several-properties',
  'old-stop-new-enquiry',
  'price-haggle',
  'quote-revision',
  'quote-to-booking',
  'returning-customer',
  'stop-and-opt-out',
  'web-form-lead',
] as const;

/** The rule ids of the rulebook's numbered sections, before its table of open conflicts and code locations. */
const RULE_ROW = /^\|\s*([A-Z]\d+)\s*\|/gm;

export function parseDeskRulebook(text: string): string[] {
  const rules = text.slice(0, text.indexOf('## Open conflicts'));
  return [...new Set([...rules.matchAll(RULE_ROW)].map((m) => m[1]!))];
}

export const readDeskRulebook = (file: string = DESK_RULEBOOK_FILE): string[] =>
  parseDeskRulebook(fs.readFileSync(file, 'utf8'));
