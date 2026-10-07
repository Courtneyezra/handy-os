import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { PRODUCTION_ENV_KEYS } from '@handy-os/contracts';

const root = join(import.meta.dirname, '..');

interface DockerfileInstruction {
  op: string;
  args: string;
}

interface DockerfileStage {
  name: string;
  from: string;
  instructions: DockerfileInstruction[];
}

interface ComposeService {
  image?: string;
  pull_policy?: string;
  build?: { context?: string; dockerfile?: string; args?: Record<string, string> };
  env_file?: string | string[];
  environment?: Record<string, string>;
  command?: string | string[];
  restart?: string | boolean;
  user?: string;
  depends_on?: Record<string, { condition?: string }>;
  healthcheck?: { test?: string | string[] };
  ports?: string[];
  volumes?: string[];
}

interface ComposeFile {
  name?: string;
  services: Record<string, ComposeService>;
  volumes?: Record<string, unknown>;
}

function parseDockerfile(source: string): DockerfileStage[] {
  const logical: string[] = [];
  let pending = '';
  for (const raw of source.split('\n')) {
    const trimmed = raw.trim();
    if (!pending && (trimmed === '' || trimmed.startsWith('#'))) continue;
    if (trimmed.endsWith('\\')) {
      pending += `${trimmed.slice(0, -1).trim()} `;
      continue;
    }
    pending += trimmed;
    logical.push(pending.trim());
    pending = '';
  }
  const stages: DockerfileStage[] = [];
  let current: DockerfileStage | null = null;
  for (const line of logical) {
    const space = line.indexOf(' ');
    const op = (space === -1 ? line : line.slice(0, space)).toUpperCase();
    const args = space === -1 ? '' : line.slice(space + 1).trim();
    if (op === 'FROM') {
      const named = /^(?<image>\S+)(?:\s+AS\s+(?<name>\S+))?$/i.exec(args);
      current = {
        name: named?.groups?.name ?? `stage-${stages.length}`,
        from: named?.groups?.image ?? args,
        instructions: [],
      };
      stages.push(current);
      continue;
    }
    if (!current) throw new Error(`instruction before FROM: ${line}`);
    current.instructions.push({ op, args });
  }
  return stages;
}

function runs(stage: DockerfileStage): string[] {
  return stage.instructions.filter((item) => item.op === 'RUN').map((item) => item.args);
}

function envOf(stage: DockerfileStage): Record<string, string> {
  const found: Record<string, string> = {};
  for (const item of stage.instructions) {
    if (item.op !== 'ENV') continue;
    const eq = item.args.indexOf('=');
    if (eq === -1) continue;
    found[item.args.slice(0, eq)] = item.args.slice(eq + 1);
  }
  return found;
}

function copies(stage: DockerfileStage): string[] {
  return stage.instructions.filter((item) => item.op === 'COPY').map((item) => item.args);
}

function commandOf(service: ComposeService): string {
  if (Array.isArray(service.command)) return service.command.join(' ');
  return service.command ?? '';
}

function workspacePackageJsons(): string[] {
  const found: string[] = [];
  for (const top of ['apps', 'packages']) {
    for (const name of readdirSync(join(root, top))) {
      found.push(`${top}/${name}/package.json`);
    }
  }
  return found.sort();
}

describe('production deploy stack', () => {
  const dockerfile = parseDockerfile(readFileSync(join(root, 'deploy/Dockerfile'), 'utf8'));
  const compose = parse(readFileSync(join(root, 'deploy/docker-compose.yml'), 'utf8'), {
    version: '1.1',
  }) as ComposeFile;

  it('builds one non-root image with a frozen production install', () => {
    expect(dockerfile.map((stage) => stage.name)).toEqual(['build', 'runtime']);
    expect(dockerfile.every((stage) => stage.from.startsWith('node:24'))).toBe(true);

    const build = dockerfile[0]!;
    const runtime = dockerfile[1]!;
    const buildInstall = runs(build).filter((run) => run.includes('pnpm install'));
    expect(buildInstall).toEqual(['pnpm install --frozen-lockfile']);
    expect(runs(build).some((run) => run.includes('test -n "$VITE_CLERK_PUBLISHABLE_KEY"'))).toBe(true);
    expect(
      build.instructions.some((item) => item.op === 'ARG' && item.args === 'VITE_CLERK_PUBLISHABLE_KEY'),
    ).toBe(true);
    expect(envOf(build).VITE_API_BASE_URL).toBe('');

    const prodInstall = runs(runtime).find((run) => run.includes('pnpm install'));
    expect(prodInstall).toContain('node-linker=hoisted');
    expect(prodInstall).toContain('pnpm install --frozen-lockfile --prod');
    expect(prodInstall?.indexOf('node-linker=hoisted')).toBeLessThan(prodInstall?.indexOf('--prod') ?? -1);
    expect(runtime.instructions.filter((item) => item.op === 'USER').map((item) => item.args)).toEqual([
      'handy',
    ]);
    expect(runs(runtime).some((run) => run.includes('--uid 10001') && run.includes('--gid handy'))).toBe(
      true,
    );
    expect(envOf(runtime)).toMatchObject({
      NODE_ENV: 'production',
      HANDY_HOST: 'production',
      HANDY_MIGRATIONS_DIR: '/app/migrations',
    });
    const cmd = runtime.instructions.find((item) => item.op === 'CMD');
    expect(JSON.parse(cmd?.args ?? 'null')).toEqual(['node', 'dist/api.js']);
    const copied = copies(runtime).join('\n');
    expect(copied).toContain('packages/db/migrations /app/migrations');
    expect(copied).toContain('/app/apps/web/dist /srv/web');
    for (const manifest of workspacePackageJsons()) {
      expect(copied, manifest).toContain(manifest);
    }
  });

  it('runs migrate once on one VPS and serves the web app through the official Caddy image', () => {
    expect(compose.name).toBe('handy-os');
    expect(Object.keys(compose.services).sort()).toEqual([
      'api',
      'bootstrap',
      'caddy',
      'migrate',
      'web',
      'worker',
    ]);
    const images = Object.values(compose.services).map((service) => service.image ?? '');
    expect(images.some((image) => /postgres|neon/i.test(image))).toBe(false);
    expect(compose.services.postgres).toBeUndefined();

    const ours = ['migrate', 'bootstrap', 'web', 'api', 'worker'] as const;
    for (const name of ours) {
      expect(compose.services[name]?.image).toBe('handy-os:${HANDY_IMAGE_TAG:-local}');
      expect(compose.services[name]?.pull_policy).toBe('never');
    }
    const built = Object.entries(compose.services).filter(([, service]) => service.build);
    expect(built.map(([name]) => name)).toEqual(['api']);
    expect(built[0]?.[1].build).toMatchObject({
      context: '..',
      dockerfile: 'deploy/Dockerfile',
      args: { VITE_CLERK_PUBLISHABLE_KEY: '${CLERK_PUBLISHABLE_KEY}' },
    });

    expect(compose.services.migrate?.restart).toBe('no');
    expect(commandOf(compose.services.migrate!)).toBe('node dist/migrate.js');
    expect(compose.services.bootstrap?.restart).toBe('no');
    expect(commandOf(compose.services.bootstrap!)).toBe('node dist/bootstrap.js');
    expect(compose.services.bootstrap?.depends_on?.migrate?.condition).toBe('service_completed_successfully');
    expect(compose.services.web?.restart).toBe('no');
    expect(compose.services.web?.user).toBe('root');
    expect(commandOf(compose.services.web!)).toContain('cp -a /srv/web/. /out/');
    expect(compose.services.api?.restart).toBe('unless-stopped');
    expect(compose.services.worker?.restart).toBe('unless-stopped');
    expect(commandOf(compose.services.worker!)).toBe('node dist/worker.js');
    expect(compose.services.api?.depends_on?.bootstrap?.condition).toBe('service_completed_successfully');
    expect(compose.services.worker?.depends_on?.bootstrap?.condition).toBe('service_completed_successfully');
    expect(compose.services.api?.healthcheck?.test).toEqual([
      'CMD',
      'node',
      '/app/deploy/healthcheck.mjs',
      'http://127.0.0.1:3000/ready',
    ]);
    expect(compose.services.worker?.healthcheck?.test).toEqual([
      'CMD',
      'node',
      '/app/deploy/healthcheck.mjs',
      'http://127.0.0.1:3001/ready',
    ]);

    for (const name of ['migrate', 'bootstrap', 'api', 'worker'] as const) {
      expect(compose.services[name]?.env_file).toEqual(['.env']);
    }
    expect(compose.services.web?.env_file).toBeUndefined();
    expect(compose.services.caddy?.image).toBe('caddy:2');
    expect(compose.services.caddy?.build).toBeUndefined();
    expect(compose.services.caddy?.env_file).toBeUndefined();
    expect(compose.services.caddy?.environment).toEqual({ SITE_ADDRESS: '${SITE_ADDRESS}' });
    expect(compose.services.caddy?.ports).toEqual(expect.arrayContaining(['80:80', '443:443']));
    expect(compose.services.caddy?.depends_on?.api?.condition).toBe('service_healthy');
    expect(compose.services.caddy?.depends_on?.web?.condition).toBe('service_completed_successfully');
    expect(compose.services.caddy?.volumes?.some((volume) => volume.includes('Caddyfile'))).toBe(true);
    expect(compose.services.caddy?.volumes?.some((volume) => volume.startsWith('web:'))).toBe(true);
    expect(compose.volumes).toHaveProperty('web');
  });

  it('lists exactly the boot variables in the env example, with no values filled in', () => {
    const lines = readFileSync(join(root, 'deploy/.env.example'), 'utf8').split('\n');
    const assigned = lines.filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
    expect(assigned.map((line) => line.slice(0, line.indexOf('=')))).toEqual([...PRODUCTION_ENV_KEYS]);
    expect(assigned.every((line) => line.endsWith('='))).toBe(true);
  });
});
