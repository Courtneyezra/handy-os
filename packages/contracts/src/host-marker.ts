/**
 * Production refusal by host marker, for every tool that is not the live process.
 *
 * The production machine sets `HANDY_HOST=production`. The production database host carries
 * the fragment in `HANDY_PRODUCTION_HOST_MARKER` (the Neon endpoint id the founder chooses).
 * A tool built for tests or local development calls `refuseProductionHost` before it does
 * anything, and stops when either of those is true, and also when `NODE_ENV` is `production`:
 * that last check is the one the stub auth provider already made, kept here so every such tool
 * refuses the same way.
 *
 * A marker shorter than eight characters is ignored. A one-letter value would match every host.
 */

export const HANDY_HOST_ENV = 'HANDY_HOST';
export const PRODUCTION_HOST = 'production';
export const PRODUCTION_HOST_MARKER_ENV = 'HANDY_PRODUCTION_HOST_MARKER';
export const DATABASE_URL_ENV = 'DATABASE_URL';
export const PRODUCTION_HOST_MARKER_MIN = 8;

export class ProductionHostRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProductionHostRefusal';
  }
}

type Env = Record<string, string | undefined>;

/** The host of a postgres URL, or null when the value is not a URL or has no host. */
export function databaseHost(databaseUrl: string): string | null {
  try {
    const host = new URL(databaseUrl).hostname;
    return host || null;
  } catch {
    return null;
  }
}

/**
 * Why `tool` must not run, or null when it may. `env` is the process environment the tool was
 * started with; tests pass their own.
 */
export function productionHostRefusal(tool: string, env: Env): string | null {
  const onProduction = env.NODE_ENV === PRODUCTION_HOST || env[HANDY_HOST_ENV]?.trim() === PRODUCTION_HOST;
  if (onProduction) {
    return `${tool} is for tests and local development, never production`;
  }
  const marker = env[PRODUCTION_HOST_MARKER_ENV]?.trim() ?? '';
  const databaseUrl = env[DATABASE_URL_ENV]?.trim() ?? '';
  if (marker.length < PRODUCTION_HOST_MARKER_MIN || !databaseUrl) return null;
  const host = databaseHost(databaseUrl);
  if (host && host.includes(marker)) {
    return `${tool} is for tests and local development, never production: database host ${host} carries ${PRODUCTION_HOST_MARKER_ENV}`;
  }
  return null;
}

function processEnv(): Env {
  const proc = (globalThis as { process?: { env?: Env } }).process;
  return proc?.env ?? {};
}

/** Stop `tool` when this environment is the production host. */
export function refuseProductionHost(tool: string, env: Env = processEnv()): void {
  const reason = productionHostRefusal(tool, env);
  if (reason) throw new ProductionHostRefusal(reason);
}
