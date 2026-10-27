/** Keep the fixture host, proxy, payment redirects and browser on the same loopback ports. */
function port(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 1024 || Number(value) > 65535)
    throw new Error(`${name} must be an integer between 1024 and 65535`);
  return Number(value);
}

export const webPort = port('HANDY_E2E_WEB_PORT', 4173);
export const apiPort = port('HANDY_E2E_API_PORT', 4174);
export const productionPort = port('HANDY_E2E_PRODUCTION_PORT', 4175);
if (new Set([webPort, apiPort, productionPort]).size !== 3)
  throw new Error('HANDY_E2E_WEB_PORT, HANDY_E2E_API_PORT and HANDY_E2E_PRODUCTION_PORT must differ');
export const webOrigin = `http://127.0.0.1:${webPort}`;
export const apiOrigin = `http://127.0.0.1:${apiPort}`;
export const productionOrigin = `http://127.0.0.1:${productionPort}`;
