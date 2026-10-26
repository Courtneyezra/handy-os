/**
 * The reviewed knowledge base, as a lane reads it: a reader that lists the reviewed rows, and the
 * lookup that picks the candidates for a question. Only a reviewed row may be said to a customer, in
 * the words it was signed off in, so the body comes back verbatim.
 *
 * Where the rows live is not this package's business: the reader is handed in. The worker hands in
 * the knowledge base's approved entries (@handy-os/desk `approvedKnowledge`, through `kbReaderOf`),
 * the same entries the lead agent reads; a desk handed none holds nothing, so a lookup finds nothing,
 * and finding nothing is an answer.
 *
 * Lifted from handyservices-app `server/comms-v2/service/service-tools.ts` (`kb_lookup`) and
 * `desk/scoping-tools.ts` (`KbReader`).
 */
import { contentWords, type ApprovedKnowledge } from '@handy-os/desk';

/** The reviewed rows, each with the words it was signed off in. */
export interface KbReader {
  list(): Promise<Array<{ id: string; topic: string; approvedWords: string }>>;
}

/**
 * The knowledge base's approved entries as rows: the entry's key is the row's id (what a lane cites),
 * and its question is the topic the lookup scores against.
 */
export function kbReaderOf(read: () => Promise<ApprovedKnowledge[]>): KbReader {
  return {
    async list() {
      return (await read()).map((e) => ({ id: e.key, topic: e.question, approvedWords: e.words }));
    },
  };
}

/** A reader with no rows. */
export const emptyKb: KbReader = {
  async list() {
    return [];
  },
};

export interface KbRowVerbatim {
  id: string;
  topic: string;
  body: string;
}

const STOP = new Set([
  'what',
  'when',
  'where',
  'which',
  'does',
  'this',
  'that',
  'with',
  'have',
  'your',
  'about',
  'could',
  'would',
  'should',
  'there',
  'they',
  'them',
  'will',
  'from',
  'into',
  'just',
  'also',
  'still',
  'please',
  'thanks',
  'hello',
  'need',
  'want',
  'know',
  'like',
  'some',
  'much',
  'many',
  'been',
  'were',
  'than',
  'then',
]);

/** The first five letters of every word over three letters, so "insured" finds "insurance" and "receipts" finds "receipt". A selection, not a search. */
export function stemsOf(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9']+/)
        .map((w) => w.replace(/'s$/, '').replace(/'/g, ''))
        .filter((w) => w.length > 3 && !STOP.has(w))
        .map((w) => w.slice(0, 5)),
    ),
  );
}

/**
 * The question's three-letter content words ("pay", "vat", "key"), which the five-letter stems
 * leave out: "how do I pay the balance?" otherwise shares nothing with the payment row and the row
 * is never a candidate (the journey eval of 30 Sep 2026). Matched at the start of a word, so "pay"
 * finds "payments" and never "repay", and only in a row's topic, the question Ben wrote the answer
 * for: a word this short in a body ("every job") says nothing about what the row answers.
 */
function shortWordsOf(text: string): string[] {
  return Array.from(contentWords(text)).filter((w) => w.length === 3 && /^[a-z]+$/.test(w) && !STOP.has(w));
}

/** How many rows a lane that asks for the shelf is handed at most: the reviewed shelf is short by design (answer 182, "Rows from counted questions"). */
export const KB_SHELF_LIMIT = 20;

export interface KbLookupOptions {
  /**
   * Also the reviewed rows that share no word with the question, after the ones that do, up to
   * the limit. For a lane whose model confirms a row by id (Service, Scoping's pick): whether a
   * row answers the question is that model's reading, never this word match's, so "do I need to
   * be in?" is put beside a row about access however the row is worded. A blank question still
   * finds nothing.
   */
  shelf?: boolean;
}

/**
 * Reviewed rows whose topic or body shares words with the question, best match first, the body
 * verbatim. Read-only; may return nothing. A row is scored by how many of the question's stems
 * its topic carries (a topic hit counts twice: it is the question Ben wrote the answer for) and
 * its body carries.
 */
export async function kbLookup(
  question: string,
  reader: KbReader = emptyKb,
  limit = 5,
  opts: KbLookupOptions = {},
): Promise<KbRowVerbatim[]> {
  const stems = stemsOf(question);
  const shorts = shortWordsOf(question).map((w) => new RegExp(`\\b${w}`));
  if (!stems.length && !shorts.length && !(opts.shelf && question.trim())) return [];
  const rows = await reader.list();
  const scored = rows
    .map((r) => {
      const topic = r.topic.toLowerCase();
      const body = r.approvedWords.toLowerCase();
      const score =
        stems.reduce((n, s) => n + (topic.includes(s) ? 2 : 0) + (body.includes(s) ? 1 : 0), 0) +
        shorts.reduce((n, s) => n + (s.test(topic) ? 2 : 0), 0);
      return { row: r, score };
    })
    .filter((x) => (x.score > 0 || opts.shelf) && x.row.approvedWords.trim());
  scored.sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));
  return scored.slice(0, limit).map(({ row }) => ({ id: row.id, topic: row.topic, body: row.approvedWords }));
}
