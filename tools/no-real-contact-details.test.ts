/**
 * No real person's contact details in the desk and agents packages, in a fixture, a test, a prompt
 * or a comment (AGENTS.md, "Data protection"). Most of both packages was lifted from
 * handyservices-app, whose tests and comments were written beside live threads; the classification
 * pass is recorded in docs/desk-lift-provenance.md, and this holds it.
 *
 * A phone number is allowed only in Ofcom's drama ranges (07700 900xxx, 01632 960xxx), and an email
 * address only under `.invalid`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './eslint/boundaries.mjs';

const DIRS = ['packages/desk/src', 'packages/agents/src'];

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const at = path.join(dir, d.name);
    return d.isDirectory() ? filesUnder(at) : d.name.endsWith('.ts') ? [at] : [];
  });
}

/** A UK mobile or landline as people write one, or any international number. */
const RE_PHONE = /(?<![\w.])(?:\+\d[\d ]{9,15}\d|0[1-9]\d{2,3} ?\d{3} ?\d{3,4})(?![\w])/g;
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

const digits = (s: string) => s.replace(/\D/g, '');
/** Ofcom's drama ranges: 07700 900xxx mobiles and 01632 960xxx landlines, national or international. */
const isDrama = (phone: string) =>
  /^(?:44|0)(?:7700900|1632960)\d{3}$/.test(digits(phone)) ||
  // North America's range reserved for fiction, for a test that needs a number outside the UK:
  // +1 NXX 555 0100 to 0199.
  (phone.startsWith('+1') && /^1\d{3}55501\d{2}$/.test(digits(phone)));
/** Not a number at all: the ten digits as the GSM 03.38 alphabet lists them (packages/desk/src/sms.ts). */
const NOT_A_PHONE = new Set(['0123456789']);
/** National Gas Emergency Service: a public emergency line deliberately carried by the fixed safety lines. */
const PUBLIC_EMERGENCY_NUMBERS = new Set(['0800 111 999']);

describe('no real contact details in the desk and agents packages', () => {
  const files = DIRS.flatMap((d) => filesUnder(path.join(ROOT, d)));

  it('finds the files it is meant to read', () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it('carries no phone number outside the drama ranges', () => {
    const found = files.flatMap((file) =>
      Array.from(fs.readFileSync(file, 'utf8').matchAll(RE_PHONE))
        .map((m) => m[0])
        .filter((phone) => !isDrama(phone) && !NOT_A_PHONE.has(phone) && !PUBLIC_EMERGENCY_NUMBERS.has(phone))
        .map((phone) => `${path.relative(ROOT, file)}: ${phone}`),
    );
    expect(found).toEqual([]);
  });

  it('carries no email address outside .invalid', () => {
    const found = files.flatMap((file) =>
      Array.from(fs.readFileSync(file, 'utf8').matchAll(RE_EMAIL))
        .map((m) => m[0])
        .filter((email) => !/\.invalid$/i.test(email))
        .map((email) => `${path.relative(ROOT, file)}: ${email}`),
    );
    expect(found).toEqual([]);
  });
});
