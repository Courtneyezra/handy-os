/**
 * Bring a merchant's trade price list (a CSV export from the business's account) onto the price list.
 * A preview by default: it reads the file and says what it would bring in. `--apply` writes the run.
 *
 *   pnpm exec tsx tools/materials/import-price-list.ts \
 *     --business <uuid> --by <operator party uuid> --supplier selco --file prices.csv \
 *     [--category carpentry] [--group timber] [--column "sku=Product Code"]... \
 *     [--exported-at 2026-10-20T09:00:00Z] [--apply]
 *
 * DATABASE_URL names the database. See packages/quoting/README.md, "The materials database".
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  isJobCategory,
  isMaterialSupplier,
  MATERIAL_GROUPS,
  partyActor,
  type MaterialGroup,
} from '@handy-os/contracts';
import { openDatabase } from '@handy-os/db/production';
import {
  importTradePriceList,
  readTradePriceList,
  TRADE_PRICE_LIST_COLUMNS,
  type TradePriceListColumn,
  type TradePriceListOptions,
} from '@handy-os/quoting';

export class PriceListCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PriceListCliError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SINGLE = new Set([
  '--business',
  '--by',
  '--supplier',
  '--file',
  '--category',
  '--group',
  '--exported-at',
]);

export interface PriceListCommand {
  businessId: string;
  by: string;
  file: string;
  options: TradePriceListOptions;
  exportedAt?: Date;
  apply: boolean;
}

export function parseArgs(args: readonly string[]): PriceListCommand {
  const flags = new Map<string, string>();
  const columns: Partial<Record<TradePriceListColumn, string>> = {};
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--apply') {
      apply = true;
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new PriceListCliError(`${arg} needs a value`);
    if (arg === '--column') {
      const at = value.indexOf('=');
      const column = value.slice(0, at) as TradePriceListColumn;
      if (at < 1 || !TRADE_PRICE_LIST_COLUMNS.includes(column) || !value.slice(at + 1).trim())
        throw new PriceListCliError(`--column is <${TRADE_PRICE_LIST_COLUMNS.join('|')}>=<heading>`);
      columns[column] = value.slice(at + 1);
    } else if (SINGLE.has(arg) && !flags.has(arg)) flags.set(arg, value);
    else throw new PriceListCliError(`unknown or repeated option ${arg}`);
  }
  const required = (name: string) => {
    const value = flags.get(name);
    if (!value) throw new PriceListCliError(`${name} is required`);
    return value;
  };
  const businessId = required('--business');
  const by = required('--by');
  if (!UUID.test(businessId) || !UUID.test(by)) throw new PriceListCliError('--business and --by are uuids');
  const supplier = required('--supplier');
  if (!isMaterialSupplier(supplier)) throw new PriceListCliError(`no supplier named ${supplier}`);
  const category = flags.get('--category');
  if (category !== undefined && !isJobCategory(category))
    throw new PriceListCliError(`no job category named ${category}`);
  const group = flags.get('--group');
  if (group !== undefined && !(MATERIAL_GROUPS as readonly string[]).includes(group))
    throw new PriceListCliError(`no material group named ${group}`);
  const exported = flags.get('--exported-at');
  const exportedAt = exported ? new Date(exported) : undefined;
  if (exportedAt && !Number.isFinite(exportedAt.getTime()))
    throw new PriceListCliError('--exported-at is not a time');
  return {
    businessId,
    by,
    file: required('--file'),
    options: {
      supplier,
      columns,
      ...(category ? { category } : {}),
      ...(group ? { group: group as MaterialGroup } : {}),
    },
    ...(exportedAt ? { exportedAt } : {}),
    apply,
  };
}

export async function main(args: readonly string[], env = process.env): Promise<string> {
  const command = parseArgs(args);
  const csv = await readFile(command.file, 'utf8');
  const read = readTradePriceList(csv, command.options);
  if (!command.apply)
    return JSON.stringify({
      preview: true,
      rows: read.rows,
      readable: read.products.length,
      skipped: read.skipped,
    });
  if (!env.DATABASE_URL) throw new PriceListCliError('DATABASE_URL is required');
  const handle = openDatabase(env.DATABASE_URL);
  try {
    const result = await importTradePriceList(
      handle.db,
      { businessId: command.businessId },
      {
        ...command.options,
        csv,
        now: new Date(),
        by: partyActor(command.by),
        ...(command.exportedAt ? { exportedAt: command.exportedAt } : {}),
      },
    );
    return JSON.stringify(result);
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
