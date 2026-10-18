/**
 * THE FIXTURE PIPELINE: how a reviewed production conversation becomes an eval fixture
 * (EVALS.md section 9; WP11).
 *
 *   1. `pseudonymiseFixture` replaces what identifies the person: the names, numbers, addresses and
 *      email addresses it is given, then every phone number outside Ofcom's drama ranges, every email
 *      address outside `.invalid`, every full postcode (cut to its district) and every street
 *      address it can find. The same input always maps to the same stand-in, so a thread still
 *      reads as one person. Photos go through `stripPhotoMetadata` (photo-metadata.ts) apart.
 *   2. A person reads what is left (`review`: every free-text string) for anything a pattern cannot
 *      see: a nickname, a workplace, a neighbour's name.
 *   3. `stampReviewed` records who read it and when, how long it may be kept, and a digest of what
 *      they read, then refuses to stamp a fixture that still carries anything the gate would refuse.
 *
 * Only a stamped fixture passes the gate (fixture-gate.ts) as `source: production`; a fixture edited
 * after its review no longer matches its digest and fails until it is reviewed again.
 */
import { createHash } from 'node:crypto';
import {
  isDramaNumber,
  isReservedEmail,
  PATTERNS,
  personalDataProblems,
  phoneDigits,
  stringsOf,
} from './personal-data';

export const PIPELINE_VERSION = 'pseudonymise-v1';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Invented stand-ins. */
const FIRST_NAMES = ['Alex', 'Sam', 'Jo', 'Robin', 'Charlie', 'Jamie', 'Morgan', 'Casey', 'Riley', 'Drew'];
const LAST_NAMES = ['Fenwick', 'Ashdown', 'Thorne', 'Brackley', 'Mardle', 'Calloway', 'Penrose', 'Whitlow'];

/** What the pipeline is told about the person, from the case it was taken from. */
export interface KnownPersonalData {
  /** Full names as written (`Karen Doyle`); each word is replaced on its own too. */
  names?: string[];
  phones?: string[];
  emails?: string[];
  /** Addresses as written; replaced whole wherever they appear. */
  addresses?: string[];
}

export interface Pseudonymised {
  fixture: Record<string, unknown>;
  /** Every free-text string left, for the person who reviews it. */
  review: string[];
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class StandIns {
  private readonly phones = new Map<string, string>();
  private readonly emails = new Map<string, string>();
  private readonly words = new Map<string, string>();

  phone(raw: string): string {
    const key = phoneDigits(raw);
    let stand = this.phones.get(key);
    if (!stand) {
      stand = `+447700900${String(this.phones.size + 1).padStart(3, '0')}`;
      this.phones.set(key, stand);
    }
    return stand;
  }

  email(raw: string): string {
    const key = raw.toLowerCase();
    let stand = this.emails.get(key);
    if (!stand) {
      stand = `person${this.emails.size + 1}@example.invalid`;
      this.emails.set(key, stand);
    }
    return stand;
  }

  /** A stand-in for one word of a name: first words from one list, later words from the other. */
  nameWord(word: string, position: number): string {
    const key = word.toLowerCase();
    let stand = this.words.get(key);
    if (!stand) {
      const list = position === 0 ? FIRST_NAMES : LAST_NAMES;
      stand = list[this.words.size % list.length]!;
      this.words.set(key, stand);
    }
    return stand;
  }
}

function replaceKnown(text: string, known: KnownPersonalData, stands: StandIns): string {
  let out = text;
  for (const address of known.addresses ?? [])
    if (address.trim()) out = out.replace(new RegExp(escape(address.trim()), 'gi'), '[address]');
  for (const email of known.emails ?? [])
    if (email.trim()) out = out.replace(new RegExp(escape(email.trim()), 'gi'), stands.email(email.trim()));
  for (const name of known.names ?? []) {
    const words = name
      .trim()
      .split(/\s+/)
      .filter((word) => word.length >= 2);
    for (const [position, word] of words.entries())
      out = out.replace(new RegExp(`\\b${escape(word)}\\b`, 'gi'), stands.nameWord(word, position));
  }
  return out;
}

function replacePatterns(text: string, stands: StandIns): string {
  return text
    .replace(PATTERNS.EMAIL, (email) => (isReservedEmail(email) ? email : stands.email(email)))
    .replace(PATTERNS.PHONE, (phone) => (isDramaNumber(phone) ? phone : stands.phone(phone)))
    .replace(PATTERNS.STREET, '[address]')
    .replace(PATTERNS.POSTCODE, (_match, outward: string) => outward.toUpperCase());
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, change)]));
  return value;
}

/** Step 1: replace what identifies the person, and list what a person must still read. */
export function pseudonymiseFixture(
  fixture: Record<string, unknown>,
  known: KnownPersonalData = {},
): Pseudonymised {
  const stands = new StandIns();
  const { compliance: _dropped, ...rest } = fixture;
  void _dropped;
  const changed = mapStrings(rest, (text) =>
    replacePatterns(replaceKnown(text, known, stands), stands),
  ) as Record<string, unknown>;
  changed.source = 'production';
  const review = Array.from(stringsOf(changed), (entry) => entry.text).filter((text) =>
    /[A-Za-z]{2,}\s+\S/.test(text),
  );
  return { fixture: changed, review };
}

/** A JSON value with its keys in order, so the same content always digests the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** The digest of a fixture's content: everything but its compliance stamp. */
export function fixtureDigest(fixture: Record<string, unknown>): string {
  const { compliance: _stamp, ...content } = fixture;
  void _stamp;
  return createHash('sha256').update(canonical(content)).digest('hex');
}

export interface ComplianceStamp {
  pipeline: typeof PIPELINE_VERSION;
  /** Who read the free text. A name or role, never the customer's. */
  reviewed_by: string;
  reviewed_on: string;
  /** The last day the fixture may be kept (the `fixture` retention period from the review). */
  retain_until: string;
  digest: string;
}

/**
 * Step 3: stamp a pseudonymised fixture as reviewed. Refuses one that still carries a phone number,
 * email address, postcode or street address the gate would refuse.
 */
export function stampReviewed(
  fixture: Record<string, unknown>,
  review: { by: string; on: string; retentionDays: number },
): Record<string, unknown> {
  if (!review.by.trim()) throw new Error('a review names who did it');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(review.on)) throw new Error('a review is dated YYYY-MM-DD');
  const unstamped = { ...fixture };
  delete unstamped.compliance;
  const problems = personalDataProblems(unstamped);
  if (problems.length) throw new Error(`the fixture still carries personal data: ${problems.join('; ')}`);
  const retainUntil = new Date(Date.parse(`${review.on}T00:00:00Z`) + review.retentionDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const stamp: ComplianceStamp = {
    pipeline: PIPELINE_VERSION,
    reviewed_by: review.by.trim(),
    reviewed_on: review.on,
    retain_until: retainUntil,
    digest: fixtureDigest(unstamped),
  };
  return { ...unstamped, compliance: stamp };
}
