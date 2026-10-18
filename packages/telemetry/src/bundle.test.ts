import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('exports application spans after bundled preload startup and flushes from the application', async () => {
  const dir = mkdtempSync(join(process.cwd(), 'packages/telemetry/.telemetry-bundle-'));
  try {
    const node = join(process.cwd(), 'packages/telemetry/src/node.ts');
    const spans = join(process.cwd(), 'packages/telemetry/src/spans.ts');
    writeFileSync(
      join(dir, 'preload.ts'),
      `
      import { startTelemetry } from ${JSON.stringify(node)};
      startTelemetry({ serviceName: 'bundle-test', env: {}, instrument: false,
        exporters: { traces: {
          export(spans, done) { console.log(spans[0].name); done({ code: 0 }); },
          async shutdown() { console.log('flushed'); }
        } }
      });
    `,
    );
    writeFileSync(
      join(dir, 'app.ts'),
      `
      import { span } from ${JSON.stringify(spans)};
      import { shutdownTelemetry } from ${JSON.stringify(node)};
      await span('turn', 'application-turn', () => 42);
      await shutdownTelemetry();
    `,
    );
    await build({
      entryPoints: { preload: join(dir, 'preload.ts'), app: join(dir, 'app.ts') },
      outdir: join(dir, 'out'),
      bundle: true,
      splitting: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
    });
    const output = execFileSync(
      process.execPath,
      ['--import', join(dir, 'out/preload.js'), join(dir, 'out/app.js')],
      { encoding: 'utf8' },
    );
    expect(output.trim().split('\n')).toEqual(['application-turn', 'flushed']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
