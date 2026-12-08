/**
 * Which variant of an A/B test something is shown: a stable, even split by a hash of its key.
 *
 * Pure and deterministic: the same key and test name always give the same variant, on any process,
 * so a quote link sees one page however often it is opened. The hash (FNV-1a, 32 bits, with a final
 * mix) spreads keys evenly; it protects nothing and is not used as a secret.
 */
export function stableBucket(key: string, buckets: number): number {
  if (!Number.isInteger(buckets) || buckets < 1)
    throw new RangeError(`buckets must be at least 1, not ${buckets}`);
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // FNV's low bits follow the key's low bits, so two tests would split the same keys the same way.
  // A final mix (MurmurHash3's) spreads every bit of the hash into the ones the remainder reads.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) % buckets;
}

/**
 * The variant of one test for one key. A test that is not running gives its baseline, the first
 * variant; a running one splits keys evenly over all of them. The test's name is hashed with the
 * key, so two tests split the same keys independently of each other.
 */
export function assignVariant<const V extends readonly [string, ...string[]]>(
  key: string,
  test: string,
  variants: V,
  running: boolean,
): V[number] {
  return running ? variants[stableBucket(`${test}:${key}`, variants.length)]! : variants[0];
}

/**
 * The variant of one test for one key under a split: `weights` is how many of every hundred keys each
 * variant is shown to, in the order of `variants`, and sums to 100. A key keeps its bucket however
 * the split moves, so shifting weight changes only the keys that sit at the boundaries.
 */
export function assignWeightedVariant<const V extends readonly [string, ...string[]]>(
  key: string,
  test: string,
  variants: V,
  weights: Readonly<Record<string, number>>,
): V[number] {
  const bucket = stableBucket(`${test}:${key}`, 100);
  let upTo = 0;
  for (const variant of variants) {
    upTo += weights[variant] ?? 0;
    if (bucket < upTo) return variant;
  }
  return variants[0];
}
