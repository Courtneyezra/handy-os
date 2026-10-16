import { expect, it, vi } from 'vitest';
import { EvalBraintrust, BRAINTRUST_TARGET } from './braintrust-publish';
import {
  CANDIDATES,
  DATASET_HASH,
  valueHash,
  redact,
  validateBundle,
  type PublishBundle,
} from './eval-evidence';
const bundle = (): PublishBundle => ({
  schema_version: 'hos-synthetic-publish-v1',
  origin: 'handy-os-local-synthetic',
  dataset_sha256: DATASET_HASH,
  run_id: 'test-smoke-04-06-12.582Z',
  kind: 'smoke',
  run: {},
  cases: [
    {
      id: 'C01',
      output: { status: 'incomplete', at: '2026-10-16T10:00:00.000Z' },
      metadata: {
        synthetic_only: true,
        models: 'scripted',
        transport: 'local_capture',
        review_status: 'awaiting_human_review',
      },
    },
  ],
});

it('fails closed on denied/mismatched EU access and never writes elsewhere or leaks authentication', async () => {
  const http = vi.fn<typeof fetch>().mockResolvedValue(new Response('Bearer private-key', { status: 403 }));
  await expect(new EvalBraintrust('private-key', http).publish(bundle(), () => {})).rejects.toThrow(
    'HTTP 403',
  );
  expect(http).toHaveBeenCalledTimes(1);
  expect(http.mock.calls[0]![0]).toBe(`${BRAINTRUST_TARGET.api}/v1/project/${BRAINTRUST_TARGET.project}`);
  expect(http.mock.calls[0]![1]?.method).toBe('GET');
  http.mockResolvedValue(Response.json({ id: 'different', org_id: BRAINTRUST_TARGET.org }));
  await expect(new EvalBraintrust('private-key', http).publish(bundle(), () => {})).rejects.toThrow(
    'mismatch',
  );
  expect(http).toHaveBeenCalledTimes(2);
});

it('publishes saved candidate rows, pins version, reads back output and retries without overwriting reviews', async () => {
  const data: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  let dsWrites = 0;
  let expWrites = 0;
  let expMeta: unknown;
  const http = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url).split('/v1/')[1]!;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path.startsWith('project/'))
      return Response.json({
        id: BRAINTRUST_TARGET.project,
        org_id: BRAINTRUST_TARGET.org,
        name: 'Synthetic',
      });
    if (path === 'dataset') return Response.json({ id: 'ds', project_id: BRAINTRUST_TARGET.project });
    if (path === 'dataset/ds/insert') {
      data.push(...body.events.map((r: Record<string, unknown>) => ({ ...r, _xact_id: '123' })));
      dsWrites++;
      return Response.json({});
    }
    if (path.startsWith('dataset/ds/fetch')) return Response.json({ events: data });
    if (path === 'experiment') {
      expMeta = body.metadata;
      return Response.json({ id: 'exp', project_id: BRAINTRUST_TARGET.project, metadata: expMeta });
    }
    if (path === 'experiment/exp/insert') {
      events.push(
        ...body.events.map((row: Record<string, unknown>) => ({
          ...row,
          output: { ...(row.output as object), at: '2026-10-16T10:00:00Z' },
        })),
      );
      expWrites++;
      return Response.json({});
    }
    if (path.startsWith('experiment/exp/fetch')) return Response.json({ events });
    if (path === 'dataset/ds/summarize')
      return Response.json({ dataset_url: 'https://www.braintrust.dev/dataset/test' });
    if (path.startsWith('experiment/exp/summarize'))
      return Response.json({ experiment_url: 'https://www.braintrust.dev/experiment/test' });
    throw Error(`Unexpected route ${path}`);
  });
  const save = vi.fn();
  const adapter = new EvalBraintrust('private-key', http);
  const result = await adapter.publish(bundle(), save);
  expect(result.status).toBe('verified');
  expect(data).toHaveLength(15);
  expect(
    data.every(
      (r) => (r.expected as { label_status: string }).label_status === 'candidate_not_approved_gold',
    ),
  ).toBe(true);
  expect(events[0]?.scores).toEqual({});
  expect(events[0]?.dataset_record_id).toBe(`${DATASET_HASH.slice(0, 12)}-C01`);
  await adapter.publish(bundle(), save);
  expect(dsWrites).toBe(1);
  expect(expWrites).toBe(1);
  expect(
    http.mock.calls.filter((c) => c[1]?.body).every((c) => !String(c[1]?.body).includes('private-key')),
  ).toBe(true);
  const altered = structuredClone(data[0]!);
  altered.expected = { human: 'edited' };
  data[0] = altered;
  await expect(adapter.publish(bundle(), save)).rejects.toThrow('preserve human edits');
  expect(dsWrites).toBe(1);
});

it('rejects non-synthetic contacts and unknown provenance before network access', async () => {
  const http = vi.fn<typeof fetch>();
  const b = bundle();
  b.cases[0]!.output = { email: 'person@example.com' };
  expect(() => validateBundle(b)).toThrow('non-synthetic email');
  await expect(new EvalBraintrust('key', http).publish(b, () => {})).rejects.toThrow();
  expect(http).not.toHaveBeenCalled();
  expect(CANDIDATES).toHaveLength(15);
  expect(valueHash({ a: 1, b: 2 })).toBe(valueHash({ b: 2, a: 1 }));
});
it('redacts nested transport failures, credentials and bearer headers', () => {
  const result = redact({
    headers: { Authorization: 'Bearer abc' },
    error: 'Bearer hidden query?api_key=hidden',
    apiKey: 'hidden',
  });
  expect(JSON.stringify(result)).not.toContain('hidden');
  expect(JSON.stringify(result)).not.toContain('abc');
});

it('importing eval modules with a key set performs no network or model execution', async () => {
  const http = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', http);
  vi.stubEnv('BRAINTRUST_API_KEY', 'test-private-key');
  try {
    await import('./braintrust-publish');
    await import('./comms-baseline');
    expect(http).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
