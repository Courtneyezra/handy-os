import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRailwayContext, type ProjectDefinition, type ServiceNode } from 'railway/iac';
import { PRODUCTION_ENV_KEYS, loadProductionConfig } from '@handy-os/contracts';
import { DESK_PASS_LEASE_MS } from '@handy-os/worker';
import program, {
  FIXED,
  OPTIONAL_SHARED,
  PORTS,
  REGION,
  SHARED,
  SITE_ADDRESS,
} from '../deploy/railway/production/railway';
import stagingProgram from '../deploy/railway/staging/railway';

const root = join(import.meta.dirname, '..');

async function declared(environment = 'production'): Promise<ProjectDefinition> {
  const ctx = createRailwayContext({ command: 'plan', environment, projectName: 'invented-project' });
  return program(ctx, (name, definition) => ({ name, ...definition }));
}

function byName(project: ProjectDefinition): Record<string, ServiceNode> {
  const found: Record<string, ServiceNode> = {};
  for (const resource of (project.resources ?? []).flat()) {
    if (resource.type === 'service') found[resource.name] = resource;
  }
  return found;
}

const services = async () => byName(await declared());

/** What staging's own file declares (tools/railway-staging.test.ts checks it against the files it replaced). */
async function stagingServices(): Promise<Record<string, ServiceNode>> {
  const ctx = createRailwayContext({
    command: 'plan',
    environment: 'staging',
    projectName: 'invented-staging',
  });
  return byName(await stagingProgram(ctx, (name, definition) => ({ name, ...definition })));
}

/** A service's variables as plain text: a literal as its value, a shared variable as `shared:NAME`. */
function variables(node: ServiceNode): Record<string, string> {
  return Object.fromEntries(
    Object.entries(node.variables ?? {}).map(([name, value]) => {
      if (value.type === 'literal') return [name, value.value ?? ''];
      if (value.type === 'sharedReference') return [name, `shared:${value.name}`];
      throw new Error(`${node.name}.${name} is neither a literal nor a shared variable`);
    }),
  );
}

const stagingNames = (name: string) => name.startsWith('STAGING_') || name.startsWith('HANDY_STAGING_');

describe('production on Railway', () => {
  it('declares the four services, each in Amsterdam, one replica, restarted whenever it stops', async () => {
    const all = await services();
    expect(Object.keys(all).sort()).toEqual(['api', 'vroom', 'web', 'worker']);
    for (const [name, node] of Object.entries(all)) {
      expect(node.deploy?.multiRegionConfig, name).toEqual({ [REGION]: { numReplicas: 1 } });
      expect(node.deploy?.restartPolicyType, name).toBe('ALWAYS');
    }
  });

  // vroom included: the captain kept production's route planner connected and waiting for checks
  // (30 Nov 2026), so applying this file must not disconnect it.
  it('releases all four services from main only once the checks on the commit pass', async () => {
    const all = await services();
    for (const name of ['api', 'worker', 'web', 'vroom']) {
      expect(all[name]?.source, name).toEqual({
        type: 'github',
        repo: 'Courtneyezra/handy-os',
        branch: 'main',
        checkSuites: true,
      });
    }
  });

  it('builds and runs each service exactly as staging does', async () => {
    const all = await services();
    const staging = await stagingServices();
    expect(Object.keys(staging).sort()).toEqual(Object.keys(all).sort());
    for (const [name, config] of Object.entries(staging)) {
      const node = all[name]!;
      expect(config.build?.dockerfilePath, name).toBeTruthy();
      expect(node.build, name).toEqual(config.build);
      expect(node.deploy?.startCommand, name).toBe(config.deploy?.startCommand);
      expect(node.deploy?.healthcheckPath, name).toBe(config.deploy?.healthcheckPath);
      expect(node.deploy?.healthcheckTimeout, name).toBe(config.deploy?.healthcheckTimeout);
    }
    expect(all.api?.deploy?.startCommand).toBe('node --import ./dist/telemetry.js dist/api.js');
    expect(all.worker?.deploy?.startCommand).toBe('node --import ./dist/telemetry.js dist/worker.js');
    expect(all.web?.deploy?.startCommand).toBe('node deploy/railway/web.mjs');
    expect(all.vroom?.deploy?.startCommand).toBeUndefined();
    for (const name of ['api', 'worker', 'web']) expect(all[name]?.deploy?.healthcheckPath).toBe('/ready');
  });

  it('migrates and bootstraps before the API alone, and never seeds', async () => {
    const all = await services();
    // The same command tools/railway-predeploy.test.ts runs: migrate, then bootstrap, in a shell.
    expect(all.api?.deploy?.preDeployCommand).toEqual([
      "/bin/sh -c 'node dist/migrate.js && node dist/bootstrap.js'",
    ]);
    expect(all.api?.deploy?.preDeployCommand).not.toEqual(
      (await stagingServices()).api?.deploy?.preDeployCommand,
    );
    expect(all.api?.deploy?.preDeployCommand?.join(' ')).not.toContain('seed');
    for (const name of ['worker', 'web', 'vroom']) {
      expect(all[name]?.deploy?.preDeployCommand, name).toBeUndefined();
    }
  });

  it("gives the worker the desk's lease to finish its turn, and never overlaps two releases on purpose", async () => {
    const all = await services();
    expect(all.worker?.deploy?.drainingSeconds).toBeGreaterThanOrEqual(DESK_PASS_LEASE_MS / 1000);
    expect(all.worker?.deploy?.drainingSeconds).toBeGreaterThanOrEqual(300);
    for (const name of ['api', 'worker', 'web']) expect(all[name]?.deploy?.overlapSeconds, name).toBe(0);
  });

  it('puts the one public address on the web service, and reaches the others privately', async () => {
    const all = await services();
    expect(SITE_ADDRESS).toBe('my.handyservices.app');
    // Railway refuses a custom domain in a config file: the address is added in the dashboard.
    expect(all.web?.networking?.customDomains).toBeUndefined();
    for (const name of ['api', 'worker', 'vroom']) expect(all[name]?.networking, name).toBeUndefined();
    for (const [name, port] of Object.entries(PORTS)) {
      expect(variables(all[name]!).PORT, name).toBe(String(port));
    }
    expect(variables(all.web!)).toEqual({
      PORT: '8080',
      API_INTERNAL_URL: 'http://api.railway.internal:3000',
      WORKER_INTERNAL_URL: 'http://worker.railway.internal:3001',
      VITE_CLERK_PUBLISHABLE_KEY: 'shared:CLERK_PUBLISHABLE_KEY',
      WEBSITE_ADDRESS: 'handyservices.app',
      SITE_ADDRESS: 'my.handyservices.app',
      WEBSITE_BRAND_NAME: 'shared:HANDY_BUSINESS_TRADING_NAME',
      WEBSITE_STREET_ADDRESS: '75 Holden St, Radford, NG7 3QH',
      WEBSITE_PROFILE_URL:
        'https://www.google.com/maps/search/?api=1&query=Handy+Services+75+Holden+St+Radford+NG7+3QH',
      WEBSITE_INSTAGRAM_URL: 'https://www.instagram.com/handymannottingham/',
      WEBSITE_MAIN_NUMBER: 'shared:TWILIO_FROM_NUMBER',
      WEBSITE_BUSINESS_ID: 'shared:HANDY_BUSINESS_ID',
      WEBSITE_POSTHOG_KEY: 'shared:WEBSITE_POSTHOG_KEY',
      WEBSITE_POSTHOG_HOST: 'https://us.i.posthog.com',
      WEBSITE_INDEXABLE: 'true',
      VITE_POSTHOG_KEY: 'shared:WEBSITE_POSTHOG_KEY',
      VITE_POSTHOG_HOST: 'https://us.i.posthog.com',
    });
    expect(variables(all.worker!).HANDY_VROOM_URL).toBe('http://vroom.railway.internal:3000');
  });

  it('gives the API and the worker the whole boot contract, holding no value that is not fixed', async () => {
    const all = await services();
    expect([...Object.keys(FIXED), ...SHARED].sort()).toEqual([...PRODUCTION_ENV_KEYS].sort());
    for (const name of ['api', 'worker'] as const) {
      const given = variables(all[name]!);
      for (const key of PRODUCTION_ENV_KEYS) expect(given, `${name}.${key}`).toHaveProperty(key);
      expect(given).toMatchObject({
        HANDY_HOST: 'production',
        SITE_ADDRESS: 'my.handyservices.app',
        CLERK_AUTHORIZED_PARTIES: 'https://my.handyservices.app',
        VITE_CLERK_PUBLISHABLE_KEY: 'shared:CLERK_PUBLISHABLE_KEY',
      });
      for (const key of [...SHARED, ...OPTIONAL_SHARED]) expect(given[key], key).toBe(`shared:${key}`);
      // Everything else is a literal this file may hold: nothing secret, nothing of staging's.
      const literals = Object.keys(given).filter((key) => !given[key]!.startsWith('shared:'));
      expect(literals.sort()).toEqual(
        [
          ...Object.keys(FIXED),
          'WEBSITE_ADDRESS',
          'WEBSITE_STREET_ADDRESS',
          'WEBSITE_PROFILE_URL',
          'WEBSITE_INSTAGRAM_URL',
          'WEBSITE_POSTHOG_HOST',
          'WEBSITE_INDEXABLE',
          'PORT',
          ...(name === 'worker' ? ['HANDY_VROOM_URL'] : []),
        ].sort(),
      );
      expect(Object.keys(given).filter(stagingNames), name).toEqual([]);
    }
  });

  it('boots: the fixed values with production-shaped secrets pass the boot check on each port', async () => {
    const all = await services();
    const invented: Record<string, string> = {
      DATABASE_URL:
        'postgres://handy:invented@ep-prod-marker.eu-central-1.aws.neon.tech/handy?sslmode=require',
      HANDY_PRODUCTION_HOST_MARKER: 'ep-prod-marker',
      HANDY_BUSINESS_ID: '11111111-1111-4111-8111-111111111111',
      HANDY_BUSINESS_SLUG: 'invented-handy',
      TWILIO_FROM_NUMBER: '+441632960000',
      RESEND_FROM_EMAIL: 'desk@handy.example.invalid',
      STRIPE_SECRET_KEY: 'rk_live_invented',
      STRIPE_PUBLISHABLE_KEY: 'pk_live_invented',
      CLERK_PUBLISHABLE_KEY: 'pk_live_invented',
      OBJECT_STORAGE_ENDPOINT: 'https://storage.example.invalid',
      OBJECT_STORAGE_BUCKET: 'handy-production',
    };
    const env = (name: 'api' | 'worker') =>
      Object.fromEntries(
        Object.entries(variables(all[name]!)).map(([key, value]) => [
          key,
          value.startsWith('shared:') ? (invented[value.slice('shared:'.length)] ?? 'invented') : value,
        ]),
      );
    const api = loadProductionConfig(env('api'));
    expect(api.staging).toBe(false);
    expect(api.stagingAllowlist).toBeUndefined();
    expect([api.port, api.publicBaseUrl]).toEqual([PORTS.api, 'https://my.handyservices.app']);
    // The worker listens where Railway probes it and where the web service looks for it.
    expect(loadProductionConfig(env('worker')).workerPort).toBe(PORTS.worker);
  });

  it('refuses any environment but production', async () => {
    await expect(declared('staging')).rejects.toThrow(/"production" environment only/);
    await expect(declared('pr-123')).rejects.toThrow(/"production" environment only/);
  });

  it('lists exactly the shared variables in its env example, with no value and nothing of staging', () => {
    const lines = readFileSync(join(root, 'deploy/railway/production/.env.example'), 'utf8').split('\n');
    const assigned = lines.filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
    expect(assigned.map((line) => line.slice(0, line.indexOf('=')))).toEqual([...SHARED]);
    expect(assigned.every((line) => line.endsWith('='))).toBe(true);
    const named = assigned.map((line) => line.slice(0, line.indexOf('=')));
    expect(named.filter(stagingNames)).toEqual([]);
  });
});
