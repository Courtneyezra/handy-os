import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from './cli';

afterEach(() => vi.unstubAllEnvs());

it.each([0, 63, 100, 63.5])('validates agreed share %s before connecting', async (share) => {
  const directory = await mkdtemp(resolve('tools/cutover/.cli-test-'));
  try {
    const shares = resolve(directory, 'shares.json');
    await writeFile(shares, JSON.stringify({ 'synthetic-quote': share }));
    vi.stubEnv('SOURCE_DATABASE_URL', '');
    vi.stubEnv('DATABASE_URL', '');
    await expect(
      main([
        '--business',
        'synthetic-business',
        '--approver',
        'synthetic-approver',
        '--cutover-at',
        '2026-10-09T00:00:00Z',
        '--report',
        resolve(directory, 'report.json'),
        '--agreed-labour-shares',
        shares,
      ]),
    ).rejects.toThrow(
      Number.isInteger(share)
        ? 'SOURCE_DATABASE_URL and DATABASE_URL are required'
        : 'agreed labour shares must map source quote ids to percentages',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
