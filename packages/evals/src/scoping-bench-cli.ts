/**
 * Rebuilds the scoping benchmark's manifest from its sources (`pnpm evals:scoping-bench`). It lives apart from
 * scoping-bench.ts because the bundled API imports that module, and a module that writes on load would run at boot.
 */
import fs from 'node:fs';
import { buildScopingBench, SCOPING_BENCH_DIR, SCOPING_BENCH_MANIFEST } from './scoping-bench';

fs.mkdirSync(SCOPING_BENCH_DIR, { recursive: true });
fs.writeFileSync(SCOPING_BENCH_MANIFEST, `${JSON.stringify(buildScopingBench(), null, 2)}\n`);
