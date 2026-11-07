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

export const SERVICE_NAMES = ['api', 'worker', 'web', 'vroom'] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

export const PORTS = { api: 3000, worker: 3001, web: 8080, vroom: 3000 } as const;

/** Railway's private network: a name under it resolves only inside one project and environment. */
export const privateUrl = (name: ServiceName, port: number) => `http://${name}.railway.internal:${port}`;

const image: BuildConfig = { builder: 'DOCKERFILE', dockerfilePath: 'deploy/Dockerfile' };

/** How each service is built, and the part of its deploy that is the same wherever it runs. */
export const RUN: Record<ServiceName, { build: BuildConfig; deploy: DeployConfig }> = {
  api: {
    build: image,
    deploy: {
      startCommand: 'node --import ./dist/telemetry.js dist/api.js',
      // Railway runs this without a shell, so the `&&` needs one. Migrations, then the business and
      // its senders, once per API deploy; a failure stops the deploy. Never the staging seed.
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
};
