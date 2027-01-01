/**
 * The operator program's entry point, in the image as `dist/operator.js`. The arguments are read
 * before the environment, so a bad command is refused without a database being opened. Exit codes:
 * 0 done (or a preview), 1 a failure, 2 a refusal, 3 the preflight found unresolved turns.
 */
import { modelLayer } from '@handy-os/agents';
import { loadProductionConfig, reportAndExit } from '@handy-os/contracts';
import { postcodeLocations } from '@handy-os/desk';
import { openDatabase } from '@handy-os/db/production';
import { documentStoreFromObjectStore, s3ObjectStore } from '@handy-os/money';
import { readFile, writeFile } from 'node:fs/promises';
import { liveChannels, livePayments } from './live-deps';
import { OperatorRefusal, parseOperatorArgs, runOperator, type OperatorDeps } from './operator-commands';

/** The money commands' live deps: the commands that only read or write rows get none. */
function moneyDeps(config: ReturnType<typeof loadProductionConfig>): OperatorDeps {
  const payments = livePayments(config);
  return {
    ...(payments ? { payments } : {}),
    notices: { providers: liveChannels(config) },
    invoicePdf: {
      documents: documentStoreFromObjectStore(s3ObjectStore(config.objectStorage)),
      publicBaseUrl: config.publicBaseUrl,
    },
    webBaseUrl: config.webBaseUrl,
  };
}

async function main(): Promise<number> {
  const request = parseOperatorArgs(process.argv.slice(2));
  const config = {
    ...loadProductionConfig(process.env),
    postcodeLocations: postcodeLocations(process.env.HANDY_POSTCODE_LOCATIONS),
  };
  const handle = openDatabase(config.databaseUrl);
  try {
    return await runOperator(
      handle.db,
      config,
      request,
      (line) => console.log(line),
      // Only the import touches the file store.
      request.command === 'feed-import'
        ? { store: s3ObjectStore(config.objectStorage), readFile: (path) => readFile(path, 'utf8') }
        : request.command === 'lines-refile'
          ? {
              client: modelLayer(),
              readFile: (path) => readFile(path, 'utf8'),
              writeFile: (path, text) => writeFile(path, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' }),
            }
          : request.command === 'feed-seed'
            ? { readFile: (path) => readFile(path, 'utf8') }
            : request.command === 'balance-present' ||
                request.command === 'job-refund' ||
                request.command === 'job-cancel' ||
                request.command === 'invoice-void'
              ? moneyDeps(config)
              : {},
    );
  } finally {
    await handle.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (!(error instanceof OperatorRefusal)) reportAndExit(error);
    console.error(`refused: ${error.message}`);
    process.exit(2);
  },
);
