/** Explicit eval-only REST adapter. Imports neither production composition nor model execution. */
import { appendFileSync, readFileSync } from 'node:fs';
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

export const BRAINTRUST_TARGET = Object.freeze({
  api: 'https://api-eu.braintrust.dev',
  project: '34438dea-264c-4340-85e8-303a40c812ee',
  org: 'f0f196a2-a624-4ae5-9f3b-8de8bf5d729b',
});
type Json = Record<string, unknown>;
/** Braintrust normalizes ISO timestamps in JSON output, including zero milliseconds. */
export function readbackHash(value: unknown): string {
  const normalized = JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(item) &&
      Number.isFinite(Date.parse(item))
        ? new Date(item).toISOString()
        : item,
    ),
  );
  return valueHash(normalized);
}
export class EvalBraintrust {
  constructor(
    private readonly key: string,
    private readonly http: typeof fetch = fetch,
  ) {
    if (!key) throw new Error('Missing Braintrust evaluation key');
  }
  protected async request(path: string, body?: unknown): Promise<Json> {
    let response: Response;
    try {
      response = await this.http(`${BRAINTRUST_TARGET.api}/v1/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error(`Braintrust transport failure (${path}); authentication and transport body suppressed`);
    }
    if (!response.ok)
      throw new Error(`Braintrust HTTP ${response.status} (${path}); response body suppressed`);
    try {
      return (await response.json()) as Json;
    } catch {
      throw new Error(`Braintrust invalid JSON (${path}); body suppressed`);
    }
  }
  async verify(): Promise<Json> {
    const p = await this.request(`project/${BRAINTRUST_TARGET.project}`);
    if (p.id !== BRAINTRUST_TARGET.project || p.org_id !== BRAINTRUST_TARGET.org || p.deleted_at)
      throw new Error('Intended EU project/organisation mismatch; no writes permitted');
    return { id: p.id, org_id: p.org_id, name: p.name, api: BRAINTRUST_TARGET.api };
  }
  async publish(bundle: PublishBundle, save: (state: Json) => void): Promise<Json> {
    validateBundle(bundle);
    // Redact and validate before even the access check. This adapter cannot run a model.
    const clean = redact(bundle) as PublishBundle;
    validateBundle(clean);
    const project = await this.verify();
    const state: Json = {
      status: 'publishing',
      project,
      bundle_hash: valueHash(clean),
      run_id: clean.run_id,
    };
    save(state);
    const metadata = {
      synthetic_only: true,
      review_status: 'awaiting_human_review',
      dataset_sha256: DATASET_HASH,
    };
    const ds = await this.request('dataset', {
      project_id: BRAINTRUST_TARGET.project,
      name: `hos-comms-candidates-${DATASET_HASH.slice(0, 12)}`,
      description: '15 synthetic candidate cases. Draft/unreviewed labels; never approved gold.',
      metadata,
    });
    if (ds.project_id !== BRAINTRUST_TARGET.project || typeof ds.id !== 'string')
      throw new Error('Dataset project mismatch');
    state.dataset_id = ds.id;
    save(state);
    const datasetRows = CANDIDATES.map((c) => ({
      id: `${DATASET_HASH.slice(0, 12)}-${c.id}`,
      input: c.input,
      expected: c.expected,
      metadata: { ...c.metadata, ...metadata, case_id: c.id },
      tags: ['synthetic', 'draft-unreviewed'],
    }));
    // On retry, leave existing candidate labels/reviews untouched. Never overwrite a human edit.
    let dsFetch = await this.request(`dataset/${ds.id}/fetch?limit=100`);
    let dsEvents = dsFetch.events as Json[];
    if (!Array.isArray(dsEvents)) throw new Error('Missing dataset read-back');
    if (dsEvents.length === 0) {
      await this.request(`dataset/${ds.id}/insert`, { events: datasetRows });
      dsFetch = await this.request(`dataset/${ds.id}/fetch?limit=100`);
      dsEvents = dsFetch.events as Json[];
    }
    for (const row of datasetRows) {
      const found = dsEvents.find((e) => e.id === row.id);
      if (
        !found ||
        valueHash(found.input) !== valueHash(row.input) ||
        valueHash(found.expected) !== valueHash(row.expected)
      )
        throw new Error(
          'Candidate dataset read-back differs; preserve human edits and publish a new labelled version',
        );
    }
    const versions = dsEvents.map((e) => String(e._xact_id)).sort();
    const version = versions.at(-1);
    if (!version || version === 'undefined') throw new Error('Missing dataset version');
    state.dataset_version = version;
    state.dataset_readback_ids = dsEvents.map((e) => e.id);
    save(state);
    const exp = await this.request('experiment', {
      project_id: BRAINTRUST_TARGET.project,
      dataset_id: ds.id,
      dataset_version: version,
      name: `hos-synthetic-${clean.kind}-${clean.run_id}`,
      public: false,
      description: 'Evaluation only. Local fake transport; human scores pending. No AI judge.',
      metadata: { ...metadata, ...clean.run, kind: clean.kind, bundle_hash: state.bundle_hash },
    });
    if (exp.project_id !== BRAINTRUST_TARGET.project || typeof exp.id !== 'string')
      throw new Error('Experiment project mismatch');
    if ((exp.metadata as Json)?.bundle_hash !== state.bundle_hash)
      throw new Error('Experiment name already belongs to different evidence');
    state.experiment_id = exp.id;
    save(state);
    const rows = clean.cases.map((c) => ({
      id: valueHash({ run: clean.run_id, case: c.id }),
      dataset_record_id: `${DATASET_HASH.slice(0, 12)}-${c.id}`,
      input: CANDIDATES.find((d) => d.id === c.id)!.input,
      expected: CANDIDATES.find((d) => d.id === c.id)!.expected,
      output: c.output,
      metadata: { ...metadata, ...c.metadata, case_id: c.id, kind: clean.kind },
      tags: ['synthetic', 'human-review-pending', clean.kind],
      // Human dimensions deliberately absent, including on failed/incomplete runs.
      scores: {},
    }));
    const prior = await this.request(`experiment/${exp.id}/fetch?limit=100`);
    const priorRows = prior.events as Json[];
    if (!Array.isArray(priorRows)) throw new Error('Missing experiment read-back');
    const missing = rows.filter((row) => !priorRows.some((e) => e.id === row.id));
    if (missing.length) await this.request(`experiment/${exp.id}/insert`, { events: missing });
    const readback = await this.request(`experiment/${exp.id}/fetch?limit=100`);
    const events = readback.events as Json[];
    for (const row of rows) {
      const found = events.find((e) => e.id === row.id);
      if (
        !found ||
        readbackHash(found.output) !== readbackHash(row.output) ||
        valueHash(found.input) !== valueHash(row.input)
      )
        throw new Error('Experiment read-back mismatch; local evidence retained');
    }
    const dsSummary = await this.request(`dataset/${ds.id}/summarize`);
    const expSummary = await this.request(`experiment/${exp.id}/summarize?summarize_scores=false`);
    state.dataset_url = dsSummary.dataset_url;
    state.experiment_url = expSummary.experiment_url;
    state.experiment_readback_ids = events.map((e) => e.id);
    state.status = 'verified';
    save(state);
    return state;
  }
}

export async function publishMain(args = process.argv.slice(2)): Promise<void> {
  if (args.length !== 3 || args[0] !== '--publish-eval-only')
    throw new Error(
      'Usage: braintrust-publish.ts --publish-eval-only <saved-synthetic-bundle.json> <private-credential.env>',
    );
  const path = args[1]!;
  const bundle: unknown = JSON.parse(readFileSync(path, 'utf8'));
  validateBundle(bundle);
  loadEvalCredentials(args[2]!, ['BRAINTRUST_API_KEY']);
  const syncPath = `${path}.sync.json`;
  const keepSync = (s: Json) => {
    saveEvidence(syncPath, s);
    appendFileSync(
      `${path}.sync.history.jsonl`,
      JSON.stringify(redact({ at: new Date().toISOString(), ...s })) + '\n',
    );
  };
  let state: Json = { status: 'pending', bundle_hash: valueHash(bundle) };
  try {
    const result = await new EvalBraintrust(process.env.BRAINTRUST_API_KEY ?? '').publish(bundle, (s) => {
      state = structuredClone(s);
      keepSync(state);
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    keepSync({
      ...state,
      status: 'incomplete',
      error: error instanceof Error ? error.message : 'Publish failed',
    });
    throw error;
  }
}
if (process.argv[1]?.endsWith('/braintrust-publish.ts'))
  void publishMain().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Publish failed');
    process.exitCode = 1;
  });
