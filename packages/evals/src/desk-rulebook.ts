/**
 * The desk rulebook (docs/desk-rulebook.md): the rules in force by stage of a chat, and the answers
 * in the rulings record it marks overtaken. The desk journeys cite its rules; this reads them so a
 * citation of a rule it does not hold, or of an overtaken answer, can fail.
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

export interface DeskRule {
  id: string;
  /** The status column: signed, new, conflict X1, signed, not built, and so on. */
  status: string;
}

export interface DeskRulebook {
  rules: DeskRule[];
  /** The answers the rulebook marks overtaken where they stand in the record. */
  overtaken: number[];
}

const RULE_ROW = /^\|\s*([A-Z]\d+)\s*\|.*\|\s*([^|]+?)\s*\|\s*$/gm;
const OVERTAKEN = /^- \*\*Overtaken\*\*[^:]*:\s*([\d,\s]+)\./m;

export function parseDeskRulebook(text: string): DeskRulebook {
  return {
    rules: [...text.matchAll(RULE_ROW)].map((m) => ({ id: m[1]!, status: m[2]! })),
    overtaken: (OVERTAKEN.exec(text)?.[1] ?? '')
      .split(',')
      .map((n) => Number(n.trim()))
      .filter((n) => Number.isInteger(n) && n > 0),
  };
}

export const readDeskRulebook = (file: string = DESK_RULEBOOK_FILE): DeskRulebook =>
  parseDeskRulebook(fs.readFileSync(file, 'utf8'));
