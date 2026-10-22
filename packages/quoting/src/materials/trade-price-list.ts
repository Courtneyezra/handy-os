/**
 * A merchant's trade price list, as a CSV file: the adapter for the bulky groups' suppliers (Travis
 * Perkins, Jewson, Selco), whose trade prices sit behind the business's own account and come out of
 * it as an export rather than a scrape. Any merchant's export fits: its column names are mapped to
 * the ones read here, and a category or group the file does not carry can be given for the whole file.
 *
 * Columns read (the defaults; each can be renamed):
 *
 *   sku               the merchant's item number                       required
 *   name              what it is                                       required
 *   trade_price       one unit's trade cost ex VAT, in pounds          required
 *   unit              what one unit is: a length, a sheet, a bag
 *   price_inc_vat     one unit's price with VAT, in pounds
 *   category          the job category it is priced under              required, or given for the file
 *   group             the material group                               required, or given for the file
 *   brand, url, supplier_category
 */
import {
  isJobCategory,
  JOB_CATEGORIES,
  MATERIAL_GROUPS,
  type JobCategory,
  type MaterialGroup,
  type MaterialSupplier,
} from '@handy-os/contracts';
import { countSkip, type SkipCounts, type SupplierProduct } from './catalogue-import';

export const TRADE_PRICE_LIST_COLUMNS = [
  'sku',
  'name',
  'trade_price',
  'unit',
  'price_inc_vat',
  'category',
  'group',
  'brand',
  'url',
  'supplier_category',
] as const;
export type TradePriceListColumn = (typeof TRADE_PRICE_LIST_COLUMNS)[number];

export interface TradePriceListOptions {
  supplier: MaterialSupplier;
  /** The file's header for a column, where it is not the column's own name. Matched ignoring case. */
  columns?: Partial<Record<TradePriceListColumn, string>>;
  /** For a file that does not say: every row's job category or group. A row's own value wins. */
  category?: JobCategory;
  group?: MaterialGroup;
}

export interface TradePriceListRead {
  products: SupplierProduct[];
  skipped: SkipCounts;
  rows: number;
}

export class TradePriceListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TradePriceListError';
  }
}

/** RFC 4180 rows: quoted fields, doubled quotes inside them, CRLF or LF. A blank line is no row. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  for (; i < text.length; i += 1) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') endRow();
    else if (c === '\r') {
      if (text[i + 1] !== '\n') endRow();
    } else field += c;
  }
  if (quoted) throw new TradePriceListError('the file ends inside a quoted field');
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/** "£1,234.50", "12.3", "7" in pounds to pence; null when it is not a price. */
export function poundsToPence(value: string | undefined): number | null {
  if (value === undefined) return null;
  const cleaned = value.trim().replace(/^£/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, fraction = ''] = cleaned.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

const isGroup = (value: string): value is MaterialGroup =>
  (MATERIAL_GROUPS as readonly string[]).includes(value);

/** Read a trade price list into price-list materials, counting the rows it leaves out and why. */
export function readTradePriceList(text: string, options: TradePriceListOptions): TradePriceListRead {
  const [header, ...body] = parseCsv(text);
  if (!header) throw new TradePriceListError('the file is empty');
  const headings = header.map((h) => h.trim().toLowerCase());
  const index = {} as Record<TradePriceListColumn, number>;
  for (const column of TRADE_PRICE_LIST_COLUMNS) {
    const heading = (options.columns?.[column] ?? column).trim().toLowerCase();
    index[column] = headings.indexOf(heading);
  }
  for (const required of ['sku', 'name', 'trade_price'] as const)
    if (index[required] < 0)
      throw new TradePriceListError(`the file has no ${options.columns?.[required] ?? required} column`);
  if (index.category < 0 && !options.category)
    throw new TradePriceListError(
      `the file has no category column and none was given (${JOB_CATEGORIES.length} to choose from)`,
    );
  if (index.group < 0 && !options.group)
    throw new TradePriceListError('the file has no group column and none was given');

  const skipped: SkipCounts = {};
  const products: SupplierProduct[] = [];
  const cell = (row: string[], column: TradePriceListColumn): string | undefined => {
    const at = index[column];
    const value = at >= 0 ? row[at]?.trim() : undefined;
    return value ? value : undefined;
  };
  for (const row of body) {
    const sku = cell(row, 'sku');
    const name = cell(row, 'name');
    if (!sku) {
      countSkip(skipped, 'no_item_number');
      continue;
    }
    if (!name) {
      countSkip(skipped, 'no_name');
      continue;
    }
    const unitCostPence = poundsToPence(cell(row, 'trade_price'));
    if (unitCostPence === null) {
      countSkip(skipped, 'no_trade_price');
      continue;
    }
    const category = cell(row, 'category') ?? options.category;
    if (!isJobCategory(category)) {
      countSkip(skipped, 'unknown_category');
      continue;
    }
    const group = cell(row, 'group')?.toLowerCase() ?? options.group;
    if (!group || !isGroup(group)) {
      countSkip(skipped, 'unknown_group');
      continue;
    }
    const url = cell(row, 'url');
    products.push({
      supplier: options.supplier,
      supplierItemNumber: sku.toUpperCase().slice(0, 64),
      name: name.slice(0, 300),
      category,
      group,
      unitCostPence,
      unitLabel: cell(row, 'unit')?.slice(0, 40) ?? null,
      priceIncVatPence: poundsToPence(cell(row, 'price_inc_vat')),
      brand: cell(row, 'brand')?.slice(0, 160) ?? null,
      supplierCategory: cell(row, 'supplier_category')?.slice(0, 160) ?? null,
      supplierUrl: url && /^https:\/\//.test(url) ? url : null,
    });
  }
  return { products, skipped, rows: body.length };
}
