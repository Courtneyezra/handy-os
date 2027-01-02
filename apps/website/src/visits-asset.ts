/** The counting script as a file of the website: the pinned posthog-js bundled in, under an address that names its content. */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export interface VisitsAsset {
  /** The address it is served at, beginning with a slash. */
  path: string;
  contents: Uint8Array;
}

let asset: Promise<VisitsAsset> | undefined;

export function buildVisitsAsset(): Promise<VisitsAsset> {
  asset ??= build({
    entryPoints: [fileURLToPath(new URL('./visits-client.ts', import.meta.url))],
    bundle: true,
    write: false,
    minify: true,
    format: 'iife',
    target: 'es2020',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  }).then(({ outputFiles: [file] }) => {
    if (!file) throw new Error('the counting script came out empty');
    const hash = createHash('sha256').update(file.contents).digest('hex').slice(0, 8);
    return { path: `/assets/visits-${hash}.js`, contents: file.contents };
  });
  return asset;
}
