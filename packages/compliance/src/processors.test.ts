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
  // HAO-2130 (review-drafts): the Google reviews read passes a reviewer's display name and words and our reply,
  // and a person confirms treg's terms cover them before the first live read.
  it('lists treg as taking Google reviews and search words, and asks a person to confirm its terms first', () => {
    const entry = PROCESSORS.find((p) => p.id === 'treg');
    expect(entry?.name).toBe('treg');
    // HAO-2130: the entry names who runs treg, where it processes, what it logs and that it is early access.
    expect(entry?.location).toMatch(/Superdesign Dev Pty Ltd \(Australia\)/);
    expect(entry?.location).toMatch(/processes in the United States/);
    expect(entry?.location).toMatch(/call log of our token, the tool, method, path, status and time/);
    expect(entry?.location).toMatch(/as long as our team exists/);
    expect(entry?.location).toMatch(/early access/);
    expect(entry?.noTraining).toBe(true);
    expect(entry?.data).toHaveLength(2);
    expect(entry?.data[0]).toMatch(/reviewer’s display name and words, and our reply/);
    expect(entry?.data[1]).toMatch(/no person named/);
    expect(entry?.agreement).toMatch(
      /person confirms that treg’s terms of service cover Google reviews .* before the first live read/,
    );
    expect(page).toContain('| treg ');
  });

  // HAO-2145 part 1: the PostHog project is on the EU cloud in Frankfurt, so no UK transfer addendum applies.
  it('puts PostHog on its EU cloud in Frankfurt, in the data and in the register, with no transfer addendum', () => {
    const posthog = PROCESSORS.find((p) => p.id === 'posthog')!;
    expect(posthog.location).toBe('Germany (PostHog Cloud EU, Frankfurt)');
    expect(posthog.agreement).not.toMatch(/addendum for the US/i);
    const row = rows.find((r) => r.split('|')[1]!.trim() === 'PostHog')!;
    expect(row).toContain('PostHog Cloud EU, Frankfurt');
    expect(row).not.toMatch(/Cloud US|International Data Transfer Addendum/);
  });

  // HAO-2160 engineering call: version 1 counts the public website only, and the adviser confirms the exemption first.
  it('says only the website is counted, and keeps the adviser confirmation', () => {
    const posthog = PROCESSORS.find((p) => p.id === 'posthog')!;
    const row = rows.find((r) => r.split('|')[1]!.trim() === 'PostHog')!;
    for (const text of [posthog.purpose, row]) expect(text).toContain('public website only');
    for (const text of [posthog.agreement, row]) expect(text).toMatch(/adviser confirms/);
    expect(posthog.data.join(' ')).not.toMatch(/quote page|\bthe app\b/);
  });
});
