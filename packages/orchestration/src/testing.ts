/**
 * For tests only: invented handymen and jobs to match. Nobody here is real.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type JobCategory } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { priceTestJob } from '@handy-os/quoting/testing';
import { assignRole } from '@handy-os/identity';
import { setStandingDay, type LatLng } from '@handy-os/scheduling';
import { setContractorProfile } from './profiles';
import { recordEarlyStartRequest } from './early-start';
// ---------------------------------------------------------------- invented people and jobs

const FIXTURE = systemActor('test-fixture');

/** The middle of Nottingham. */
export const TEST_CENTRE: LatLng = { latitude: 52.9548, longitude: -1.1581 };
/** A point so many miles due north of the middle of Nottingham. */
export const milesNorth = (miles: number): LatLng => ({
  latitude: TEST_CENTRE.latitude + miles / 69.1,
  longitude: TEST_CENTRE.longitude,
});

export interface TestHandyman {
  skills: readonly string[];
  accreditations?: readonly string[];
  /** Null for a handyman nobody has placed on the map. */
  base?: LatLng | null;
  radiusMiles?: number;
  /** The business's rating of him, 1 to 5; unrated unless given. */
  rating?: number | null;
  /** The weekdays of his standing week, 09:00 to 18:00; Monday to Friday unless given. */
  days?: readonly number[];
  /** When his standing week was vouched for. */
  now: Date;
  /** His name as the business holds it; "Test Handyman" unless given. */
  displayName?: string;
}

/** An invented handyman: a party with the contractor role, a profile and a vouched standing week. */
export async function addTestHandyman(
  db: Database,
  business: BusinessContext,
  handyman: TestHandyman,
): Promise<string> {
  return withBusiness(db, business, async (scope) => {
    const partyId = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: handyman.displayName ?? 'Test Handyman',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: FIXTURE,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `test:party.created:${partyId}`,
    });
    await assignRole(scope, { partyId, role: 'contractor', by: FIXTURE });
    await setContractorProfile(
      scope,
      {
        partyId,
        skills: handyman.skills,
        accreditations: handyman.accreditations,
        base: handyman.base === undefined ? TEST_CENTRE : handyman.base,
        radiusMiles: handyman.radiusMiles ?? 10,
        rating: handyman.rating ?? null,
        by: FIXTURE,
      },
      handyman.now,
    );
    for (const dayOfWeek of handyman.days ?? [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by: FIXTURE },
        handyman.now,
      );
    return partyId;
  });
}

export interface TestJob {
  id?: string;
  customerPartyId: string;
  postcode?: string;
  /** Priced with one quote line, in the category given (general fixing for true). */
  priced?: boolean | JobCategory | { category: JobCategory; subcategories: string[] };
  skills: readonly string[];
  accreditations?: readonly string[];
  /** What the job is called; "Test job" unless given. */
  title?: string;
  /** The work in minutes; an hour unless given. */
  minutes?: number;
  /** Null for a job whose address has not been placed. */
  location?: LatLng | null;
  /** `district` for a job placed at its postcode district's centre, not its own postcode. */
  locationSource?: 'postcode' | 'district';
}

/** An invented job: an objective, a job at a property, and one task that names what it needs. */
export async function addTestJob(db: Database, business: BusinessContext, job: TestJob): Promise<string> {
  return withBusiness(db, business, async (scope) => {
    const { tx, businessId } = scope;
    const record = (type: 'property.created' | 'objective.created', subjectId: string) =>
      appendEvent(scope, {
        type,
        actor: FIXTURE,
        subjectId,
        payload: {},
        idempotencyKey: `test:${type}:${subjectId}`,
      });
    const location = job.location === undefined ? TEST_CENTRE : job.location;

    const propertyId = randomUUID();
    await tx.insert(schema.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '2 Test Street', town: 'Nottingham' },
      postcode: job.postcode,
      dedupeKey: `test-${propertyId}`,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
      locationSource: location ? (job.locationSource ?? null) : null,
    });
    await record('property.created', propertyId);

    const objectiveId = randomUUID();
    await tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId,
      title: job.title ?? 'Test job',
      requestedByPartyId: job.customerPartyId,
      propertyId,
    });
    await record('objective.created', objectiveId);

    const jobId = job.id ?? randomUUID();
    await tx.insert(schema.jobs).values({
      id: jobId,
      businessId,
      objectiveId,
      propertyId,
      customerPartyId: job.customerPartyId,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: FIXTURE,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });

    const taskId = randomUUID();
    await tx.insert(schema.tasks).values({
      id: taskId,
      businessId,
      jobId,
      title: 'Test task',
      requiredSkills: [...job.skills],
      requiredAccreditations: [...(job.accreditations ?? [])],
      capability: 'human',
      estimatedMinutes: job.minutes ?? 60,
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: FIXTURE,
      subjectId: taskId,
      payload: { jobId },
      idempotencyKey: `test:task.created:${taskId}`,
      jobId,
    });
    if (job.priced) {
      const priced = job.priced;
      const category = typeof priced === 'object' ? priced.category : priced === true ? undefined : priced;
      await priceTestJob(
        scope,
        jobId,
        job.minutes ?? 60,
        category,
        typeof priced === 'object' ? priced.subcategories : [],
      );
    }
    return jobId;
  });
}

/**
 * For tests only: an invented photo as JPEG bytes, a smooth gradient of the given size with
 * enough texture that it compresses like a real one. Nobody and nowhere is in it.
 */
export async function samplePhoto(width: number, height: number): Promise<Uint8Array> {
  const { default: sharp } = await import('sharp');
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 3;
      pixels[at] = (x * 255) / width;
      pixels[at + 1] = (y * 255) / height;
      pixels[at + 2] = ((x ^ y) & 0xff) / 2;
    }
  const jpeg = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
  return new Uint8Array(jpeg);
}

/**
 * For tests only: an invented portrait clip as MP4 bytes, a few seconds of ffmpeg's own test
 * pattern at a phone's 9:16 shape, with no sound. Nobody and nowhere is in it. Null on a machine
 * without ffmpeg.
 */
export async function sampleVideo(
  width = 360,
  height = 640,
  seconds = 2,
  pattern: 'testsrc2' | 'smptebars' | 'rgbtestsrc' = 'testsrc2',
  /** Add a tone, as a phone's clip carries sound. */
  tone = false,
): Promise<Uint8Array | null> {
  const { execFile } = await import('node:child_process');
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'handy-sample-video-'));
  const out = join(dir, 'clip.mp4');
  try {
    const made = await new Promise<boolean>((resolve) =>
      execFile(
        process.env['FFMPEG_PATH'] || 'ffmpeg',
        [
          ...['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi'],
          ...['-i', `${pattern}=size=${width}x${height}:rate=24:duration=${seconds}`],
          ...(tone ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`] : []),
          ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-movflags', '+faststart'],
          out,
        ],
        (error) => resolve(!error),
      ),
    );
    return made ? new Uint8Array(await readFile(out)) : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The customer's early-start yes on a job's booking, so the handyman's I'm here is not held at the
 * door in a test whose subject is the visit, not the ask.
 */
export async function customerSaidYes(
  db: Database,
  context: BusinessContext,
  jobId: string,
  now: Date,
): Promise<void> {
  await withBusiness(db, context, (scope) =>
    recordEarlyStartRequest(
      scope,
      { jobId, how: 'message', wording: 'Yes, start as booked.', by: FIXTURE },
      now,
    ),
  );
}
