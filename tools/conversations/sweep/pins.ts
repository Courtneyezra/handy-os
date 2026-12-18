/**
 * The models the bench's own judge and simulated customer run on. They are pinned here, not read from
 * the deployment's role settings, so a model trial that changes `HANDY_MODEL_ROUTER` or any other role
 * never moves them, and a trial is refused when its model is one of them (./trial-spec.ts): no model
 * grades its own work or plays its own customer. Both default to Haiku 5.5, the router's default, so
 * a run that sets nothing is the run it was before the pins existed.
 */
import { modelServes } from '@handy-os/agents';

export const BENCH_PIN_SETTINGS = {
  judge: 'HANDY_BENCH_JUDGE_MODEL',
  customer: 'HANDY_BENCH_CUSTOMER_MODEL',
} as const;
export type BenchPin = keyof typeof BENCH_PIN_SETTINGS;

export const DEFAULT_BENCH_PIN = 'claude-haiku-5-5';

type EnvLike = Record<string, string | undefined>;

/**
 * The model a bench role runs on. A setting that names a model the product cannot reach or price is an
 * error, never a quiet fallback: a fallback could land on the very model under trial.
 */
export function benchPin(pin: BenchPin, env: EnvLike = process.env): string {
  const name = BENCH_PIN_SETTINGS[pin];
  const set = env[name]?.trim();
  if (!set) return DEFAULT_BENCH_PIN;
  if (!modelServes('router', set))
    throw new Error(`${name} names a model this product cannot reach or price`);
  return set;
}
