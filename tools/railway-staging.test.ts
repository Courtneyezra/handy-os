import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRailwayContext, type ProjectDefinition, type ServiceNode } from 'railway/iac';
import { PRODUCTION_ENV_KEYS, ProductionConfigError, loadProductionConfig } from '@handy-os/contracts';
import { DESK_PASS_LEASE_MS } from '@handy-os/worker';
import production, {
  FIXED as PRODUCTION_FIXED,
  SHARED as PRODUCTION_SHARED,
} from '../deploy/railway/production/railway';
import { PORTS, SERVICE_NAMES } from '../deploy/railway/services';
import program, {
  FIXED,
  KEPT,
  KEPT_OPTIONAL,
  STAGING_REQUIRED,
  WEBSITE_BUILD,
} from '../deploy/railway/staging/railway';

const root = join(import.meta.dirname, '..');

async function declared(environment = 'staging'): Promise<ProjectDefinition> {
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

/** A service's variables as plain text: a literal as its value, one Railway keeps as `kept`. */
function variables(node: ServiceNode): Record<string, string> {
  return Object.fromEntries(
    Object.entries(node.variables ?? {}).map(([name, value]) => {
      if (value.type === 'literal') return [name, value.value ?? ''];
      if (value.type === 'preserve') return [name, 'kept'];
      throw new Error(`${node.name}.${name} is neither a literal nor a value Railway keeps`);
    }),
  );
}

const kinds = (node: ServiceNode) => Object.values(node.variables ?? {}).map((value) => value.type);

/** What staging's per-service files (`deploy/railway/<service>.json`) held when they were retired. */
const RETIRED = {
  api: {
    dockerfilePath: 'deploy/Dockerfile',
    startCommand: 'node --import ./dist/telemetry.js dist/api.js',
    healthcheckPath: '/ready',
    healthcheckTimeout: 300,
    preDeployCommand: ["/bin/sh -c 'node dist/migrate.js && node dist/bootstrap.js'"],
  },
  worker: {
    dockerfilePath: 'deploy/Dockerfile',
    startCommand: 'node --import ./dist/telemetry.js dist/worker.js',
    healthcheckPath: '/ready',
    healthcheckTimeout: 300,
    preDeployCommand: undefined,
  },
  web: {
    dockerfilePath: 'deploy/Dockerfile',
    startCommand: 'node deploy/railway/web.mjs',
    healthcheckPath: '/ready',
    healthcheckTimeout: 300,
    preDeployCommand: undefined,
  },
  vroom: {
    dockerfilePath: 'deploy/vroom/Dockerfile',
    startCommand: undefined,
    healthcheckPath: '/health',
    healthcheckTimeout: 120,
    preDeployCommand: undefined,
  },
} as const;

/** Invented, staging-shaped values for everything Railway keeps. */
const invented: Record<string, string> = {
  DATABASE_URL: 'postgres://handy:invented@ep-staging-demo.eu-central-1.aws.neon.tech/handy?sslmode=require',
  HANDY_STAGING_DATABASE_HOST: 'ep-staging-demo.eu-central-1.aws.neon.tech',
  HANDY_PRODUCTION_HOST_MARKER: 'ep-prod-marker',
  HANDY_BUSINESS_ID: '22222222-2222-4222-8222-222222222222',
  HANDY_BUSINESS_SLUG: 'invented-staging',
  SITE_ADDRESS: 'web-staging-invented.example.invalid',
  CLERK_AUTHORIZED_PARTIES: 'https://web-staging-invented.example.invalid',
  TWILIO_FROM_NUMBER: '+441632960001',
  RESEND_FROM_EMAIL: 'desk@staging.example.invalid',
  STRIPE_SECRET_KEY: 'sk_test_invented',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_invented',
  CLERK_PUBLISHABLE_KEY: 'pk_test_invented',
  OBJECT_STORAGE_ENDPOINT: 'https://storage.example.invalid',
  OBJECT_STORAGE_BUCKET: 'staging-handy',
  STAGING_ALLOWED_PHONES: '+447700900001, +447700900002',
  STAGING_ALLOWED_EMAILS: 'Tester@example.invalid',
};

describe('staging on Railway', () => {
  it('keeps the existing app services at one replica with restart on failure', async () => {
    const all = await services();
    expect(Object.keys(all).sort()).toEqual([...SERVICE_NAMES, 'staging-demo'].sort());
    for (const name of SERVICE_NAMES) {
      const node = all[name]!;
      expect(node.deploy?.numReplicas, name).toBe(1);
      expect(node.deploy?.restartPolicyType, name).toBe('ON_FAILURE');
      expect(node.deploy?.restartPolicyMaxRetries, name).toBe(3);
      // Service placement and generated addresses remain as Railway has them.
      expect(node.deploy?.multiRegionConfig, name).toBeUndefined();
      expect(node.deploy?.region, name).toBeUndefined();
      expect(node.networking, name).toBeUndefined();
      // No service is pointed back at a per-service config file.
      expect(node.configFile, name).toBeUndefined();
    }
  });

  it('releases api, worker and web from main only once the checks on the commit pass', async () => {
    const all = await services();
    for (const name of ['api', 'worker', 'web']) {
      expect(all[name]?.source, name).toEqual({
        type: 'github',
        repo: 'Courtneyezra/handy-os',
        branch: 'main',
        checkSuites: true,
      });
    }
  });

  it('schedules the staging demo once a morning without a public endpoint, retries or implicit opt-in (milestone 4)', async () => {
    const all = await services();
    const demo = all['staging-demo']!;
    expect(demo.deploy).toEqual({ cronSchedule: '0 7 * * *', numReplicas: 1, restartPolicyType: 'NEVER' });
    expect(demo.networking).toBeUndefined();
    expect(demo.source).toEqual(all.api!.source);
    expect(demo.build).toEqual({ builder: 'DOCKERFILE', dockerfilePath: 'deploy/staging-demo/Dockerfile' });
    expect(demo.variables?.STAGING_DEMO_LOOP).toEqual({ type: 'preserve' });
    expect(demo.variables?.CLERK_SECRET_KEY).toMatchObject({ type: 'reference', output: 'CLERK_SECRET_KEY' });
    expect(demo.variables?.CLERK_SECRET_KEY).toMatchObject({ resource: 'service.api' });
    expect(all.worker!.variables?.STRIPE_PUBLISHABLE_KEY).toEqual({ type: 'preserve' });
  });

  it('keeps both existing buckets in Amsterdam', async () => {
    const buckets = (await declared()).resources?.flat().filter((node) => node.type === 'bucket');
    expect(buckets).toEqual([
      { type: 'bucket', address: 'bucket.staging', name: 'staging', config: { region: 'ams' } },
      { type: 'bucket', address: 'bucket.files', name: 'files', config: { region: 'ams' } },
    ]);
  });

  it('preserves the live model, runtime and seed variables on their services', async () => {
    const all = await services();
    for (const name of ['api', 'worker']) {
      for (const key of ['ANTHROPIC_API_KEY', 'COMMS_MODEL_GATEWAY', 'NODE_ENV']) {
        expect(variables(all[name]!)[key], `${name}.${key}`).toBe('kept');
      }
    }
    for (const key of [
      'STAGING_CLERK_OWNER_SUBJECT',
      'STAGING_CLERK_OPERATOR_SUBJECT',
      'STAGING_CLERK_CONTRACTOR_SUBJECT',
    ]) {
      expect(variables(all.api!)[key], `api.${key}`).toBe('kept');
      expect(variables(all.worker!)).not.toHaveProperty(key);
    }
  });

  it('builds, starts and checks each service exactly as its retired file did', async () => {
    const all = await services();
    for (const [name, was] of Object.entries(RETIRED)) {
      const node = all[name]!;
      expect(node.build, name).toEqual({ builder: 'DOCKERFILE', dockerfilePath: was.dockerfilePath });
      expect(node.deploy?.startCommand, name).toBe(was.startCommand);
      expect(node.deploy?.healthcheckPath, name).toBe(was.healthcheckPath);
      expect(node.deploy?.healthcheckTimeout, name).toBe(was.healthcheckTimeout);
      if (name !== 'api') expect(node.deploy?.preDeployCommand, name).toEqual(was.preDeployCommand);
    }
  });

  it('migrates, bootstraps and seeds before the API alone, with five minutes to do it', async () => {
    const all = await services();
    expect(all.api?.deploy?.preDeployCommand).toEqual([
      "/bin/sh -c 'node dist/migrate.js && node dist/bootstrap.js && node dist/staging-seed.js'",
    ]);
    expect(all.api?.deploy?.preDeployTimeoutSeconds).toBe(300);
    for (const name of ['worker', 'web', 'vroom']) {
      expect(all[name]?.deploy?.preDeployCommand, name).toBeUndefined();
    }
  });

  it("gives the worker the desk's lease to finish its turn, and never overlaps two workers on purpose", async () => {
    const all = await services();
    expect(all.worker?.deploy?.drainingSeconds).toBeGreaterThanOrEqual(DESK_PASS_LEASE_MS / 1000);
    expect(all.worker?.deploy?.drainingSeconds).toBeGreaterThanOrEqual(300);
    expect(all.worker?.deploy?.overlapSeconds).toBe(0);
  });

  it('keeps every variable Railway holds, and writes only the port, the host kind and the private address', async () => {
    const all = await services();
    expect([...Object.keys(FIXED), ...KEPT].sort()).toEqual([...PRODUCTION_ENV_KEYS].sort());
    for (const name of ['api', 'worker'] as const) {
      const given = variables(all[name]!);
      for (const key of PRODUCTION_ENV_KEYS) expect(given, `${name}.${key}`).toHaveProperty(key);
      for (const key of [...KEPT, ...STAGING_REQUIRED, 'VITE_CLERK_PUBLISHABLE_KEY', ...WEBSITE_BUILD]) {
        expect(given[key], `${name}.${key}`).toBe('kept');
      }
      // Nothing secret is a literal: only what is the same for any staging.
      const literals = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== 'kept'));
      expect(literals, name).toEqual({ HANDY_HOST: 'staging', PORT: String(PORTS[name]) });
    }
    // The web service is given no provider secret and no allowlist: it only serves and forwards.
    expect(variables(all.web!)).toEqual({
      VITE_CLERK_PUBLISHABLE_KEY: 'kept',
      ...Object.fromEntries(WEBSITE_BUILD.map((name) => [name, 'kept'])),
      PORT: '8080',
      API_INTERNAL_URL: 'http://api.railway.internal:3000',
    });
    expect(variables(all.vroom!)).toEqual({});
  });

  it('requires the allowlists and the staging database host on the API and the worker', async () => {
    const all = await services();
    expect([...STAGING_REQUIRED].sort()).toEqual([
      'HANDY_STAGING_DATABASE_HOST',
      'STAGING_ALLOWED_EMAILS',
      'STAGING_ALLOWED_PHONES',
    ]);
    for (const name of ['api', 'worker'] as const) {
      for (const key of STAGING_REQUIRED) expect(variables(all[name]!)[key], `${name}.${key}`).toBe('kept');
    }
  });

  it('boots as staging with its allowlist, and refuses to boot without either list', async () => {
    const all = await services();
    const env = (name: 'api' | 'worker', held: Record<string, string> = invented) => {
      const given: Record<string, string> = {};
      for (const [key, value] of Object.entries(variables(all[name]!))) {
        if (value !== 'kept') given[key] = value;
        else if (key in held) given[key] = held[key]!;
        // A variable taken out of `held` is one Railway does not hold: absent from the process.
        else if (!(key in invented)) given[key] = 'invented';
      }
      return given;
    };
    const api = loadProductionConfig(env('api'));
    expect(api.staging).toBe(true);
    expect(api.stagingAllowlist).toEqual({
      phones: ['+447700900001', '+447700900002'],
      emails: ['tester@example.invalid'],
    });
    expect(api.port).toBe(PORTS.api);
    expect(loadProductionConfig(env('worker')).workerPort).toBe(PORTS.worker);

    for (const list of ['STAGING_ALLOWED_PHONES', 'STAGING_ALLOWED_EMAILS']) {
      const without = Object.fromEntries(Object.entries(invented).filter(([key]) => key !== list));
      for (const name of ['api', 'worker'] as const) {
        let refused: unknown;
        try {
          loadProductionConfig(env(name, without));
        } catch (error) {
          refused = error;
        }
        expect(refused, `${name} without ${list}`).toBeInstanceOf(ProductionConfigError);
        expect((refused as ProductionConfigError).missing, `${name} without ${list}`).toEqual([list]);
      }
    }
  });

  it('refuses any environment but staging', async () => {
    await expect(declared('production')).rejects.toThrow(/"staging" environment only/);
    await expect(declared('pr-123')).rejects.toThrow(/"staging" environment only/);
  });

  it('holds nothing of production, and production nothing of staging', async () => {
    const staging = await services();
    const live = byName(
      await production(
        createRailwayContext({ command: 'plan', environment: 'production', projectName: 'invented-project' }),
        (name, definition) => ({ name, ...definition }),
      ),
    );
    // Staging reads no shared variable, so no name can resolve to another environment's value; and
    // production keeps no hand-set value, so nothing of staging's can be carried into it.
    for (const node of Object.values(staging))
      expect(kinds(node), node.name).not.toContain('sharedReference');
    for (const node of Object.values(live)) expect(kinds(node), node.name).not.toContain('preserve');

    // No value production fixes is written in staging's file, and staging's host kind is not production's.
    const stagingLiterals = Object.values(staging).flatMap((node) =>
      Object.values(node.variables ?? {}).flatMap((value) => (value.type === 'literal' ? [value.value] : [])),
    );
    for (const value of Object.values(PRODUCTION_FIXED)) expect(stagingLiterals).not.toContain(value);
    expect(JSON.stringify(await declared())).not.toContain(PRODUCTION_FIXED.SITE_ADDRESS);

    // The allowlists and the staging database host are required here and absent there.
    for (const key of STAGING_REQUIRED) {
      for (const name of ['api', 'worker']) {
        expect(staging[name]?.variables, `staging ${name}.${key}`).toHaveProperty(key);
      }
      for (const node of Object.values(live)) {
        expect(node.variables ?? {}, `production ${node.name}.${key}`).not.toHaveProperty(key);
      }
      expect(PRODUCTION_SHARED as readonly string[]).not.toContain(key);
    }
  });

  it('keeps an optional variable only for the service that is named as holding it', () => {
    expect(Object.keys(KEPT_OPTIONAL).sort()).toEqual([...SERVICE_NAMES].sort());
    for (const [name, optional] of Object.entries(KEPT_OPTIONAL)) {
      // A name here must not shadow one the file already keeps or sets.
      const taken: readonly string[] = [
        ...KEPT,
        ...STAGING_REQUIRED,
        ...Object.keys(FIXED),
        'PORT',
        'VITE_CLERK_PUBLISHABLE_KEY',
        'API_INTERNAL_URL',
      ];
      expect(
        optional.filter((key) => taken.includes(key)),
        name,
      ).toEqual([]);
    }
  });

  it('is evaluated by Node alone, as the Railway CLI does, to the same declaration', async () => {
    // The CLI runs `node --experimental-strip-types` and imports the file by its address.
    const evaluate = (file: string, environment: string) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--experimental-strip-types',
            '--disable-warning=ExperimentalWarning',
            '--input-type=module',
            '--eval',
            `import { pathToFileURL } from 'node:url';
             import { createRailwayContext } from 'railway/iac';
             const mod = await import(pathToFileURL(${JSON.stringify(join(root, file))}).href);
             const ctx = createRailwayContext({ command: 'plan', environment: ${JSON.stringify(environment)}, projectName: 'invented-project' });
             const project = await mod.default(ctx, (name, definition) => ({ name, ...definition }));
             process.stdout.write(JSON.stringify(project));`,
          ],
          { cwd: root, encoding: 'utf8' },
        ),
      ) as ProjectDefinition;
    expect(evaluate('deploy/railway/staging/railway.ts', 'staging')).toEqual(
      JSON.parse(JSON.stringify(await declared())),
    );
    expect(
      Object.keys(byName(evaluate('deploy/railway/production/railway.ts', 'production'))).sort(),
    ).toEqual([...SERVICE_NAMES].sort());
  });

  it('leaves no per-service config file for Railway to read', () => {
    const left = readdirSync(join(root, 'deploy/railway')).filter((name) => /\.(json|toml)$/.test(name));
    expect(left).toEqual([]);
    for (const name of ['railway.json', 'railway.toml'])
      expect(existsSync(join(root, name)), name).toBe(false);
  });

  it('names in its env example exactly what Railway keeps, with no value', () => {
    const lines = readFileSync(join(root, 'deploy/railway/staging/.env.example'), 'utf8').split('\n');
    const assigned = lines.filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
    expect(assigned.map((line) => line.slice(0, line.indexOf('=')))).toEqual([
      ...KEPT,
      ...STAGING_REQUIRED,
      'VITE_CLERK_PUBLISHABLE_KEY',
    ]);
    expect(assigned.every((line) => line.endsWith('='))).toBe(true);
  });
});
