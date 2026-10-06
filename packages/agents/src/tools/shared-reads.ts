/**
 * The `§mcp` "Shared reads" rows, served on the shared read server (answer 178: "one shared read
 * server (person context, their record, their quotes, the knowledge base) that the desk and the ask
 * agent both use"). `§who` says who reads them: "The shared read server (answer 178) is read by the
 * desk before routing and by any lane: the Person context (earlier thread summary, quotes,
 * bookings, invoices) and the reviewed knowledge base. The build moved the knowledge read from
 * Scoping to Service only; three routing gaps were questions a reviewed row answered while Service
 * was not running, so the read is shared."
 *
 * Two of the rows are here: the two the Scoping lane reads. The customer's record and the quote
 * reads join this server with the Service and Quoting lanes that own what they read.
 *
 * None of these is a lane's own, which is the whole point of the server:
 *
 *   person_context    what the Person record carried into this conversation when it opened
 *                     (answer 148, "start from what we know"): the earlier thread, the quotes on
 *                     their numbers, their bookings and invoices, each as the fact the gateway
 *                     wrote from it (desk/person-context.ts) with that fact's id to cite. It is
 *                     how `§escalation` "Tools before holds" answers "What's the job?" to a
 *                     returning person, and it says plainly when there is nothing on the number,
 *                     which is the one case that row still holds.
 *   kb_lookup         the reviewed knowledge base, reachable by every lane (X15: "kb_lookup on
 *                     Scoping's shelf -> The knowledge read on the shared read server, reachable by
 *                     every lane"). An unreviewed, retired or blank row is invisible here, and the
 *                     body comes back verbatim because that is what may be said.
 *
 * Read-only like everything on these servers (`§mcp` "Facts with sources, read-only by default"):
 * the case file a tool is shown is a frozen copy and nothing here writes a row or a fact. Every
 * answer names its source: a fact id or a knowledge-base row id.
 */
import { contextSpeakable, type CaseFile, type Fact, type Party, type Turn } from '@handy-os/desk';
import { KB_SHELF_LIMIT, kbLookup, type KbReader } from './knowledge';
import type { CaseFileReadView } from './shared-server';
import type { ToolSpec } from './servers';

/** How many reviewed rows one lookup carries back. */
export const KB_ROWS_LIMIT = 5;

/** What a shared read is given beyond the case files: the readers behind each `§mcp` "Shared reads" row. */
export interface SharedReadSources {
  /** The turn this pass answers, frozen. */
  turn?: Turn;
  /** The customer this pass is answering, frozen. */
  party?: Party;
  /** The reviewed knowledge base (X15). Unset, `kb_lookup` finds nothing rather than guessing. */
  kb?: KbReader;
  now?: () => Date;
}

/** The context every shared tool is given: the case files it may see, and the readers above. */
export interface SharedReadBase extends SharedReadSources {
  files: () => Promise<CaseFileReadView>;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

async function fileOf(
  ctx: SharedReadBase,
  input: Record<string, unknown>,
): Promise<CaseFile | { error: string }> {
  const file = (await ctx.files()).get(str(input.caseFileId));
  return file ?? { error: 'no such case file' };
}

const FILE = {
  type: 'object' as const,
  properties: { caseFileId: { type: 'string' } },
  required: ['caseFileId'],
};

// ---------------------------------------------------------------- person context

/** One thing the Person record carried in, as the read hands it over: the fact to cite, and whether it may be spoken yet. */
export interface PersonContextItem {
  factId: string;
  kind: 'thread' | 'quote' | 'booking' | 'invoice';
  ref: string;
  /** What it was about and where it stands, in the fact's own words; never a figure. */
  value: string;
  /**
   * Answer 176: a context read on a web-form turn routes and holds but is not spoken back until
   * the person writes from that number on a proven channel (case-file.ts `contextSpeakable`).
   */
  speakable: boolean;
  source: { kind: 'person_context'; personId: string; item: string; ref: string; factId: string };
}

/** Nothing on the number is the one case `§escalation` "Tools before holds" still holds a returning person's question on. */
export const NOTHING_ON_THE_NUMBER =
  'nothing on the number: the Person record carried no earlier thread, quote, booking or invoice into this conversation';

export function personContextItems(file: CaseFile): PersonContextItem[] {
  const out: PersonContextItem[] = [];
  for (const f of file.facts) {
    const src = f.source;
    if (src.kind !== 'person_context' || src.item === 'location') continue;
    out.push({
      factId: f.id,
      kind: src.item,
      ref: src.ref,
      value: f.value,
      speakable: contextSpeakable(file, f as Fact),
      source: { kind: 'person_context', personId: src.personId, item: src.item, ref: src.ref, factId: f.id },
    });
  }
  return out;
}

// ---------------------------------------------------------------- the tools

export const SHARED_READ_TOOLS: readonly ToolSpec<SharedReadBase>[] = [
  {
    name: 'person_context',
    description:
      'What we already hold on the person who wrote: the earlier thread and its job, the quotes on their numbers, their bookings and their invoices, as the Person record carried them into this conversation. Read it before asking a returning person what the job is. It says when there is nothing on the number.',
    inputSchema: FILE,
    readOnly: true,
    run: async (input, ctx) => {
      const file = await fileOf(ctx, input);
      if ('error' in file) return file;
      const items = personContextItems(file);
      return {
        known: items.length > 0,
        items,
        ...(items.length ? {} : { note: NOTHING_ON_THE_NUMBER }),
        source: { caseFileId: file.id },
      };
    },
  },
  {
    name: 'kb_lookup',
    description:
      'Reviewed facts about the business, by the question asked: the areas we cover, whether we visit first, payment, our email address, parts, insurance, our guarantee. The body comes back exactly as it was signed off and is the only wording that may be sent. It may find nothing, and finding nothing is an answer.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: "the customer's question, in their own words" },
        shelf: {
          type: 'boolean',
          description:
            'also the reviewed rows that share no word with the question, after the ones that do: for a lane whose model then confirms a row by id',
        },
      },
      required: ['question'],
    },
    readOnly: true,
    run: async (input, ctx) => {
      const question = str(input.question);
      if (!question.trim()) return { rows: [], note: 'no question to look up' };
      if (!ctx.kb) return { rows: [], note: 'no reviewed knowledge base on this connection' };
      const shelf = input.shelf === true;
      const rows = await kbLookup(question, ctx.kb, shelf ? KB_SHELF_LIMIT : KB_ROWS_LIMIT, { shelf });
      return { rows: rows.map((r) => ({ ...r, source: { kind: 'knowledge_base', entryId: r.id } })) };
    },
  },
];
