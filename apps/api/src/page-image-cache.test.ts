import { describe, expect, it } from 'vitest';
import { pageImageCache } from './page-image-cache';

const bytes = (size: number) => new Uint8Array(size);

describe('the page images kept in the process', () => {
  it('reads a copy from the store once, then from memory', async () => {
    const cache = pageImageCache(100);
    let loads = 0;
    const load = async () => {
      loads += 1;
      return bytes(10);
    };
    await cache.read('a', load);
    await cache.read('a', load);
    expect(loads).toBe(1);
    expect(cache.size).toBe(10);
  });

  it('drops the least recently read once over its budget, and never keeps a miss or an oversize copy', async () => {
    const cache = pageImageCache(30);
    const loaded: string[] = [];
    const load = (key: string, size: number) => async () => {
      loaded.push(key);
      return bytes(size);
    };
    await cache.read('a', load('a', 10));
    await cache.read('b', load('b', 10));
    await cache.read('a', load('a', 10));
    await cache.read('c', load('c', 15));
    expect(cache.size).toBe(25);
    await cache.read('a', load('a', 10));
    await cache.read('b', load('b', 10));
    expect(loaded).toEqual(['a', 'b', 'c', 'b']);
    let misses = 0;
    const miss = async () => {
      misses += 1;
      return null;
    };
    expect(await cache.read('missing', miss)).toBeNull();
    expect(await cache.read('missing', miss)).toBeNull();
    expect(misses).toBe(2);
    await cache.read('huge', load('huge', 31));
    await cache.read('huge', load('huge', 31));
    expect(loaded.filter((key) => key === 'huge')).toHaveLength(2);
  });
});
