import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PROCESSORS } from './processors';

const REGISTER = fileURLToPath(new URL('../../../docs/compliance/processors.md', import.meta.url));

describe('the processor register', () => {
  const page = fs.readFileSync(REGISTER, 'utf8');
  const rows = page.split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| ---'));

  it('lists every processor in the data, once, and nothing the data does not hold', () => {
    const names = rows.slice(1).map((row) => row.split('|')[1]!.trim());
    expect(names).toEqual(PROCESSORS.map((p) => p.name));
  });

  it('names the processors WP11 requires, each with a no-training answer', () => {
    for (const id of ['twilio', 'deepgram', 'langfuse', 'stripe', 'bank_provider'])
      expect(PROCESSORS.some((p) => p.id === id)).toBe(true);
    for (const p of PROCESSORS)
      if (!p.data.some((d) => /^none/.test(d)) && p.id !== 'stripe') expect(p.noTraining).toBe(true);
  });

  it('says plainly that it is a draft with no legal sign-off', () => {
    expect(page).toMatch(/DRAFT for human review before the live trial/);
    expect(page).toMatch(/Nothing here is legal advice/);
  });
});
