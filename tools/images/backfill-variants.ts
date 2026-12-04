/**
 * Make the web-sized copies (`IMAGE_VARIANTS` and `VIDEO_CLIP` in @handy-os/contracts) that one
 * business's confirmed files lack: of its work examples (the gallery's and the hero among them), a
 * gallery video's poster and preview clip among those, of its handymen's quote-page photos and
 * scenes, and of its team's photos. Until it runs, the quote page shows the originals, as it did.
 *
 *   DATABASE_URL=... FILE_STORE_ENDPOINT=... (the file store's four variables) \
 *     pnpm exec tsx tools/images/backfill-variants.ts --business <uuid>
 *
 * Safe to run again: a file that has its copies is skipped. Prints what it made and what it could
 * not (a file the encoder cannot read keeps showing its original). Videos need ffmpeg.
 */
import { pathToFileURL } from 'node:url';
import { isUuid, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { openDatabase } from '@handy-os/db/production';
import { backfillImageVariants, objectStoreFromEnv } from '@handy-os/orchestration';

export class BackfillCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackfillCliError';
  }
}

export function parseArgs(args: readonly string[]): { businessId: string } {
  const at = args.indexOf('--business');
  const businessId = at >= 0 ? args[at + 1] : undefined;
  if (!businessId || !isUuid(businessId) || args.length !== 2)
    throw new BackfillCliError('usage: backfill-variants.ts --business <uuid>');
  return { businessId: businessId.toLowerCase() };
}

export async function main(args: readonly string[], env = process.env): Promise<string> {
  const { businessId } = parseArgs(args);
  if (!env.DATABASE_URL) throw new BackfillCliError('DATABASE_URL is required');
  const store = objectStoreFromEnv(env);
  const handle = openDatabase(env.DATABASE_URL);
  try {
    const report = await withBusiness(handle.db, { businessId }, (scope) =>
      backfillImageVariants(scope, store, systemActor('image_variants')),
    );
    return JSON.stringify(report);
  } finally {
    await handle.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv.slice(2)).then(
    (report) => console.log(report),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
