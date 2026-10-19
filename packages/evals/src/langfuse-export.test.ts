/** The Langfuse export (decision 21): configurable, refuses without keys, writes ids and verdicts only. */
import { describe, expect, it } from 'vitest';
import { loadFixtures } from './fixtures';
import { labelTrial } from './label-trial';
import { eventsFor, exportToLangfuse, langfuseConfig, runNameFor, type Fetch } from './langfuse-export';
import { runSuite } from './suite';

describe('langfuseConfig', () => {
  it('refuses plainly when a key is missing, and never invents one', () => {
    expect(langfuseConfig({})).toEqual({
      refusal:
        'no Langfuse export: LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY not set; the nightly run keeps its report locally',
    });
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk' })).toMatchObject({
      refusal: expect.stringMatching(/LANGFUSE_SECRET_KEY not set/),
    });
  });

  it('reads the keys and the base URL, EU cloud by default, https only', () => {
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' })).toEqual({
      config: { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' },
    });
    expect(
      langfuseConfig({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'https://eu.example.invalid/',
      }),
    ).toEqual({
      config: { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://eu.example.invalid' },
    });
    expect(
      langfuseConfig({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'http://plain',
      }),
    ).toMatchObject({ refusal: expect.stringMatching(/https/) });
  });
});

describe('exportToLangfuse', () => {
  const router = loadFixtures('router').fixtures.slice(0, 2);

  it('writes a dataset, an item per fixture, a trace and scores per trial, and the run items', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router,
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 2,
      mode: 'live',
    });
    const calls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
    const fetchImpl: Fetch = async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization!, body: JSON.parse(init.body!) });
      return { ok: true, status: 200, text: async () => '{}' };
    };
    const out = await exportToLangfuse(
      report,
      { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' },
      fetchImpl,
    );
    expect(out).toEqual({
      datasetName: 'handy-os-router',
      runName: runNameFor(report),
      items: 2,
      traces: 4,
      scores: 4 * 3,
    });
    expect(calls[0]!.url).toBe('https://cloud.langfuse.com/api/public/v2/datasets');
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('pk:sk').toString('base64')}`);
    const paths = calls.map((c) => c.url.replace('https://cloud.langfuse.com', ''));
    expect(paths.filter((p) => p === '/api/public/dataset-items')).toHaveLength(2);
    expect(paths.filter((p) => p === '/api/public/ingestion')).toHaveLength(2);
    expect(paths.filter((p) => p === '/api/public/dataset-run-items')).toHaveLength(4);
    const text = JSON.stringify(calls.map((c) => c.body));
    expect(text).not.toContain(router[0]!.message.text);
  });

  it('carries ids, tags and grader reasons on the events, never the fixture', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 1),
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 1,
      mode: 'label',
    });
    const events = eventsFor(report, 'run-1', report.cases[0]!);
    expect(events.map((e) => e.type)).toEqual([
      'trace-create',
      'score-create',
      'score-create',
      'score-create',
    ]);
    expect((events[0]!.body as { tags: string[] }).tags).toContain('invented');
    expect((events[0]!.body as { metadata: unknown }).metadata).toMatchObject({ expectedCases: 1 });
    expect((events[2]!.body as { name: string }).name).toBe('schemaValid');
  });

  it('fails on a refused call without keeping the body', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 1),
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 1,
      mode: 'live',
    });
    const fetchImpl: Fetch = async () => ({ ok: false, status: 401, text: async () => 'secret stuff' });
    await expect(
      exportToLangfuse(
        report,
        { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' },
        fetchImpl,
      ),
    ).rejects.toThrow('Langfuse /api/public/v2/datasets answered 401; the body is not kept');
  });
});
