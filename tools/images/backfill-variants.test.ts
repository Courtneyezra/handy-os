import { describe, expect, it } from 'vitest';
import { BackfillCliError, main, parseArgs } from './backfill-variants';

describe('the image copies backfill', () => {
  it('takes one business by its id, and nothing else', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(parseArgs(['--business', id])).toEqual({ businessId: id });
    expect(() => parseArgs([])).toThrow(BackfillCliError);
    expect(() => parseArgs(['--business', 'not-a-uuid'])).toThrow(BackfillCliError);
    expect(() => parseArgs(['--business', id, '--apply'])).toThrow(BackfillCliError);
  });

  it('needs a database to run against', async () => {
    await expect(
      main(['--business', '00000000-0000-4000-8000-000000000001'], { DATABASE_URL: '' }),
    ).rejects.toThrow('DATABASE_URL is required');
  });
});
