/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--name main] [--api-port 4395] [--web-port 4396]
 *   pnpm bench:playground --key-limit      (reads the staging key's OpenRouter limit; spends nothing)
 * It reaches the first mate's computer over Tailscale (`tailscale ip -4`; BENCH_TAILSCALE_ADDR must be
 * one of its addresses). The staging model key goes from the Railway sign-in into the API's environment
 * only. The bench's exit code RESET_EXIT_CODE means New customer: the data folder is wiped and the API
 * starts again behind the same web server.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  childEnvs,
  claimInstance,
  checkoutRef,
  keyLimit,
  planInstance,
  readStagingKey,
  resetData,
  supervise,
  tailnetAddress,
  type Child,
} from './playground';

const { values } = parseArgs({
  options: {
    ref: { type: 'string', default: 'main' },
    name: { type: 'string', default: 'main' },
    'api-port': { type: 'string', default: '4395' },
    'web-port': { type: 'string', default: '4396' },
    'month-gbp': { type: 'string', default: '100' },
    root: { type: 'string' },
    'key-limit': { type: 'boolean', default: false },
  },
});
if (values['key-limit']) {
  console.log(JSON.stringify(await keyLimit(readStagingKey())));
  process.exit(0);
}
const repo = resolve(import.meta.dirname, '..', '..');
const host = tailnetAddress(process.env.BENCH_TAILSCALE_ADDR);
const monthGbp = Number(values['month-gbp']);
if (!Number.isFinite(monthGbp) || monthGbp < 0 || monthGbp > 100)
  throw new Error('--month-gbp must be a number of pounds from 0 to the approved £100');
const plan = planInstance(resolve(values.root ?? join(repo, 'eval-results', 'playground')), {
  name: values.name!,
  apiPort: Number(values['api-port']),
  webPort: Number(values['web-port']),
});
mkdirSync(plan.folder, { recursive: true });
claimInstance(plan, { ref: values.ref });
const commit = checkoutRef(repo, values.ref!, plan.checkout);
if (!existsSync(join(plan.checkout, 'node_modules')))
  execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
    cwd: plan.checkout,
    stdio: 'inherit',
  });
const key = readStagingKey();
const envs = childEnvs(process.env, key, {
  BENCH_PLAYGROUND: '1',
  BENCH_PERSIST: '1',
  BENCH_DATA_DIR: plan.dataDir,
  BENCH_OUT_DIR: join(plan.folder, 'out'),
  BENCH_COMMIT: commit,
  BENCH_REF: values.ref!,
  BENCH_TAILSCALE_ADDR: host,
  BENCH_API_PORT: String(plan.apiPort),
  BENCH_WEB_PORT: String(plan.webPort),
  BENCH_ORIGIN: `http://${host}:${plan.webPort}`,
  BENCH_MONTH_CAP_GBP: String(monthGbp),
  BENCH_MAX_DAY_GBP: String(monthGbp / 5),
  BENCH_CAP_GBP: String(monthGbp / 5),
  ...(process.env.BENCH_ALLOWED_HOST ? { BENCH_ALLOWED_HOST: process.env.BENCH_ALLOWED_HOST } : {}),
  ...(process.env.BENCH_HTTPS_ORIGIN ? { BENCH_HTTPS_ORIGIN: process.env.BENCH_HTTPS_ORIGIN } : {}),
});
// Each child leads its own process group, so stopping it ends the tsx or vite process under it too.
const run = (bin: string, args: string[], env: NodeJS.ProcessEnv): Child => {
  const child = spawn(join(plan.checkout, 'node_modules', '.bin', bin), args, {
    cwd: plan.checkout,
    env,
    stdio: 'inherit',
    detached: true,
  });
  return {
    kill: (signal) => {
      try {
        process.kill(-child.pid!, signal);
      } catch {
        // already gone
      }
    },
    on: (event, listener) => child.on(event, listener),
  };
};
const until = async (url: string) => {
  for (
    const deadline = Date.now() + 180_000;
    Date.now() < deadline;
    await new Promise((r) => setTimeout(r, 1000))
  )
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
  throw new Error(`${url} did not come up`);
};
const supervisor = supervise({
  startWeb: () => run('vite', ['--config', 'tools/bench/vite.config.ts'], { ...envs.web, BENCH_HOST: host }),
  startApi: () => run('tsx', ['tools/bench/server.ts'], { ...envs.api, BENCH_HOST: '127.0.0.1' }),
  reset: () => resetData(plan.dataDir),
  ready: async () => {
    await until(`http://127.0.0.1:${plan.apiPort}/__bench/fixture`);
    await until(`http://${host}:${plan.webPort}/__bench/fixture`);
    console.log(
      `playground ${plan.name}: ${values.ref} at ${commit.slice(0, 9)} on http://${host}:${plan.webPort}/chat/`,
    );
  },
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void supervisor.stop());
process.exit(await supervisor.done);
