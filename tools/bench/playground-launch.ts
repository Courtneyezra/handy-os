/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--name main] [--api-port 4395] [--web-port 4396]
 * It reaches the first mate's computer over Tailscale (BENCH_TAILSCALE_ADDR, else `tailscale ip -4`).
 * The staging model key goes straight from the Railway sign-in into the children's environment.
 * Exit code RESET_EXIT_CODE from the bench means New customer: wipe its data folder and start again.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  RESET_EXIT_CODE,
  checkBind,
  checkoutRef,
  planInstance,
  readStagingKey,
  resetData,
} from './playground';

const { values } = parseArgs({
  options: {
    ref: { type: 'string', default: 'main' },
    name: { type: 'string', default: 'main' },
    'api-port': { type: 'string', default: '4395' },
    'web-port': { type: 'string', default: '4396' },
    'month-gbp': { type: 'string', default: '100' },
    root: { type: 'string' },
  },
});
const repo = resolve(import.meta.dirname, '..', '..');
const tailscale =
  process.env.BENCH_TAILSCALE_ADDR ??
  execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).split('\n')[0]!.trim();
const host = checkBind(tailscale, tailscale);
const monthGbp = Number(values['month-gbp']);
if (!(monthGbp >= 0)) throw new Error('--month-gbp must be a number of pounds');
const plan = planInstance(values.root ?? join(repo, 'eval-results', 'playground'), {
  name: values.name!,
  apiPort: Number(values['api-port']),
  webPort: Number(values['web-port']),
});
mkdirSync(plan.folder, { recursive: true });
const commit = checkoutRef(repo, values.ref!, plan.checkout);
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: plan.checkout, stdio: 'inherit' });
sh('pnpm', ['install', '--frozen-lockfile', '--prefer-offline']);
writeFileSync(
  join(plan.folder, 'instance.json'),
  JSON.stringify({ pid: process.pid, ref: values.ref, commit, apiPort: plan.apiPort, webPort: plan.webPort }),
);
const env = {
  ...process.env,
  OPENROUTER_API_KEY: readStagingKey(),
  BENCH_PLAYGROUND: '1',
  BENCH_PERSIST: '1',
  BENCH_DATA_DIR: plan.dataDir,
  BENCH_COMMIT: commit,
  BENCH_REF: values.ref!,
  BENCH_TAILSCALE_ADDR: tailscale,
  BENCH_API_PORT: String(plan.apiPort),
  BENCH_WEB_PORT: String(plan.webPort),
  BENCH_ORIGIN: `http://${host}:${plan.webPort}`,
  BENCH_MONTH_CAP_GBP: String(monthGbp),
  BENCH_MAX_DAY_GBP: String(monthGbp / 5),
  BENCH_CAP_GBP: String(monthGbp / 5),
};
console.log(
  `playground ${plan.name}: ${values.ref} at ${commit.slice(0, 9)} on http://${host}:${plan.webPort}/chat/`,
);

let stopping = false;
let children: ChildProcess[] = [];
const start = () => {
  const api = spawn('pnpm', ['bench:api'], {
    cwd: plan.checkout,
    env: { ...env, BENCH_HOST: '127.0.0.1' },
    stdio: 'inherit',
  });
  const web = spawn('pnpm', ['bench:web'], {
    cwd: plan.checkout,
    env: { ...env, BENCH_HOST: host },
    stdio: 'inherit',
  });
  children = [api, web];
  api.on('exit', (code) => {
    web.kill('SIGTERM');
    if (stopping) return;
    if (code === RESET_EXIT_CODE) {
      resetData(plan.dataDir);
      return start();
    }
    process.exit(code ?? 1);
  });
};
const stop = () => {
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
start();
