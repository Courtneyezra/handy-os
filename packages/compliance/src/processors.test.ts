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

  // HAO-2124: the Maps rank check sends search words and map points, and no person's data.
  // HAO-2130: treg's entry names who runs it, where it processes, what it logs and that it is early access.
  it('lists treg as taking search words and map points and no personal data, and says who runs it and what it keeps', () => {
    const entry = PROCESSORS.find((p) => p.id === 'treg');
    expect(entry?.name).toBe('treg');
    expect(entry?.location).toMatch(/Superdesign Dev Pty Ltd \(Australia\)/);
    expect(entry?.location).toMatch(/processes in the United States/);
    expect(entry?.location).toMatch(/call log of our token, the tool, method, path, status and time/);
    expect(entry?.location).toMatch(/as long as our team exists/);
    expect(entry?.location).toMatch(/early access/);
    expect(entry?.noTraining).toBe(true);
    expect(entry?.status).toBe('off');
    expect(entry?.data).toHaveLength(1);
    expect(entry?.data[0]).toMatch(/^none/);
    const row = rows.find((line) => line.split('|')[1]!.trim() === 'treg');
    expect(row).toContain('Superdesign Dev Pty Ltd (Australia)');
    expect(row).toContain('call log of our token, the tool, method, path, status and time');
  });
});
