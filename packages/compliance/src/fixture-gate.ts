/**
 * THE FIXTURE GATE: what may sit under `packages/evals/fixtures` (EVALS.md sections 1.6 and 9; WP11).
 *
 * Every fixture, whatever its source, carries no phone number outside Ofcom's drama ranges and no
 * email address outside `.invalid`. A `production` fixture also carries no full postcode and no
 * street address, and a valid stamp from the pipeline (pseudonymise.ts): a reviewer, a review date,
 * a digest that still matches its content, and a keep-until date that has not passed. A photo is a
 * JPEG or a PNG with no metadata left in it. Any other file is refused, so nothing reaches the
 * directory around the gate.
 *
 * fixture-gate.test.ts runs this over the real directory on every `pnpm test`, so a fixture that
 * did not pass the pipeline fails CI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { personalDataProblems } from './personal-data';
import { photoFormat, photoMetadata, UnsupportedPhotoError } from './photo-metadata';
import { fixtureDigest, PIPELINE_VERSION } from './pseudonymise';

export const FIXTURE_SOURCES = ['production', 'invented', 'simulated'] as const;

const PHOTO = /\.(jpe?g|png)$/i;
const TEXT = /\.(json|md)$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What is wrong with one fixture object. `today` is a 'YYYY-MM-DD'. */
export function checkFixture(fixture: unknown, today: string): string[] {
  if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture))
    return ['a fixture is a JSON object'];
  const record = fixture as Record<string, unknown>;
  const source = record.source;
  if (typeof source !== 'string' || !(FIXTURE_SOURCES as readonly string[]).includes(source))
    return [`source must be one of ${FIXTURE_SOURCES.join(', ')}`];
  const production = source === 'production';
  const problems = personalDataProblems(record, { allowPlaces: !production });
  if (production) problems.push(...stampProblems(record, today));
  return problems;
}

function stampProblems(fixture: Record<string, unknown>, today: string): string[] {
  const stamp = fixture.compliance as Record<string, unknown> | undefined;
  if (!stamp || typeof stamp !== 'object')
    return ['a production fixture has not been through the pipeline (no compliance stamp)'];
  const problems: string[] = [];
  if (stamp.pipeline !== PIPELINE_VERSION) problems.push(`compliance.pipeline is not ${PIPELINE_VERSION}`);
  if (typeof stamp.reviewed_by !== 'string' || !stamp.reviewed_by.trim())
    problems.push('compliance.reviewed_by: nobody reviewed the free text');
  if (typeof stamp.reviewed_on !== 'string' || !ISO_DAY.test(stamp.reviewed_on))
    problems.push('compliance.reviewed_on is not a day');
  if (typeof stamp.retain_until !== 'string' || !ISO_DAY.test(stamp.retain_until))
    problems.push('compliance.retain_until is not a day');
  else if (stamp.retain_until < today)
    problems.push(`compliance.retain_until ${stamp.retain_until} has passed: the fixture must be removed`);
  if (stamp.digest !== fixtureDigest(fixture))
    problems.push('compliance.digest does not match: the fixture changed after it was reviewed');
  return problems;
}

/** What is wrong with one file under the fixtures directory. */
export function checkFixtureFile(name: string, bytes: Uint8Array, today: string): string[] {
  if (PHOTO.test(name)) {
    if (!photoFormat(bytes)) return ['not a JPEG or PNG'];
    try {
      const left = photoMetadata(bytes);
      return left.length ? [`photo metadata left in: ${left.join(', ')} (run stripPhotoMetadata)`] : [];
    } catch (error) {
      if (error instanceof UnsupportedPhotoError) return [error.message];
      throw error;
    }
  }
  if (!TEXT.test(name)) return ['only JSON fixtures, Markdown notes and JPEG or PNG photos are allowed'];
  const text = new TextDecoder().decode(bytes);
  if (/\.md$/i.test(name)) return personalDataProblems(text, { allowPlaces: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return ['not valid JSON'];
  }
  const fixtures = Array.isArray(parsed) ? parsed : [parsed];
  return fixtures.flatMap((fixture, i) =>
    checkFixture(fixture, today).map((problem) => (fixtures.length > 1 ? `[${i}] ${problem}` : problem)),
  );
}

/** Every problem under a fixtures directory, as `relative/path: problem`. A missing directory has none. */
export function checkFixtureTree(dir: string, today: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const problems: string[] = [];
  const visit = (at: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) visit(full);
      else
        for (const problem of checkFixtureFile(entry.name, fs.readFileSync(full), today))
          problems.push(`${path.relative(dir, full)}: ${problem}`);
    }
  };
  visit(dir);
  return problems;
}
