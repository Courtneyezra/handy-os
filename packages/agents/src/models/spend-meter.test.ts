/**
 * The spend meter (./spend-meter.ts): nothing in a process that did not switch it on,
 * every call priced and filed by lane in one that did.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  addByKind,
  anthropicCallShape,
  enableSpendMeter,
  kindOf,
  METER_CALLS_MAX,
  noteModelCall,
  resetSpendMeterForTests,
  spendMeterEnabled,
  spendSince,
  withSpendLabel,
} from './spend-meter';

afterEach(() => resetSpendMeterForTests());

const sonnet = (usage: Record<string, number>, extra: Record<string, unknown> = {}) =>
  noteModelCall({ provider: 'anthropic', model: 'claude-sonnet-5', shape: 'structured', usage, ...extra });

describe('the spend meter', () => {
  it('counts nothing and keeps nothing until it is switched on, which production never does', () => {
    expect(spendMeterEnabled()).toBe(false);
    sonnet({ inputTokens: 1_000_000 });
    expect(spendSince()).toBeNull();
    enableSpendMeter();
    expect(spendSince()!.total.calls).toBe(0);
  });

  it('prices each call at list price in fractional pence and totals them', () => {
    enableSpendMeter();
    sonnet({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 4000, cacheWriteTokens: 0 });
    noteModelCall({
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      shape: 'structured',
      usage: { inputTokens: 2474, outputTokens: 86 },
    });
    const r = spendSince()!;
    // Sonnet: (1000×2 + 4000×0.2 + 200×10)/1e6 = $0.0048 → 0.3744p. Haiku: 0.226512p.
    expect(r.total.pence).toBeCloseTo(0.3744 + 0.226512, 6);
    expect(r.total).toMatchObject({
      calls: 2,
      inputTokens: 3474,
      outputTokens: 286,
      cacheReadTokens: 4000,
      webSearches: 0,
      unpricedCalls: 0,
    });
  });

  it('counts the web searches a call ran and charges their fee', () => {
    enableSpendMeter();
    noteModelCall({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      shape: 'web search',
      usage: { inputTokens: 60_000, outputTokens: 1_500 },
      webSearchRequests: 3,
    });
    const r = spendSince()!;
    expect(r.total.webSearches).toBe(3);
    expect(r.total.pence).toBeCloseTo(12.87, 6);
    expect(Object.keys(r.byKind)).toEqual(['web search']);
  });

  it('counts a call on a model it cannot price as unpriced, never as nothing', () => {
    enableSpendMeter();
    noteModelCall({
      provider: 'gateway',
      model: 'some/new-model',
      shape: 'structured',
      usage: { inputTokens: 500 },
    });
    expect(spendSince()!.total).toMatchObject({ calls: 1, pence: 0, unpricedCalls: 1 });
  });

  it('files a call under the lane it was made in: the lane alone for its structured call, the lane and the shape otherwise', () => {
    let lane: string | null = 'quoting';
    enableSpendMeter({ label: () => lane });
    sonnet({ outputTokens: 100 });
    noteModelCall({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      shape: 'agent loop',
      usage: { outputTokens: 100 },
    });
    noteModelCall({
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      shape: 'web search',
      usage: { outputTokens: 100 },
      webSearchRequests: 1,
    });
    lane = 'composer (retry)';
    sonnet({ outputTokens: 100 });
    lane = null;
    noteModelCall({
      provider: 'gemini',
      model: 'gemini-3.6-flash',
      shape: 'media description',
      usage: { inputTokens: 300 },
    });
    expect(Object.keys(spendSince()!.byKind).sort()).toEqual([
      'composer (retry)',
      'media description',
      'quoting',
      'quoting: agent loop',
      'quoting: web search',
    ]);
    expect(kindOf('scoping', 'media description')).toBe('scoping: media description');
  });

  it('a label given for a call outside the trace wins, and holds across an await', async () => {
    enableSpendMeter({ label: () => 'router' });
    await withSpendLabel('played customer', async () => {
      await Promise.resolve();
      sonnet({ outputTokens: 10 });
    });
    sonnet({ outputTokens: 10 });
    expect(Object.keys(spendSince()!.byKind).sort()).toEqual(['played customer', 'router']);
  });

  it('answers only the calls after a cursor, so a reader books each call once', () => {
    enableSpendMeter();
    sonnet({ outputTokens: 1000 });
    const first = spendSince()!;
    expect(first.cursor).toBe(1);
    sonnet({ outputTokens: 2000 });
    const next = spendSince(first.cursor)!;
    expect(next.total.calls).toBe(1);
    expect(next.total.outputTokens).toBe(2000);
    expect(spendSince(next.cursor)!.total.calls).toBe(0);
    expect(next.meterId).toBe(first.meterId);
  });

  it('switching it on twice is one meter', () => {
    const id = enableSpendMeter();
    sonnet({ outputTokens: 10 });
    expect(enableSpendMeter()).toBe(id);
    expect(spendSince()!.total.calls).toBe(1);
  });

  it('a label source that throws, or a usage that is missing, never fails the call it counts', () => {
    enableSpendMeter({
      label: () => {
        throw new Error('no trace');
      },
    });
    expect(() =>
      noteModelCall({ provider: 'anthropic', model: 'claude-sonnet-5', shape: 'structured', usage: null }),
    ).not.toThrow();
    expect(spendSince()!.total).toMatchObject({ calls: 1, pence: 0 });
    expect(Object.keys(spendSince()!.byKind)).toEqual(['structured']);
  });

  it('keeps a bounded list', () => {
    enableSpendMeter();
    for (let i = 0; i < METER_CALLS_MAX + 5; i++) sonnet({ outputTokens: 1 });
    const r = spendSince()!;
    expect(r.total.calls).toBe(METER_CALLS_MAX);
    expect(r.cursor).toBe(METER_CALLS_MAX + 5);
  });
});

describe('anthropicCallShape', () => {
  it('reads what a request is off the request itself', () => {
    expect(
      anthropicCallShape({ tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 3 }] }),
    ).toBe('web search');
    expect(anthropicCallShape({ output_config: { format: { type: 'json_schema' } } })).toBe('structured');
    expect(anthropicCallShape({ tools: [{ name: 'search_materials', input_schema: {} }] })).toBe(
      'agent loop',
    );
    expect(anthropicCallShape({ messages: [] })).toBe('other');
    expect(anthropicCallShape(null)).toBe('other');
  });
});

describe('addByKind', () => {
  it('adds one reading into another by kind', () => {
    enableSpendMeter({ label: () => 'router' });
    sonnet({ outputTokens: 1000 });
    const a = spendSince()!.byKind;
    const sum = addByKind(addByKind({}, a), a);
    expect(sum.router!.calls).toBe(2);
    expect(sum.router!.pence).toBeCloseTo(2 * a.router!.pence, 9);
  });
});
