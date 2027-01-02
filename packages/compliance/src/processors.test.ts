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

  it('says the worker reads the weekly visit figures back with a key that can only run Endpoints (HAO-2145)', () => {
    const posthog = PROCESSORS.find((p) => p.id === 'posthog')!;
    expect(posthog.purpose).toMatch(/once a week our server reads pageview totals back, and only pageviews/i);
    expect(posthog.data.join(' ')).toMatch(/read back by the worker each week: pageview totals only/);
    expect(posthog.agreement).toMatch(/reads the weekly figures back through PostHog Endpoints/);
    expect(posthog.agreement).toMatch(/endpoint:read/);
    const row = rows.find((line) => line.startsWith('| PostHog'))!;
    expect(row).toMatch(/reads pageview totals back, and only pageviews/i);
    expect(row).toMatch(/reads weekly figures back/);
  });

  it('claims no click capture anywhere in the PostHog wording, in the data or the page (the website counts pageviews only)', () => {
    const posthog = PROCESSORS.find((p) => p.id === 'posthog')!;
    const row = rows.find((line) => line.startsWith('| PostHog'))!;
    for (const wording of [JSON.stringify(posthog), row])
      expect(wording).not.toMatch(/click|\btaps?\b|button/i);
  });

  it('names the processors WP11 requires, each with a no-training answer', () => {
    for (const id of ['twilio', 'deepgram', 'langfuse', 'stripe', 'bank_provider'])
      expect(PROCESSORS.some((p) => p.id === id)).toBe(true);
    for (const p of PROCESSORS)
      if (!p.data.some((d) => /^none/.test(d)) && p.id !== 'stripe') expect(p.noTraining).toBe(true);
  });
});
