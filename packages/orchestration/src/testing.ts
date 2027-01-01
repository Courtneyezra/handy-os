/**
 * For tests only: invented handymen and jobs to match. Nobody here is real.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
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
  /** The job's scope record, as the enquiry projection writes it. */
  scope?: Record<string, unknown>;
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
      ...(job.scope ? { scope: job.scope } : {}),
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

// ---------------------------------------------------------------- Search Console

/**
 * An answer in the shape Google's `searchAnalytics.query` returns (dimensions page, query), for an
 * invented website: pages the website serves, one with a query string and one the website does not
 * serve, a query that is a phone number, one that is a postcode, and a query repeated on both
 * addresses of one page. No live call produced it and none is made.
 */
export const RECORDED_SEARCH_ANALYTICS = {
  rows: [
    {
      keys: [
        'https://www.handy.example.invalid/nottingham/painter-decorator',
        'painter decorator nottingham',
      ],
      clicks: 14,
      impressions: 420,
      ctr: 0.0333,
      position: 4.2,
    },
    {
      keys: ['https://www.handy.example.invalid/', 'painting nottingham'],
      clicks: 2,
      impressions: 380,
      ctr: 0.0053,
      position: 11.6,
    },
    {
      keys: ['https://www.handy.example.invalid/nottingham', 'Painting   Nottingham'],
      clicks: 1,
      impressions: 120,
      ctr: 0.0083,
      position: 14.1,
    },
    {
      keys: ['https://www.handy.example.invalid/nottingham/', 'painting nottingham'],
      clicks: 0,
      impressions: 80,
      ctr: 0,
      position: 9.2,
    },
    {
      keys: ['https://www.handy.example.invalid/nottingham/fencing?utm_source=x', 'fence panels'],
      clicks: 1,
      impressions: 60,
      ctr: 0.0166,
      position: 7,
    },
    {
      keys: ['https://www.handy.example.invalid/blog/damp-walls', 'damp walls'],
      clicks: 5,
      impressions: 300,
      ctr: 0.0166,
      position: 5.5,
    },
    {
      keys: ['https://www.handy.example.invalid/nottingham', 'handyman 07700 900123'],
      clicks: 1,
      impressions: 3,
      ctr: 0.33,
      position: 1.1,
    },
    {
      keys: ['https://www.handy.example.invalid/nottingham', 'plumber ng1 5ab'],
      clicks: 0,
      impressions: 4,
      ctr: 0,
      position: 8,
    },
  ],
  responseAggregationType: 'byPage',
} as const;

/**
 * A `fetch` that plays Google for the Search Console client: the token endpoint and the analytics
 * endpoint, the latter answering with `answer`. Records every request it was asked.
 */
export function fakeGoogle(options: {
  answer?: unknown;
  /** The status the token endpoint answers with. */
  token?: number;
  /** The status the analytics endpoint answers with. */
  analytics?: number;
}) {
  const requests: { url: string; authorization: string | null; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, authorization: headers.get('authorization'), body: String(init?.body ?? '') });
    if (url === 'https://oauth2.googleapis.com/token')
      return options.token && options.token !== 200
        ? Response.json({ error: 'invalid_grant' }, { status: options.token })
        : Response.json({ access_token: 'test-access-token', expires_in: 3599 });
    if (url.startsWith('https://www.googleapis.com/webmasters/v3/sites/'))
      return options.analytics && options.analytics !== 200
        ? Response.json({ error: { code: options.analytics } }, { status: options.analytics })
        : Response.json(options.answer ?? RECORDED_SEARCH_ANALYTICS);
    throw new Error(`the test reached ${url}, which Google's fake does not answer`);
  };
  return { fetchImpl, requests };
}

/**
 * A recorded answer of the saved PostHog Endpoint `handy_growth_visits`: its columns and rows, with a visitor id
 * column the client must never keep, a page the website does not serve, and a tag the website never carries.
 */
export const RECORDED_POSTHOG_ANSWER = {
  columns: [
    'page_path',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'page_test_version',
    'visitors',
    'visits',
    'taps_whatsapp',
    'taps_call',
    'taps_form',
    'distinct_id',
  ],
  results: [
    [
      '/nottingham/painter-decorator',
      'google',
      'cpc',
      'painter-decorator-nottingham',
      'service-standard',
      150,
      180,
      12,
      3,
      6,
      'ph-visitor-1',
    ],
    [
      '/nottingham/painter-decorator/',
      'google',
      'cpc',
      'painter-decorator-nottingham',
      'service-standard',
      10,
      20,
      1,
      0,
      1,
      'ph-visitor-2',
    ],
    [
      '/nottingham/painter-decorator',
      null,
      null,
      null,
      'service-price-first',
      90,
      100,
      4,
      1,
      2,
      'ph-visitor-3',
    ],
    ['/', null, null, null, null, 300, 340, 20, 5, 9, 'ph-visitor-4'],
    [
      '/nottingham?q=my+name+is+jo',
      'Not A Tag!',
      null,
      null,
      'home-unknown',
      20,
      25,
      0,
      0,
      0,
      'ph-visitor-5',
    ],
    ['/a-page-we-do-not-serve', null, null, null, null, 40, 50, 0, 0, 0, 'ph-visitor-6'],
  ],
  execution_id: '01968a3b-0000-7000-8000-000000000000',
} as const;

/**
 * A `fetch` that plays PostHog's app host for the Endpoint client: it answers the Endpoint's run route with
 * `answer` and records every request. Any other route is a test error.
 */
export function fakePostHog(options: { answer?: unknown; status?: number; project?: string; host?: string }) {
  const requests: { url: string; method: string; authorization: string | null; body: string }[] = [];
  const project = options.project ?? '424242';
  const host = options.host ?? 'https://eu.posthog.com';
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization'),
      body: String(init?.body ?? ''),
    });
    if (url === `${host}/api/projects/${project}/endpoints/handy_growth_visits/run`)
      return options.status && options.status !== 200
        ? Response.json({ detail: 'no' }, { status: options.status })
        : Response.json(options.answer ?? RECORDED_POSTHOG_ANSWER);
    throw new Error(`the test reached ${url}, which PostHog's fake does not answer`);
  };
  return { fetchImpl, requests };
}

/** An invented service account key: a throwaway RSA key made for the test, naming no real account. */
export function testServiceAccount(): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return JSON.stringify({
    type: 'service_account',
    client_email: 'reader@handy-test.iam.gserviceaccount.invalid',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  });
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
