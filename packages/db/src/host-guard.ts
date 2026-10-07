import { productionHostRefusal } from '@handy-os/contracts';

/** Why drizzle-kit must not run here, or null when it may. */
export function guardHost(env: NodeJS.ProcessEnv = process.env): string | null {
  return productionHostRefusal('drizzle-kit', env);
}
