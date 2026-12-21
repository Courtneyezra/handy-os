import { expect, it } from 'vitest';
import { openIncumbentWatch } from './r15-incumbent-watch';

const at = (second: number) => new Date(Date.UTC(2027, 3, 16, 9, 0, second)).toISOString();
const business = 'b-alpha';
const report = 'u1';

it('marks a refused or missing owner view as unavailable, not fresh authority or a store failure', async () => {
  const watch = openIncumbentWatch(':memory:');
  try {
    await watch.sample(business, report, at(179), async () => ({ due: at(180) }));
    const unavailable = await watch.sample(business, report, at(180), async () => null);
    expect(unavailable).toBeNull();
    expect(watch.read(business, report)).toEqual({
      sampled_at: at(180),
      owner_read: 'not_visible',
      last_owner_due: null,
    });
    const failure = new Error('disposable owner store unavailable');
    await expect(
      watch.sample(business, report, at(181), async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(watch.read(business, report)).toEqual({
      sampled_at: at(181),
      owner_read: 'read_failed',
      last_owner_due: null,
    });
  } finally {
    watch.close();
  }
});

it.each([179, 180])('does not republish a deadline from a late poll sampled at second %i', async (second) => {
  const watch = openIncumbentWatch(':memory:');
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const delayed = watch.sample(business, report, at(second), async () => {
      await gate;
      return { due: at(180) };
    });
    await watch.sample(business, report, at(180), async () => null);
    release();
    await delayed;
    expect(watch.read(business, report)).toEqual({
      sampled_at: at(180),
      owner_read: 'not_visible',
      last_owner_due: null,
    });
    expect(await watch.sample(business, report, at(181), async () => ({ due: at(240) }))).toEqual({
      sampled_at: at(181),
      owner_read: 'read',
      last_owner_due: at(240),
    });
  } finally {
    watch.close();
  }
});

it('keeps the last known deadline explicitly stale on a transport failure', async () => {
  const watch = openIncumbentWatch(':memory:');
  try {
    await watch.sample(business, report, at(179), async () => ({ due: at(180) }));
    const failure = new Error('disposable owner store unavailable');
    await expect(
      watch.sample(business, report, at(180), async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(watch.read(business, report)).toEqual({
      sampled_at: at(180),
      owner_read: 'read_failed',
      last_owner_due: at(180),
    });
    expect(watch.read('b-beta', report)).toBeNull();
  } finally {
    watch.close();
  }
});
