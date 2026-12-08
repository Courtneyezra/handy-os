/**
 * How the measuring agent splits links between a page test's variants, from what each booked.
 *
 * Pure and deterministic: the same counts and seed give the same split. The model learns across
 * groups together. A group's booked share for a variant starts from a prior built from what every
 * group booked (the group's own rate, times how much better or worse the variant did overall), worth
 * `PRIOR_OPENS` opened links, so a group with few links follows the pooled result and a group with
 * many follows its own. Each variant is then chosen by Thompson sampling: draw a share for each from
 * its posterior, and give each variant the fraction of draws it won.
 *
 * It sets out nothing but a split. The guardrails below bound that split, and nothing here reads or
 * writes a price.
 */

/** The baseline, the first variant of a test, always keeps at least this share of links. */
export const AGENT_MIN_BASELINE_PERCENT = 20;
/** A variant not stopped keeps at least this share, so a bad week cannot end what it measures. */
export const AGENT_MIN_EXPLORE_PERCENT = 10;
/** One run moves no variant's share by more than this, unless it stops a variant. */
export const AGENT_MAX_STEP_POINTS = 20;
/** Opened links, across every group, the agent needs before it moves anything. */
export const AGENT_MIN_POOLED_OPENED = 100;
/** A variant is stopped only when it has been opened this often, as has the baseline. */
export const AGENT_STOP_MIN_OPENED = 50;
/** ...and the chance its true share is below the baseline's is at least this. A stop then holds until the founder undoes it. */
export const AGENT_STOP_CONFIDENCE = 0.95;

const PRIOR_OPENS = 20;
const GROUP_SMOOTHING = 10;
const DRAWS = 2000;

export interface AgentCount {
  opened: number;
  booked: number;
}

export interface AgentGroupPlan {
  group: string;
  from: Record<string, number>;
  to: Record<string, number>;
  stopped: string[];
  evidence: Record<string, AgentCount>;
}

export interface AgentPlan {
  /** False when too few links were opened across every group to move anything. */
  enough: boolean;
  pooled: Record<string, AgentCount>;
  groups: AgentGroupPlan[];
}

export function hashSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small seeded generator, enough for drawing from a posterior. */
export function generator(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(random: () => number): number {
  const u = Math.max(random(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** A Gamma(shape, 1) draw by Marsaglia and Tsang, with the usual boost for a shape under one. */
function gamma(shape: number, random: () => number): number {
  if (shape < 1) return gamma(shape + 1, random) * Math.pow(Math.max(random(), 1e-12), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(random);
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = random();
    if (Math.log(Math.max(u, 1e-12)) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

export function beta(a: number, b: number, random: () => number): number {
  const x = gamma(a, random);
  return x / (x + gamma(b, random));
}

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** Whole numbers that sum to exactly 100, as close to `values` (which sum to 100) as they can be. */
function toHundred(values: Record<string, number>): Record<string, number> {
  const entries = Object.entries(values);
  const floors = entries.map(([k, v]) => [k, Math.floor(v), v - Math.floor(v)] as const);
  let left = 100 - floors.reduce((s, [, f]) => s + f, 0);
  const order = [...floors].sort((a, b) => b[2] - a[2]);
  const bumped = new Set<string>();
  for (const [k] of order) {
    if (left <= 0) break;
    bumped.add(k);
    left -= 1;
  }
  return Object.fromEntries(floors.map(([k, f]) => [k, f + (bumped.has(k) ? 1 : 0)]));
}

/** An even split of 100 over `variants`, the first taking any remainder. */
export function evenSplit(variants: readonly string[]): Record<string, number> {
  const share = Math.floor(100 / variants.length);
  const rest = 100 - share * variants.length;
  return Object.fromEntries(variants.map((v, i) => [v, share + (i < rest ? 1 : 0)]));
}

const LIFT_SMOOTHING = 10;

/**
 * The split for one test. `variants` has the baseline first. `counts` is, by group, what each variant
 * opened and booked; `current` the split in force by group (an even one for a group not listed).
 */
export function planSplit(input: {
  variants: readonly string[];
  counts: Record<string, Record<string, AgentCount>>;
  current: Record<string, Record<string, number> | undefined>;
  seed: string;
}): AgentPlan {
  const { variants, counts, seed } = input;
  const baseline = variants[0]!;
  const zero = (): AgentCount => ({ opened: 0, booked: 0 });
  const pooled: Record<string, AgentCount> = Object.fromEntries(variants.map((v) => [v, zero()]));
  for (const byVariant of Object.values(counts))
    for (const v of variants) {
      pooled[v]!.opened += byVariant[v]?.opened ?? 0;
      pooled[v]!.booked += byVariant[v]?.booked ?? 0;
    }
  const totalOpened = variants.reduce((s, v) => s + pooled[v]!.opened, 0);
  const totalBooked = variants.reduce((s, v) => s + pooled[v]!.booked, 0);
  const groupsPlan: AgentGroupPlan[] = [];
  const allGroups = [...new Set([...Object.keys(input.current), ...Object.keys(counts)])].sort();

  const base = (g: string) => input.current[g] ?? evenSplit(variants);
  const evidenceOf = (g: string) =>
    Object.fromEntries(variants.map((v) => [v, { ...(counts[g]?.[v] ?? zero()) }]));

  if (totalOpened < AGENT_MIN_POOLED_OPENED) {
    for (const g of allGroups)
      groupsPlan.push({ group: g, from: base(g), to: base(g), stopped: [], evidence: evidenceOf(g) });
    return { enough: false, pooled, groups: groupsPlan };
  }

  const overall = (totalBooked + 1) / (totalOpened + 2);
  const baselineRate = (pooled[baseline]!.booked + 1) / (pooled[baseline]!.opened + 2);
  // Smoothed toward the baseline's rate, so a variant with no opens has a lift of 1, not a better one.
  const lift = (v: string) =>
    v === baseline
      ? 1
      : clamp(
          (pooled[v]!.booked + LIFT_SMOOTHING * baselineRate) /
            (pooled[v]!.opened + LIFT_SMOOTHING) /
            baselineRate,
          0.5,
          2,
        );

  for (const g of allGroups) {
    const evidence = evidenceOf(g);
    const opened = variants.reduce((s, v) => s + evidence[v]!.opened, 0);
    const booked = variants.reduce((s, v) => s + evidence[v]!.booked, 0);
    const groupRate = (booked + GROUP_SMOOTHING * overall) / (opened + GROUP_SMOOTHING);
    const random = generator(hashSeed(`${seed}:${g}`));
    const wins = Object.fromEntries(variants.map((v) => [v, 0]));
    const below = Object.fromEntries(variants.map((v) => [v, 0]));
    const posterior = variants.map((v) => {
      const mean = clamp(groupRate * lift(v), 0.001, 0.999);
      const { opened: o, booked: b } = evidence[v]!;
      return [mean * PRIOR_OPENS + b, (1 - mean) * PRIOR_OPENS + o - b] as const;
    });
    for (let i = 0; i < DRAWS; i++) {
      const draw = posterior.map(([a, b]) => beta(a, b, random));
      let best = 0;
      draw.forEach((d, k) => {
        if (d > draw[best]!) best = k;
        if (k > 0 && d < draw[0]!) below[variants[k]!]! += 1;
      });
      wins[variants[best]!]! += 1;
    }

    // A stopped variant gets no new links, so its evidence ages out of the window. It stays stopped
    // until the founder undoes the stop, which puts a split back where it was.
    const stopped = variants.filter(
      (v) =>
        v !== baseline &&
        (base(g)[v] === 0 ||
          (evidence[v]!.opened >= AGENT_STOP_MIN_OPENED &&
            evidence[baseline]!.opened >= AGENT_STOP_MIN_OPENED &&
            below[v]! / DRAWS >= AGENT_STOP_CONFIDENCE)),
    );
    const live = variants.filter((v) => !stopped.includes(v));
    const floor = (v: string) => (v === baseline ? AGENT_MIN_BASELINE_PERCENT : AGENT_MIN_EXPLORE_PERCENT);
    const floors = live.reduce((s, v) => s + floor(v), 0);
    const free = 100 - floors;
    const wonTotal = live.reduce((s, v) => s + wins[v]!, 0) || 1;
    const target = Object.fromEntries(
      variants.map((v) => [v, live.includes(v) ? floor(v) + (free * wins[v]!) / wonTotal : 0]),
    );

    const from = base(g);
    const furthest = Math.max(...variants.map((v) => Math.abs(target[v]! - (from[v] ?? 0))));
    const t = stopped.length || furthest <= AGENT_MAX_STEP_POINTS ? 1 : AGENT_MAX_STEP_POINTS / furthest;
    const blended = Object.fromEntries(
      variants.map((v) => [v, (from[v] ?? 0) + t * (target[v]! - (from[v] ?? 0))]),
    );
    groupsPlan.push({ group: g, from, to: toHundred(blended), stopped, evidence });
  }
  return { enough: true, pooled, groups: groupsPlan };
}
