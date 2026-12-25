/**
 * The weighted mix of simulated customers (HAO-952 part 1): `mix.json` says how many of every hundred
 * customers are each kind, and `pickByMix` draws that many from the personas, the same ones every time
 * for the same seed. The fixed rotation of `personas.ts` stays the coverage run; this is the run that
 * scores, because its customers arrive in the proportions real ones do.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Persona } from './personas';

export const MIX_FILE = fileURLToPath(new URL('./mix.json', import.meta.url));

export const Mix = z.strictObject({
  note: z.string(),
  groups: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z_]+\.[a-z_]+$/),
        weight: z.number().int().positive(),
        basis: z.string().min(1),
        mustPass: z.boolean().optional(),
      }),
    )
    .min(1),
});
export type Mix = z.infer<typeof Mix>;

export const readMix = (path: string = MIX_FILE): Mix => {
  const mix = Mix.parse(JSON.parse(readFileSync(path, 'utf8')));
  const ids = mix.groups.map((g) => g.id);
  if (new Set(ids).size !== ids.length) throw new Error(`${path}: a group appears twice`);
  return mix;
};

/** The group each of the 150 built-in customers stands for, by the twist it carries. */
const TWIST_GROUP: Record<string, string> = {
  plain: 'write.one_clear_job',
  postcode_early: 'write.one_clear_job',
  postcode_withheld: 'write.one_clear_job',
  out_of_order: 'write.one_clear_job',
  correction: 'write.one_clear_job',
  product_link: 'write.one_clear_job',
  product_link_404: 'write.one_clear_job',
  product_name: 'write.one_clear_job',
  photos_ready: 'write.one_clear_job',
  photo_refuses: 'write.one_clear_job',
  text_only: 'write.one_clear_job',
  accepts_call: 'write.one_clear_job',
  sms: 'write.one_clear_job',
  greeting_first: 'write.one_clear_job',
  vague: 'write.one_clear_job',
  out_of_hours: 'write.one_clear_job',
  two_jobs: 'write.several_jobs',
  business_customer: 'write.several_jobs',
  gas_beside: 'write.several_jobs',
  asks_insurance: 'write.business_question',
  price_ask: 'write.business_question',
  haggle: 'write.business_question',
  weekend_when: 'write.business_question',
  burst: 'write.bursts_returns',
  returning: 'write.bursts_returns',
  call_request: 'phone.asks_call_in_chat',
  emergency_leak: 'must_pass.safety',
  complaint: 'must_pass.complaint',
  legal_question: 'must_pass.legal',
  stop_mistake: 'must_pass.stop_mistake',
  out_of_area: 'must_pass.out_of_area',
};

/** The mix group a customer is drawn for; none for a bench customer whose twist the mix does not know. */
export const groupOf = (p: Pick<Persona, 'mix' | 'twist'>): string | null =>
  p.mix ?? TWIST_GROUP[p.twist.key] ?? null;

/**
 * How many of `count` customers each group gets: its weight's share, the rounding left over going to
 * the groups with the largest remainders (ties by their order in the file), so the counts add up to
 * `count` exactly.
 */
export function allocate(mix: Mix, count: number): Map<string, number> {
  const total = mix.groups.reduce((sum, g) => sum + g.weight, 0);
  const exact = mix.groups.map((g) => ({ id: g.id, share: (g.weight * count) / total }));
  const out = new Map(exact.map((e) => [e.id, Math.floor(e.share)]));
  let left = count - [...out.values()].reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((e, order) => ({ ...e, order, rest: e.share - Math.floor(e.share) }))
    .sort((a, b) => b.rest - a.rest || a.order - b.order);
  for (const e of byRemainder) {
    if (left <= 0) break;
    out.set(e.id, out.get(e.id)! + 1);
    left -= 1;
  }
  return out;
}

/** A small seeded generator (mulberry32), so a seed names one draw for ever. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MixDraw {
  chosen: Persona[];
  /** Groups that had fewer customers than their share: the draw is short by this many each. */
  short: Record<string, number>;
  /** How many each group was given. */
  counts: Record<string, number>;
}

/**
 * Draw `count` customers from `pool` by the mix: each group's share, chosen without repeats by a
 * shuffle the seed fixes, then put in the mix's order. A customer is never played twice in one draw,
 * so a group with fewer customers than its share is short and says so.
 */
export function pickByMix(pool: readonly Persona[], mix: Mix, count: number, seed = 1): MixDraw {
  const wanted = allocate(mix, count);
  const rand = seeded(seed);
  const chosen: Persona[] = [];
  const short: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const group of mix.groups) {
    const candidates = pool.filter((p) => groupOf(p) === group.id);
    const order = candidates
      .map((p) => ({ p, k: rand() }))
      .sort((a, b) => a.k - b.k || a.p.id.localeCompare(b.p.id));
    const take = Math.min(wanted.get(group.id) ?? 0, candidates.length);
    chosen.push(...order.slice(0, take).map((o) => o.p));
    counts[group.id] = take;
    if (take < (wanted.get(group.id) ?? 0)) short[group.id] = (wanted.get(group.id) ?? 0) - take;
  }
  return { chosen, short, counts };
}
