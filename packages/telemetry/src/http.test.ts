import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('redacts bearer paths on exported HTTP spans while preserving ordinary paths', async () => {
  const token = 'invented-bearer-token';
  const paths = [
    '/public/v1/quotes/' + token,
    '/public/v1/quotes/' + token + '/open',
    '/public/v1/quotes/' + token + '/checkout',
    '/public/v1/quotes/' + token + '/extra-work/accept',
    '/public/v1/quotes/' + token + '/date-change/confirm',
    '/prefix/public/v1/quotes/' + token + '/cancel?view=summary',
    '/q/' + token,
    '/q/' + token + '/preview.png',
    '/prefix/q/' + token + '/preview.png',
    '/public/v1/invoices/' + token + '.pdf',
    '/prefix/public/v1/invoices/' + token + '.pdf?download=1',
    '/internal/v1/website-pages/00000000-0000-4000-8000-0000000000aa/preview/' + token,
    '/internal/v1/website-pages/00000000-0000-4000-8000-0000000000aa',
    '/health?ready=1',
    '/public/v1/quotes-extra/ordinary',
    '/ordinary/invoices/document.pdf',
  ];
  const dir = mkdtempSync(join(process.cwd(), 'packages/telemetry/.telemetry-http-'));
  try {
    writeFileSync(
      join(dir, 'run.ts'),
      `
      import { startTelemetry, shutdownTelemetry } from ${JSON.stringify(join(process.cwd(), 'packages/telemetry/src/node.ts'))};
      import { trace } from '@opentelemetry/api';
      import { createRequire } from 'node:module';
      const finished = [];
      let flushed = false;
      startTelemetry({ serviceName: 'http-test', env: {}, exporters: { traces: {
        export(spans, done) {
          finished.push(...spans.map(span => ({ name: span.name, attributes: span.attributes, kind: span.kind })));
          done({ code: 0 });
        },
        async shutdown() { flushed = true; }
      } } });
      const { createServer, get } = createRequire(import.meta.url)('node:http');
      const server = createServer((_req, res) => res.end('ok'));
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const origin = 'http://127.0.0.1:' + server.address().port;
      for (const path of ${JSON.stringify(paths)}) {
        await new Promise((resolve, reject) => {
          get(origin + path, res => { res.resume(); res.on('end', resolve); }).on('error', reject);
        });
        const span = trace.getTracer('url-representations').startSpan('GET ' + path, {
          attributes: { 'url.path': path, 'url.full': origin + path, 'http.target': path, 'http.url': origin + path }
        });
        span.end();
      }
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await shutdownTelemetry();
      console.log(JSON.stringify({ finished, flushed }));
      `,
    );
    await build({
      entryPoints: [join(dir, 'run.ts')],
      outdir: join(dir, 'out'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
    });
    const output = execFileSync(process.execPath, [join(dir, 'out/run.js')], {
      encoding: 'utf8',
      env: { ...process.env, OTEL_SEMCONV_STABILITY_OPT_IN: 'http/dup' },
    });
    const result = JSON.parse(output) as {
      finished: Array<{ name: string; kind: number; attributes: Record<string, unknown> }>;
      flushed: boolean;
    };
    expect(result.flushed).toBe(true);
    expect(JSON.stringify(result.finished)).not.toContain(token);
    const incoming = result.finished.filter((span) => span.kind === 1);
    expect(incoming).toHaveLength(paths.length);
    for (let i = 0; i < paths.length; i++) {
      const expected = paths[i]!.replace(token, ':token');
      expect(incoming[i]!.attributes['url.path']).toBe(expected.split('?')[0]);
      const representations = result.finished.find((span) => span.name === 'GET ' + expected);
      expect(representations?.attributes).toMatchObject({
        'url.path': expected,
        'url.full': expect.stringContaining(expected),
        'http.target': expected,
        'http.url': expect.stringContaining(expected),
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
