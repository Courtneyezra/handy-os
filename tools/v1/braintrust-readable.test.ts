import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { BRAINTRUST_TARGET } from './braintrust-publish';
import { ORIGINAL, ReadableBraintrust, readableRows } from './braintrust-readable';
import { CANDIDATES, type PublishBundle, valueHash } from './eval-evidence';

const base = '../../data/hos-braintrust-connect/baseline/comms-2026-10-16T04-06-12.582Z-af91eef8/';
const bundle = (): PublishBundle =>
  JSON.parse(readFileSync(new URL(`${base}bundle.json`, import.meta.url), 'utf8')) as PublishBundle;
const calls = (): unknown => JSON.parse(readFileSync(new URL(`${base}calls.json`, import.meta.url), 'utf8'));
const url = 'https://www.braintrust.dev/experiment/original';

it('extracts exactly the actual captured conversation in saved chronological order, excluding rejected drafts', () => {
  const b = bundle();
  const before = valueHash(b);
  const [root, ...spans] = readableRows(b, calls(), url);
  expect(root!.input).toEqual([
    { role: 'user', content: 'Could I get a quote to remove one small curtain bracket from an indoor wall?' },
    { role: 'assistant', content: "Hi, that sounds like a quick one!\n\nWhat's the postcode?" },
    { role: 'user', content: 'NG1 1AA.' },
    {
      role: 'assistant',
      content: "I've put your quote together. It'll come over once the handyman's checked it.",
    },
  ]);
  expect(JSON.stringify(root!.input)).not.toContain('Hi, how can I help?');
  const rejected = spans.filter((s) => s.metadata.rejected_draft);
  expect(rejected).toHaveLength(2); // composer and its actually observed model child
  expect(
    rejected.every((s) => String((s.span_attributes as { name: string }).name).includes('REJECTED DRAFT')),
  ).toBe(true);
  expect(rejected.some((s) => JSON.stringify(s.output).includes('Hi, how can I help?'))).toBe(true);
  expect(valueHash(b)).toBe(before);
  expect(root!.output).toContain('INCOMPLETE · passed:false');
  expect(root!.output).toContain('5500 pence');
  expect(root!.output).toContain('offer.start: pending');
  expect(root!.output).toContain('Contractor approval and customer quote-link send are absent');
  expect(root!.scores).toEqual({});
  expect(root!.metadata).toMatchObject({
    presentation_only: true,
    additional_executed_trials: 0,
    passed: false,
    review_status: 'awaiting_human_review',
  });
});

it('preserves every observed span parent/order/timing and exact tool IO without inventing future steps or duplicate cost metrics', () => {
  const b = bundle();
  const output = b.cases[0]!.output as {
    turns: {
      spans: {
        id: string;
        parentId: string | null;
        seq: number;
        input: unknown;
        output: unknown;
        startedAt: string;
        endedAt: string;
      }[];
    }[];
  };
  const source = output.turns.flatMap((t) => t.spans);
  const rows = readableRows(b, calls(), url);
  expect(rows).toHaveLength(46);
  expect(rows.filter((r) => !r.span_parents.length)).toHaveLength(1);
  for (const s of source) {
    const r = rows.find((r) => r.metadata.source_span_id === s.id)!;
    const parent = s.parentId === null ? rows[0] : rows.find((r) => r.metadata.source_span_id === s.parentId);
    expect(r.span_parents).toEqual([parent!.span_id]);
    expect(r.metadata.source_seq).toBe(s.seq);
    expect(r.input).toEqual(s.input);
    expect(r.output).toEqual(s.output);
    expect(r.metrics).toEqual({ start: Date.parse(s.startedAt) / 1000, end: Date.parse(s.endedAt) / 1000 });
  }
  expect(rows.slice(1).map((r) => r.metadata.source_seq)).toEqual(source.map((s) => s.seq));
  expect(rows[0]!.metadata.original_run).toMatchObject({
    spent_pence: 9.020387999999999,
    human_ratings: null,
  });
  expect(rows.some((r) => (r.metrics as Record<string, unknown> | undefined)?.estimated_cost)).toBe(false);
});

it('refuses unmatched messages, broken lineage and a completed/reviewed source rather than reconstructing evidence', () => {
  const b = bundle();
  const o = b.cases[0]!.output as {
    turns: { captured: { body: string }[]; spans: { parentId: string | null }[] }[];
  };
  o.turns[0]!.captured[0]!.body = 'invented reply';
  expect(() => readableRows(b, calls(), url)).toThrow('matching sent capture');
  const b2 = bundle();
  const o2 = b2.cases[0]!.output as typeof o;
  o2.turns[0]!.spans[1]!.parentId = 'missing';
  expect(() => readableRows(b2, calls(), url)).toThrow('lineage');
  const b3 = bundle();
  b3.run.passed = true;
  expect(() => readableRows(b3, calls(), url)).toThrow('incomplete');
});

function remote() {
  const source = bundle();
  const original = [
    {
      id: ORIGINAL.row,
      input: CANDIDATES[0]!.input,
      output: source.cases[0]!.output,
      scores: {},
      comments: [{ text: 'Preserved annotation', source: 'test' }],
    },
  ];
  const dataset = [{ id: 'C01', expected: { label: 'human edited candidate' } }];
  const events: Record<string, unknown>[] = [];
  const mutations: string[] = [];
  let experiment: Record<string, unknown> | undefined;
  let paginate = false;
  const http = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).split('/v1/')[1]!;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    if (path.startsWith('project/'))
      return Response.json({ id: BRAINTRUST_TARGET.project, org_id: BRAINTRUST_TARGET.org });
    if (path === `experiment/${ORIGINAL.experiment}`)
      return Response.json({
        id: ORIGINAL.experiment,
        project_id: BRAINTRUST_TARGET.project,
        dataset_id: ORIGINAL.dataset,
        dataset_version: ORIGINAL.version,
        metadata: { bundle_hash: valueHash(source) },
      });
    if (path === `experiment/${ORIGINAL.experiment}/fetch`) return Response.json({ events: original });
    if (path === `dataset/${ORIGINAL.dataset}/fetch`) return Response.json({ events: dataset });
    if (path.startsWith(`experiment/${ORIGINAL.experiment}/summarize`))
      return Response.json({ experiment_url: url });
    if (path === 'experiment') {
      mutations.push(path);
      experiment ??= { ...body, id: 'readable' };
      return Response.json(experiment);
    }
    if (path === 'experiment/readable/fetch') {
      if (!paginate || !events.length) return Response.json({ events });
      if (!body?.cursor) return Response.json({ events: events.slice(0, 20), cursor: 'second' });
      if (body.cursor === 'second') return Response.json({ events: events.slice(20), cursor: 'history' });
      return Response.json({ events: [{ ...events[0], output: 'old version' }] });
    }
    if (path === 'experiment/readable/insert') {
      mutations.push(path);
      events.push(
        ...(body!.events as Record<string, unknown>[]).map((row) => ({
          ...row,
          span_parents: (row.span_parents as unknown[]).length ? row.span_parents : null,
          span_attributes: {
            ...(row.span_attributes as object),
            created_by_api_key_id: 'key-id',
            created_by_user_id: 'synthetic-user-id',
          },
          ...(row.metrics ? { metrics: { ...(row.metrics as object), duration: 0 } } : {}),
        })),
      );
      return Response.json({});
    }
    if (path.startsWith('experiment/readable/summarize'))
      return Response.json({ experiment_url: 'https://www.braintrust.dev/experiment/readable' });
    throw new Error(`Unexpected route: ${path}`);
  });
  return {
    original,
    dataset,
    events,
    mutations,
    http,
    paginate: () => {
      paginate = true;
    },
  };
}

it('publishes one separate private presentation; read-back and retries preserve original reviews, dataset labels and new annotations', async () => {
  const r = remote();
  const before = valueHash({ original: r.original, dataset: r.dataset });
  const client = new ReadableBraintrust('test-private', r.http);
  const save = vi.fn();
  const result = await client.publishReadable(bundle(), calls(), save);
  expect(result).toMatchObject({
    status: 'api_verified',
    original_unchanged: true,
    ui_verified: false,
    root_rows: 1,
    rows: 46,
    inserted_rows: 46,
    experiment_url: 'https://www.braintrust.dev/experiment/readable',
  });
  const root = r.events.find((e) => ((e.span_parents ?? []) as unknown[]).length === 0)!;
  root.scores = { fixture_review: 0.5 };
  root.comments = [{ text: 'New annotation' }];
  root.metadata = { ...(root.metadata as object), reviewer_note: 'retain' };
  const annotated = valueHash(r.events);
  r.paginate();
  const retry = await client.publishReadable(bundle(), calls(), save);
  expect(retry.inserted_rows).toBe(0);
  expect(valueHash(r.events)).toBe(annotated);
  expect(valueHash({ original: r.original, dataset: r.dataset })).toBe(before);
  expect(r.mutations.filter((p) => p.endsWith('/insert'))).toEqual(['experiment/readable/insert']);
  expect(r.mutations.every((p) => p === 'experiment' || p === 'experiment/readable/insert')).toBe(true);
  expect(
    r.http.mock.calls.filter(([, i]) => i?.body).some(([, i]) => String(i?.body).includes('test-private')),
  ).toBe(false);
});

it('fails before writes on altered original content and before network on altered provider evidence or non-synthetic contacts', async () => {
  const r = remote();
  r.original[0]!.output = { altered: true } as (typeof r.original)[0]['output'];
  await expect(
    new ReadableBraintrust('key', r.http).publishReadable(bundle(), calls(), () => {}),
  ).rejects.toThrow('differs from original');
  expect(r.mutations).toEqual([]);
  const http = vi.fn<typeof fetch>();
  await expect(new ReadableBraintrust('key', http).publishReadable(bundle(), [], () => {})).rejects.toThrow(
    'Provider evidence',
  );
  const b = bundle();
  b.run.contact = 'someone@example.com';
  await expect(new ReadableBraintrust('key', http).publishReadable(b, calls(), () => {})).rejects.toThrow(
    'non-synthetic email',
  );
  expect(http).not.toHaveBeenCalled();
});

it('resumes a partial presentation using stable IDs and refuses to overwrite altered evidence on retry', async () => {
  const r = remote();
  const client = new ReadableBraintrust('key', r.http);
  await client.publishReadable(bundle(), calls(), () => {});
  const missing = r.events.pop()!;
  const retained = structuredClone(r.events);
  const resumed = await client.publishReadable(bundle(), calls(), () => {});
  expect(resumed.inserted_rows).toBe(1);
  expect(r.events.slice(0, -1)).toEqual(retained);
  expect(r.events.at(-1)!.id).toBe(missing.id);
  const mutations = r.mutations.length;
  r.events[0]!.output = 'human edited source evidence';
  await expect(client.publishReadable(bundle(), calls(), () => {})).rejects.toThrow(
    'preserve existing edits',
  );
  expect(r.events[0]!.output).toBe('human edited source evidence');
  expect(r.mutations.slice(mutations)).toEqual(['experiment']); // existing experiment returned unmodified
});

it('redacts credentials from saved transcript, trace input, nested provider evidence and errors', () => {
  vi.stubEnv('BRAINTRUST_API_KEY', 'private-fixture-value');
  try {
    const b = bundle();
    b.run.diagnostic = {
      headers: { authorization: 'Bearer hidden' },
      error: 'private-fixture-value query?api_key=secret-value',
    };
    const c = calls() as Record<string, unknown>[];
    c.push({ error: 'Bearer private-fixture-value', apiKey: 'another-secret' });
    const text = JSON.stringify(readableRows(b, c, url));
    expect(text).not.toContain('private-fixture-value');
    expect(text).not.toContain('another-secret');
    expect(text).not.toContain('secret-value');
    expect(text).not.toContain('Bearer hidden');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('importing the readable publisher never invokes the network', async () => {
  const http = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', http);
  try {
    await import('./braintrust-readable');
    expect(http).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
