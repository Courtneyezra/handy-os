/**
 * What production's and staging's Railway configs share: how each service is built, started and
 * checked, and where each listens on the private network.
 *
 * Nothing here is a value of either environment. No variable, address, region, restart rule or
 * stop time is set in this file: each environment's own file sets its own
 * (`production/railway.ts`, `staging/railway.ts`).
 *
 * The Railway CLI evaluates those files with Node alone, so this one is imported by its full
 * relative name, `.ts` included, and imports only `railway/iac`.
 */
import type { BuildConfig, DeployConfig } from 'railway/iac';

export const SERVICE_NAMES = ['api', 'worker', 'web', 'vroom', 'osrm'] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

export const PORTS = { api: 3000, worker: 3001, web: 8080, vroom: 3000, osrm: 5000 } as const;

/** Railway's private network: a name under it resolves only inside one project and environment. */
export const privateUrl = (name: ServiceName, port: number) => `http://${name}.railway.internal:${port}`;

const image: BuildConfig = { builder: 'DOCKERFILE', dockerfilePath: 'deploy/Dockerfile' };

/** Shared service defaults; environment configs may override them. */
export const RUN: Record<ServiceName, { build: BuildConfig; deploy: DeployConfig }> = {
  api: {
    build: image,
    deploy: {
      startCommand: 'node --import ./dist/telemetry.js dist/api.js',
      // Railway runs this without a shell, so the `&&` needs one. Migrations, then the business and
      // its senders, once per API deploy; a failure stops the deploy. Staging overrides this command
      // to append its seed; see docs/staging.md.
      preDeployCommand: ["/bin/sh -c 'node dist/migrate.js && node dist/bootstrap.js'"],
      healthcheckPath: '/ready',
      healthcheckTimeout: 300,
    },
  },
  worker: {
    build: image,
    deploy: {
      startCommand: 'node --import ./dist/telemetry.js dist/worker.js',
      healthcheckPath: '/ready',
      healthcheckTimeout: 300,
    },
  },
  web: {
    build: image,
    deploy: {
      startCommand: 'node deploy/railway/web.mjs',
      healthcheckPath: '/ready',
      healthcheckTimeout: 300,
    },
  },
  // The route planner (deploy/vroom). Its image starts it.
  vroom: {
    build: { builder: 'DOCKERFILE', dockerfilePath: 'deploy/vroom/Dockerfile' },
    deploy: { healthcheckPath: '/health', healthcheckTimeout: 120 },
  },
  // The road table (deploy/osrm). Its image starts it.
  osrm: {
    build: { builder: 'DOCKERFILE', dockerfilePath: 'deploy/osrm/Dockerfile' },
    deploy: { healthcheckPath: '/table/v1/driving/-1.15,52.95;-1.14,52.96', healthcheckTimeout: 300 },
  },
};
