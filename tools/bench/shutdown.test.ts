import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  beforeProviderCall,
  noteModelCall,
  enableSpendMeter,
  resetSpendMeterForTests,
  emptyRecord,
  type ModelClient,
  type DescribeCall,
  type DescribeResult,
} from '@handy-os/agents';
import type { VoiceNoteTranscriber } from '@handy-os/comms';
import { benchClient, guardedDescribe, guardedTranscribe, type BenchAccounting } from './model-client';
import { drainBench, startBenchDatabase } from './shutdown';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  const accounting: BenchAccounting = { failure: null, stopping: false };
  let spent = 0;
  let locked = true;
  const order: string[] = [];
  const spend = {
    add: (pence: number) => {
      expect(locked).toBe(true);
      spent += pence;
      if (pence) order.push('accounted');
      return { spentPence: spent, dayPence: spent, stop: null };
    },
  };
  const finish = vi.fn(() => {
    order.push('finished');
    locked = false;
  });
  const keep = vi.fn();
  return { accounting, spend, finish, order, keep, isLocked: () => locked, total: () => spent };
}
function measured() {
  noteModelCall({
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    shape: 'structured',
    usage: { inputTokens: 1000, outputTokens: 10 },
  });
}
beforeEach(() => enableSpendMeter());
afterEach(() => resetSpendMeterForTests());

it.each(['structured', 'step', 'search'] as const)(
  'drains active %s calls and refuses subsequent provider attempts before releasing the lock',
  async (method) => {
    const f = fixture();
    const active = deferred();
    const owner = deferred();
    const result = {
      output: null,
      error: null,
      answer: 'Found it',
      sources: [],
      searches: 1,
      record: emptyRecord('lead', 'claude-haiku-5-5', null),
      toolUses: [],
      text: '',
      refused: false,
    };
    let attempts = 0;
    const run = vi.fn(async () => {
      beforeProviderCall();
      attempts++;
      await active.promise;
      measured();
      beforeProviderCall();
      attempts++;
      return result;
    });
    const client = benchClient(
      { structured: run, step: run, search: run } as unknown as ModelClient,
      f.spend,
      f.keep,
      f.accounting,
    );
    const call = { role: 'lead', model: 'claude-haiku-5-5', query: 'Test product', maxSearches: 1 };
    const work = client[method]!(call as never).catch((error: unknown) => error);
    expect(attempts).toBe(1);
    const stopped = drainBench(
      f.accounting,
      [
        async () => {
          await work;
          await owner.promise;
        },
      ],
      f.finish,
    );
    expect(f.accounting.stopping).toBe(true);
    await expect(client[method]!(call as never)).rejects.toThrow('Bench stopping');
    active.resolve();
    expect(await work).toEqual(new Error('Bench stopping'));
    expect(attempts).toBe(1);
    expect(f.total()).toBeGreaterThan(0);
    expect(f.finish).not.toHaveBeenCalled();
    expect(f.isLocked()).toBe(true);
    owner.resolve();
    await stopped;
    expect(f.order).toEqual(['accounted', 'finished']);
    expect(f.isLocked()).toBe(false);
  },
);

const mediaCall: DescribeCall = {
  path: 'test',
  mediaId: 'test',
  kind: 'image',
  mimeType: 'image/png',
  customerContext: null,
};
it('drains media accounting and refuses late media attempts', async () => {
  const f = fixture();
  const active = deferred();
  const describe = vi.fn(async (): Promise<DescribeResult> => {
    beforeProviderCall();
    await active.promise;
    measured();
    beforeProviderCall();
    return { ok: false, reason: 'unreachable' };
  });
  const wrapped = guardedDescribe(describe, f.spend, f.keep, f.accounting);
  const work = wrapped(mediaCall).catch((error: unknown) => error);
  const stopped = drainBench(f.accounting, [() => work], f.finish);
  expect(await wrapped(mediaCall)).toEqual({ ok: false, reason: 'Bench stopping' });
  expect(f.finish).not.toHaveBeenCalled();
  active.resolve();
  expect(await work).toEqual(new Error('Bench stopping'));
  await stopped;
  expect(describe).toHaveBeenCalledTimes(1);
  expect(f.order).toEqual(['accounted', 'finished']);
});

it('refuses media whose first provider attempt was delayed until shutdown', async () => {
  const f = fixture();
  const read = deferred();
  let attempts = 0;
  const wrapped = guardedDescribe(
    async () => {
      await read.promise;
      beforeProviderCall();
      attempts++;
      return { ok: false, reason: 'unreachable' };
    },
    f.spend,
    f.keep,
    f.accounting,
  );
  const work = wrapped(mediaCall).catch((error: unknown) => error);
  const stopped = drainBench(f.accounting, [() => work], f.finish);
  read.resolve();
  expect(await work).toEqual(new Error('Bench stopping'));
  await stopped;
  expect(attempts).toBe(0);
  expect(f.total()).toBe(0);
});

it('drains transcription and its final charge before releasing the lock', async () => {
  const f = fixture();
  const active = deferred();
  const transcript = {
    ok: true as const,
    text: 'Test transcript',
    seconds: 60,
    model: 'test-model',
    durationMs: 1,
  };
  const transcribe = vi.fn<VoiceNoteTranscriber>(async () => {
    await active.promise;
    return transcript;
  });
  const wrapped = guardedTranscribe(transcribe, f.spend, f.keep, f.accounting);
  const audio = { bytes: new Uint8Array([1]), mime: 'audio/ogg', filename: 'test.ogg', keyterms: [] };
  const work = wrapped(audio);
  const stopped = drainBench(f.accounting, [() => work], f.finish);
  expect(await wrapped(audio)).toEqual({ ok: false, reason: 'Bench stopping' });
  expect(f.finish).not.toHaveBeenCalled();
  active.resolve();
  expect(await work).toBe(transcript);
  await stopped;
  expect(transcribe).toHaveBeenCalledExactlyOnceWith(audio);
  expect(f.order).toEqual(['accounted', 'finished']);
  expect(f.total()).toBeGreaterThan(0);
});

it('waits for every owner even if one drain fails', async () => {
  const f = fixture();
  const active = deferred();
  const stopped = drainBench(
    f.accounting,
    [
      async () => {
        throw new Error('worker stopped with error');
      },
      () => active.promise,
    ],
    f.finish,
  );
  await Promise.resolve();
  expect(f.finish).not.toHaveBeenCalled();
  active.resolve();
  await stopped;
  expect(f.finish).toHaveBeenCalledTimes(1);
});

it('retains existing signal owners and removes database-added exit handlers', async () => {
  const own = () => {};
  const databaseExit = () => {};
  process.on('SIGINT', own);
  process.on('SIGTERM', own);
  process.on('SIGHUP', own);
  try {
    const result = {};
    expect(
      await startBenchDatabase(async () => {
        process.on('SIGINT', databaseExit);
        process.on('SIGTERM', databaseExit);
        process.on('SIGHUP', databaseExit);
        return result;
      }),
    ).toBe(result);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      expect(process.listeners(signal)).toContain(own);
      expect(process.listeners(signal)).not.toContain(databaseExit);
    }
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.removeListener(signal, own);
      process.removeListener(signal, databaseExit);
    }
  }
});

it('keeps a successful active media result and its charge during drain', async () => {
  const f = fixture();
  const active = deferred();
  const result: DescribeResult = {
    ok: true,
    description: 'Test image',
    confidence: 'high',
    model: 'claude-haiku-5-5',
    usage: null,
    durationMs: 1,
  };
  const wrapped = guardedDescribe(
    async () => {
      beforeProviderCall();
      await active.promise;
      measured();
      return result;
    },
    f.spend,
    f.keep,
    f.accounting,
  );
  const work = wrapped(mediaCall);
  const stopped = drainBench(f.accounting, [() => work], f.finish);
  active.resolve();
  expect(await work).toBe(result);
  await stopped;
  expect(f.keep).toHaveBeenCalledWith(
    expect.objectContaining({ role: 'media', output: { confidence: 'high' } }),
  );
  expect(f.order).toEqual(['accounted', 'finished']);
});
