/**
 * The page renderer as a server bundle (HAO-1300): one self-contained module the web service loads to
 * draw page records with the website's own layout. It is written beside the pages and never served.
 */
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ENTRY = fileURLToPath(new URL('./seo/record-render.ts', import.meta.url));

export async function buildRecordRenderer(): Promise<string> {
  const result = await build({
    entryPoints: [ENTRY],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    minify: false,
    logLevel: 'silent',
  });
  const [file] = result.outputFiles;
  if (!file) throw new Error('the page renderer bundle came out empty');
  return file.text;
}
