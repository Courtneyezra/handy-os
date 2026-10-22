/**
 * The price-list command: its options, and a preview that reads the file and writes nothing (it
 * never opens a database without --apply).
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, parseArgs, PriceListCliError } from './import-price-list';

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const BY = '00000000-0000-4000-8000-000000000002';
const base = ['--business', BUSINESS, '--by', BY, '--supplier', 'selco', '--file', 'prices.csv'];

describe('the price-list command', () => {
  it('reads its options, a renamed column and a group for the whole file', () => {
    expect(parseArgs([...base, '--group', 'timber', '--column', 'sku=Product Code'])).toEqual({
      businessId: BUSINESS,
      by: BY,
      file: 'prices.csv',
      options: { supplier: 'selco', columns: { sku: 'Product Code' }, group: 'timber' },
      apply: false,
    });
  });

  it('refuses an unknown supplier, group, column or a repeated option', () => {
    const refused = (args: string[]) => expect(() => parseArgs(args)).toThrow(PriceListCliError);
    refused([...base.slice(0, 4), '--supplier', 'nobody', '--file', 'x']);
    refused([...base, '--group', 'widgets']);
    refused([...base, '--column', 'price=Net']);
    refused([...base, '--file', 'again.csv']);
    refused(['--business', 'not-a-uuid', '--by', BY, '--supplier', 'selco', '--file', 'x']);
  });

  it('previews a file without a database', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'price-list-'));
    const file = join(dir, 'prices.csv');
    await writeFile(
      file,
      'sku,name,trade_price,category,group\nS-1,Example OSB 18mm,21.40,flooring,sheet\nS-2,,1.00,flooring,sheet\n',
    );
    const report = JSON.parse(await main([...base.slice(0, 6), '--file', file], {}));
    expect(report).toEqual({ preview: true, rows: 2, readable: 1, skipped: { no_name: 1 } });
  });
});
