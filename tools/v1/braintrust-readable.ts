/** Saved synthetic evidence only. No agent, model, database or messaging imports. */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAINTRUST_TARGET, EvalBraintrust, readbackHash } from './braintrust-publish';
import {
  CANDIDATES,
  DATASET_HASH,
  loadEvalCredentials,
  redact,
  saveEvidence,
  validateBundle,
  valueHash,
  type PublishBundle,
} from './eval-evidence';

type Json = Record<string, unknown>;
export const ORIGINAL = Object.freeze({
  experiment: '7253e109-9643-4265-90c7-4e356e7d3b2b',
  row: 'cf5f99c24e4278d9ada37279ef15892d745030e40d4c6fd7d359932a3c06a5aa',
  dataset: '1beebd81-a99d-4fa5-8b31-891f9ba9a66f',
  version: '1000198040850137266',
  run: 'comms-2026-10-16T04-06-12.582Z-af91eef8',
  calls_hash: 'c6aa16ffef831fb8efc0f2786b673eb0a70f8c3ef66a18119c23d99a8b187153',
});
const PRESENTATION = 'hos-readable-v1';
interface SavedSpan {
  id: string;
  parentId: string | null;
  seq: number;
  kind: string;
  name: string;
  startedAt: string;
  endedAt: string | null;
  input: Json;
  output: unknown;
  metadata?: Json;
  error: unknown;
  flag: unknown;
}
interface Turn {
  customer: string;
  inbound: { turnId: string; conversationId: string };
  captured: { id: string; body: string }[];
  spans: SavedSpan[];
  observation: {
    quotes: Json[];
    queue: Json[];
    offers: Json[];
    deliveries: Json[];
  };
}
interface Output {
  status: string;
  turns: Turn[];
  deterministic: unknown;
  missing_evidence: string[];
}
export interface ReadableRow extends Json {
  id: string;
  span_id: string;
  root_span_id: string;
  span_parents: string[];
  input: unknown;
  output: unknown;
  metadata: Json;
}

/** Server enrichments observed on EU read-back; never discard source IO or lineage. */
function presentationField(row: Json, field: string): unknown {
  const value = row[field];
  if (field === 'span_parents') return value ?? [];
  const serverFields =
    field === 'span_attributes'
      ? ['created_by_api_key_id', 'created_by_user_id']
      : field === 'metrics'
        ? ['duration']
        : [];
  if (serverFields.length && value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).filter(([key]) => !serverFields.includes(key)));
  return value ?? null;
}

/** Ordering uses saved turn order and per-turn capture order, never the fixture clock. */
export function readableRows(bundle: PublishBundle, calls: unknown, originalUrl: string): ReadableRow[] {
  validateBundle(bundle);
  validateBundle({ ...bundle, cases: [{ ...bundle.cases[0], output: calls }] });
  if (
    bundle.kind !== 'baseline' ||
    bundle.run_id !== ORIGINAL.run ||
    bundle.cases.length !== 1 ||
    bundle.cases[0]?.id !== 'C01' ||
    bundle.run.status !== 'incomplete' ||
    bundle.run.passed !== false ||
    bundle.run.human_ratings !== null ||
    !Array.isArray(calls)
  )
    throw new Error('Only the saved incomplete, unreviewed C01 pilot is supported');
  const clean = redact(bundle) as PublishBundle;
  const output = clean.cases[0]!.output as Output;
  if (output.status !== 'incomplete' || !output.turns?.length)
    throw new Error('Missing incomplete conversation evidence');
  const source = output.turns.flatMap((t) => t.spans).sort((a, b) => a.seq - b.seq);
  const ids = new Map(source.map((s) => [s.id, s]));
  if (ids.size !== source.length || new Set(source.map((s) => s.seq)).size !== source.length)
    throw new Error('Duplicate source span identity/order');
  for (const s of source) {
    if (
      !Number.isInteger(s.seq) ||
      !Number.isFinite(Date.parse(s.startedAt)) ||
      (s.endedAt !== null && (!Number.isFinite(Date.parse(s.endedAt)) || s.endedAt < s.startedAt)) ||
      (s.parentId !== null && (!ids.has(s.parentId) || ids.get(s.parentId)!.seq >= s.seq))
    )
      throw new Error('Missing parent, invalid order or timing in saved span lineage');
  }
  const identity = (id: string) => valueHash({ presentation: PRESENTATION, run: bundle.run_id, id });
  const root = identity('C01');
  const metadata = {
    synthetic_only: true,
    presentation_only: true,
    additional_executed_trials: 0,
    execution_identity: ORIGINAL.run,
    original_experiment_id: ORIGINAL.experiment,
    original_row_id: ORIGINAL.row,
    original_experiment_url: originalUrl,
    original_dataset_id: ORIGINAL.dataset,
    original_dataset_version: ORIGINAL.version,
    original_dataset_record_id: `${DATASET_HASH.slice(0, 12)}-C01`,
    dataset_sha256: DATASET_HASH,
    review_status: 'awaiting_human_review',
    status: 'incomplete',
    passed: false,
    cost_accounting:
      'Presentation of existing execution. Costs/tokens are source metadata only; do not add to executed spend.',
  };
  const messages: { role: 'user' | 'assistant'; content: string }[] = [];
  const messageSources: Json[] = [];
  const capturedIds = new Set<string>();
  for (const [index, turn] of output.turns.entries()) {
    const inbound = turn.observation.deliveries.find((d) => d.id === turn.inbound.turnId);
    if (!inbound || inbound.direction !== 'inbound' || inbound.body !== turn.customer)
      throw new Error('Customer text lacks matching captured inbound evidence');
    messages.push({ role: 'user', content: turn.customer });
    messageSources.push({
      turn: index + 1,
      id: inbound.id,
      created_at: inbound.createdAt,
      fixture_occurred_at: inbound.occurredAt,
    });
    for (const captured of turn.captured) {
      const delivery = turn.observation.deliveries.find((d) => d.deliveryId === captured.id);
      if (
        capturedIds.has(captured.id) ||
        !delivery ||
        delivery.direction !== 'outbound' ||
        delivery.status !== 'sent' ||
        delivery.body !== captured.body
      )
        throw new Error('Assistant text lacks unique matching sent capture');
      capturedIds.add(captured.id);
      messages.push({ role: 'assistant', content: captured.body });
      messageSources.push({
        turn: index + 1,
        id: delivery.id,
        capture_id: captured.id,
        created_at: delivery.createdAt,
        fixture_occurred_at: delivery.occurredAt,
      });
    }
  }
  const last = output.turns.at(-1)!.observation;
  const outcomes = [
    'Actual outcomes — saved synthetic pilot',
    'INCOMPLETE · passed:false · human ratings unreviewed. Presentation only; zero new executed trials.',
    ...last.quotes.map(
      (q) =>
        `Quote version ${String(q.id)}: ${String(q.status)}; total ${String(q.totalPence)} pence; deposit ${String(q.depositPence)} pence; approvedBy=${String(q.approvedBy)}; approvedAt=${String(q.approvedAt)}.`,
    ),
    ...last.queue.map((q) => `Queue ${String(q.type)}: ${String(q.status)}; attempts=${String(q.attempts)}.`),
    `Observed offer rows: ${last.offers.length}. Contractor approval and customer quote-link send are absent from the retained pilot; the captured quote-progress reply is not a sent quote.`,
    'Transport: local fake capture. No handset-delivery proof. Draft prices and claims are retained unchanged in details, not asserted as delivered messages.',
    ...output.missing_evidence,
    `Original execution and reviews: ${originalUrl}`,
  ].join('\n\n');
  const rejectedReplies = new Set(
    source.filter((s) => s.kind === 'guards' && s.error).map((s) => s.input.reply),
  );
  const rejected = new Set(
    source
      .filter((s) => s.kind === 'composer' && rejectedReplies.has((s.output as Json)?.reply))
      .map((s) => s.id),
  );
  const rootRow: ReadableRow = {
    id: root,
    span_id: root,
    root_span_id: root,
    span_parents: [],
    origin: { object_id: ORIGINAL.experiment, id: ORIGINAL.row },
    span_attributes: {
      name: 'C01 — readable saved conversation — INCOMPLETE (presentation only)',
      type: 'eval',
    },
    input: messages,
    output: outcomes,
    scores: {},
    tags: ['synthetic', 'presentation-only', 'incomplete', 'human-review-pending'],
    metadata: {
      ...metadata,
      message_sources: messageSources,
      ordering:
        'Saved turn/capture sequence. created_at is execution wall time; fixture_occurred_at is synthetic business time. No message timestamps invented.',
      original_run: clean.run,
      actual_outcomes: {
        quotes: last.quotes,
        queue: last.queue,
        offers: last.offers,
        deterministic: output.deterministic,
        missing_evidence: output.missing_evidence,
      },
      retained_provider_evidence: redact(calls),
      provider_evidence_note:
        'Raw provider responses and final-call records describe the same calls; never sum both. No inferred provider-to-span links.',
    },
  };
  return [
    rootRow,
    ...source.map((s): ReadableRow => {
      const isRejected = rejected.has(s.id) || (s.parentId !== null && rejected.has(s.parentId));
      const internal = s.kind !== 'turn' && s.kind !== 'sender';
      return {
        id: identity(s.id),
        span_id: identity(s.id),
        root_span_id: root,
        span_parents: [s.parentId === null ? root : identity(s.parentId)],
        span_attributes: {
          name: `${s.seq}. ${isRejected ? 'REJECTED DRAFT — not sent — ' : internal ? 'INTERNAL — not a customer message — ' : ''}${s.name}`,
          type: s.kind === 'tool' ? 'tool' : s.kind === 'model' ? 'llm' : 'task',
        },
        // Preserve observed IO. Only actual captures appear in the root conversation.
        input: s.input,
        output: s.output,
        ...(s.error ? { error: s.error } : {}),
        metrics: {
          start: Date.parse(s.startedAt) / 1000,
          ...(s.endedAt === null ? {} : { end: Date.parse(s.endedAt) / 1000 }),
        },
        metadata: {
          ...metadata,
          source_span_id: s.id,
          source_parent_id: s.parentId,
          source_seq: s.seq,
          source_kind: s.kind,
          source_started_at: s.startedAt,
          source_ended_at: s.endedAt,
          source_metadata: s.metadata ?? null,
          source_flag: s.flag,
          rejected_draft: isRejected,
          visibility: internal
            ? 'internal evidence; not proof of customer delivery'
            : 'observed execution; see root capture transcript',
        },
      };
    }),
  ];
}

export class ReadableBraintrust extends EvalBraintrust {
  private async events(path: string): Promise<Json[]> {
    const rows: Json[] = [];
    let cursor = '';
    const seen = new Set<string>();
    do {
      const page = await this.request(`${path}/fetch`, { limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(page.events)) throw new Error('Missing saved-evidence read-back');
      // Fetch pages descend through version history; keep the latest version of each row.
      for (const row of page.events as Json[]) if (!rows.some((r) => r.id === row.id)) rows.push(row);
      cursor = typeof page.cursor === 'string' ? page.cursor : '';
      if (cursor && seen.has(cursor)) throw new Error('Repeated read-back cursor');
      seen.add(cursor);
    } while (cursor);
    return rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  async publishReadable(bundle: PublishBundle, calls: unknown, save: (state: Json) => void): Promise<Json> {
    // Validate/redact before any network request, including provider evidence.
    readableRows(bundle, calls, 'pending original URL');
    if (valueHash(calls) !== ORIGINAL.calls_hash)
      throw new Error('Provider evidence differs from the preserved calls file');
    const project = await this.verify();
    const snapshot = async () => ({
      experiment: await this.request(`experiment/${ORIGINAL.experiment}`),
      rows: await this.events(`experiment/${ORIGINAL.experiment}`),
      dataset: await this.events(`dataset/${ORIGINAL.dataset}`),
    });
    const before = await snapshot();
    if (
      before.experiment.project_id !== BRAINTRUST_TARGET.project ||
      before.experiment.dataset_id !== ORIGINAL.dataset ||
      before.experiment.dataset_version !== ORIGINAL.version ||
      (before.experiment.metadata as Json)?.bundle_hash !== valueHash(redact(bundle))
    )
      throw new Error('Original experiment/dataset provenance mismatch');
    const original = before.rows.find((r) => r.id === ORIGINAL.row);
    if (
      !original ||
      readbackHash(original.output) !== readbackHash(redact(bundle.cases[0]!.output)) ||
      valueHash(original.input) !== valueHash(CANDIDATES[0]!.input)
    )
      throw new Error('Saved output differs from original; refuse reconstructed evidence');
    const summary = await this.request(`experiment/${ORIGINAL.experiment}/summarize?summarize_scores=false`);
    if (typeof summary.experiment_url !== 'string') throw new Error('Missing original URL');
    const rows = readableRows(bundle, calls, summary.experiment_url);
    const presentationHash = valueHash(rows);
    const state: Json = {
      status: 'publishing',
      presentation: PRESENTATION,
      project,
      source: ORIGINAL,
      original_url: summary.experiment_url,
      original_before_hash: readbackHash(before),
      presentation_hash: presentationHash,
      rows: rows.length,
      root_rows: 1,
      additional_executed_trials: 0,
      ui_verified: false,
    };
    save(state);
    const exp = await this.request('experiment', {
      project_id: BRAINTRUST_TARGET.project,
      name: `${PRESENTATION}-${bundle.run_id}`,
      dataset_id: ORIGINAL.dataset,
      dataset_version: ORIGINAL.version,
      public: false,
      description: `Readable presentation of saved C01; INCOMPLETE passed:false. Zero additional trials/spend. Original evidence/reviews: ${summary.experiment_url}`,
      metadata: {
        ...rows[0]!.metadata,
        presentation_hash: presentationHash,
        retained_provider_evidence: undefined,
        actual_outcomes: undefined,
        original_run: undefined,
        message_sources: undefined,
      },
    });
    if (
      typeof exp.id !== 'string' ||
      exp.id === ORIGINAL.experiment ||
      exp.project_id !== BRAINTRUST_TARGET.project ||
      exp.public !== false ||
      exp.dataset_id !== ORIGINAL.dataset ||
      exp.dataset_version !== ORIGINAL.version ||
      (exp.metadata as Json)?.presentation_hash !== presentationHash
    )
      throw new Error('Readable experiment identity/privacy/content mismatch');
    state.experiment_id = exp.id;
    save(state);
    const prior = await this.events(`experiment/${exp.id}`);
    const compare = (actual: Json[], partial: boolean) => {
      for (const found of actual) {
        const row = rows.find((r) => r.id === found.id);
        if (!row) throw new Error('Unexpected readable row; refuse to mix samples');
        // Human annotations may change scores/tags/metadata. Never overwrite them on retry.
        for (const field of [
          'input',
          'output',
          'span_id',
          'root_span_id',
          'span_parents',
          'span_attributes',
          'metrics',
          'error',
          'origin',
        ])
          if (readbackHash(presentationField(found, field)) !== readbackHash(presentationField(row, field)))
            throw new Error(`Readable ${field} read-back mismatch; preserve existing edits`);
        for (const [key, value] of Object.entries(row.metadata)) {
          if (key === 'review_status') continue;
          if (readbackHash((found.metadata as Json)?.[key] ?? null) !== readbackHash(value ?? null))
            throw new Error(`Readable metadata ${key} read-back mismatch; preserve existing edits`);
        }
      }
      if (!partial && actual.length !== rows.length) throw new Error('Incomplete readable span read-back');
    };
    compare(prior, true);
    const missing = rows.filter((r) => !prior.some((p) => p.id === r.id));
    if (missing.length) await this.request(`experiment/${exp.id}/insert`, { events: missing });
    const actual = await this.events(`experiment/${exp.id}`);
    compare(actual, false);
    const after = await snapshot();
    state.original_after_hash = readbackHash(after);
    if (state.original_before_hash !== state.original_after_hash)
      throw new Error(
        'Original evidence/review snapshot changed during publication; inspect before claiming preservation',
      );
    const readableSummary = await this.request(`experiment/${exp.id}/summarize?summarize_scores=false`);
    if (typeof readableSummary.experiment_url !== 'string') throw new Error('Missing returned readable URL');
    Object.assign(state, {
      status: 'api_verified',
      experiment_url: readableSummary.experiment_url,
      inserted_rows: missing.length,
      readback_ids: actual.map((r) => r.id),
      content_lineage_verified: true,
      original_unchanged: true,
    });
    save(state);
    return state;
  }
}

export async function readableMain(args = process.argv.slice(2)): Promise<void> {
  if (args.length !== 5 || args[0] !== '--publish-readable-eval-only')
    throw new Error(
      'Usage: braintrust-readable.ts --publish-readable-eval-only <saved-bundle.json> <saved-calls.json> <private-credential.env> <output-directory>',
    );
  loadEvalCredentials(args[3]!, ['BRAINTRUST_API_KEY']);
  const bundle = JSON.parse(readFileSync(args[1]!, 'utf8')) as PublishBundle;
  const calls: unknown = JSON.parse(readFileSync(args[2]!, 'utf8'));
  readableRows(bundle, calls, 'pending original URL');
  mkdirSync(args[4]!, { recursive: true });
  const save = (state: Json) => {
    saveEvidence(join(args[4]!, 'publication.json'), state);
    appendFileSync(
      join(args[4]!, 'publication.history.jsonl'),
      JSON.stringify(redact({ at: new Date().toISOString(), ...state })) + '\n',
    );
  };
  let state: Json = { status: 'pending' };
  try {
    const result = await new ReadableBraintrust(process.env.BRAINTRUST_API_KEY ?? '').publishReadable(
      bundle,
      calls,
      (s) => {
        state = structuredClone(s);
        save(state);
      },
    );
    saveEvidence(
      join(args[4]!, 'presentation.json'),
      readableRows(bundle, calls, String(result.original_url)),
    );
    console.log(JSON.stringify(result));
  } catch (error) {
    save({
      ...state,
      status: 'incomplete',
      error: error instanceof Error ? error.message : 'Publication failed',
    });
    throw error;
  }
}
if (process.argv[1]?.endsWith('/braintrust-readable.ts'))
  void readableMain().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Publication failed');
    process.exitCode = 1;
  });
