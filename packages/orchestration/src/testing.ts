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
  /** URL Inspection's answer by address: an index status, or the status code it fails with. Any other address is indexed. */
  inspections?: Record<string, InspectionStatus | number>;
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
    if (url === 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect') {
      const inspected = (JSON.parse(String(init?.body)) as { inspectionUrl: string }).inspectionUrl;
      const answer = options.inspections?.[inspected] ?? INSPECTED_AND_LISTED;
      return typeof answer === 'number'
        ? Response.json({ error: { code: answer } }, { status: answer })
        : Response.json({ inspectionResult: { indexStatusResult: answer } });
    }
    throw new Error(`the test reached ${url}, which Google's fake does not answer`);
  };
  return { fetchImpl, requests };
}

/** Where the invented profile stands in the fake's lists, and the premises the fake's grid is centred on. */
export const TEST_PLACE_ID = 'ChIJ-handy-test-profile';
export const TEST_MAPS_CENTRE = '52.9548,-1.1581';

/**
 * A `fetch` that plays DataForSEO's Google Maps standard queue as treg passes it through: `task_post` takes a batch and answers with
 * task ids, `task_get/advanced/<id>` answers with the Maps list `lists` gives for that task's keyword and
 * point, or with a failure when it gives `'fail'`. Answers as treg does: a `task_post` is billed
 * `FAKE_TREG_TASK_COST_MICRO` a task in `X-Treg-Cost-Micro`, every answer has a call id, and a call sent with an
 * `Idempotency-Key` that treg has answered before gets the stored answer again with
 * `X-Treg-Idempotent-Replay: true`, a bill of 0 and the first bill in `X-Treg-Original-Cost-Micro`, whatever
 * that answer was, a "not ready yet" included. `pending` makes a task answer "not ready yet" for its first
 * polls. `reply` may answer any request first, as treg's refusals and failures do, and `dropAfterBilling`
 * makes the call with that index lose its answer after treg has billed it. A redirect is followed by the
 * fake's own `fetch` unless the caller asks for `manual`, with every header, as a client that does not guard
 * its token would. Records every request and every task posted.
 */
export const FAKE_TREG_TASK_COST_MICRO = 280;
export function fakeDataForSeo(options: {
  lists: (task: { keyword: string; latitude: number; longitude: number; tag: string }) => string[] | 'fail';
  /** The status the post answers with. */
  post?: number;
  /** How many polls of each task answer "not ready yet" before it is ready. */
  pending?: number;
  /** An answer to give instead of the fake's own for this request (`index` counts from 0), or undefined to let it answer. */
  reply?: (url: string, index: number) => Response | undefined;
  /** Indexes of requests that treg bills and answers, and whose answer then never reaches the caller. */
  dropAfterBilling?: number[];
}) {
  const requests: {
    url: string;
    token: string | null;
    idempotencyKey: string | null;
    maxCost: string | null;
    redirect: string | undefined;
  }[] = [];
  const tasks = new Map<string, { keyword: string; latitude: number; longitude: number; tag: string }>();
  const polls = new Map<string, number>();
  const stored = new Map<string, { body: unknown; status: number; cost: number }>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const index = requests.length;
    requests.push({
      url,
      token: headers.get('x-treg-token'),
      idempotencyKey: headers.get('idempotency-key'),
      maxCost: headers.get('x-treg-route-max-cost'),
      redirect: init?.redirect,
    });
    const given = options.reply?.(url, index);
    if (given) {
      const where = given.headers.get('location');
      if (given.status >= 300 && given.status < 400 && where && init?.redirect !== 'manual')
        return fetchImpl(where, { ...init, redirect: 'follow' });
      return given;
    }
    const base = 'https://treg.to/call/dataforseo/serp/google/maps/';
    const key = headers.get('idempotency-key');
    const answer = (body: unknown, cost: number, status = 200) => {
      const first = key ? stored.get(key) : undefined;
      if (first)
        return Response.json(first.body, {
          status: first.status,
          headers: {
            'x-treg-cost-micro': '0',
            'x-treg-original-cost-micro': String(first.cost),
            'x-treg-idempotent-replay': 'true',
            'x-treg-call-id': `call-${index + 1}`,
          },
        });
      if (key) stored.set(key, { body, status, cost });
      if (options.dropAfterBilling?.includes(index)) throw new TypeError('the connection dropped');
      return Response.json(body, {
        status,
        headers: { 'x-treg-cost-micro': String(cost), 'x-treg-call-id': `call-${index + 1}` },
      });
    };
    if (url === `${base}task_post`) {
      if (options.post && options.post !== 200)
        return Response.json(
          {},
          {
            status: options.post,
            headers: { 'x-treg-cost-micro': '0', 'x-treg-call-id': `call-${index + 1}` },
          },
        );
      const first = key ? stored.get(key) : undefined;
      if (first) return answer(null, 0);
      const batch = JSON.parse(String(init?.body)) as {
        keyword: string;
        location_coordinate: string;
        tag: string;
      }[];
      const made = batch.map((task) => {
        const [latitude, longitude] = task.location_coordinate.split(',').map(Number) as [number, number];
        const id = `task-${tasks.size + 1}`;
        tasks.set(id, { keyword: task.keyword, latitude, longitude, tag: task.tag });
        return { id, status_code: 20100, data: { tag: task.tag } };
      });
      return answer({ status_code: 20000, tasks: made }, made.length * FAKE_TREG_TASK_COST_MICRO);
    }
    if (url.startsWith(`${base}task_get/advanced/`)) {
      const id = url.slice(`${base}task_get/advanced/`.length);
      const task = tasks.get(id);
      const seen = (polls.get(id) ?? 0) + 1;
      // A stored answer is replayed as it was, whatever the task has become since.
      const first = key ? stored.get(key) : undefined;
      if (first) return answer(null, 0);
      polls.set(id, seen);
      if (seen <= (options.pending ?? 0)) return answer({ tasks: [{ status_code: 40602, result: null }] }, 0);
      const list = task ? options.lists(task) : 'fail';
      if (list === 'fail') return answer({ tasks: [{ status_code: 50000, result: null }] }, 0);
      return answer(
        {
          tasks: [
            {
              status_code: 20000,
              result: [
                {
                  items_count: list.length,
                  items: list.map((place_id, i) => ({ type: 'maps_search', rank_group: i + 1, place_id })),
                },
              ],
            },
          ],
        },
        0,
      );
    }
    throw new Error(`the test reached ${url}, which treg's DataForSEO fake does not answer`);
  };
  return { fetchImpl, requests, tasks };
}

export interface InspectionStatus {
  verdict: string;
  coverageState?: string;
  lastCrawlTime?: string;
  googleCanonical?: string;
  userCanonical?: string;
}
export const INSPECTED_AND_LISTED: InspectionStatus = {
  verdict: 'PASS',
  coverageState: 'Submitted and indexed',
  lastCrawlTime: '2026-12-09T10:00:00Z',
};

/**
 * An invented website: a sitemap of its pages and what each page answers. A page answers a normal 200 with a
 * canonical to itself unless the case says otherwise.
 */
export function fakeWebsite(
  origin: string,
  pages: Record<string, { status?: number; headers?: Record<string, string>; html?: string }>,
  robots = 'User-agent: *\nAllow: /\n',
) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === `${origin}/sitemap.xml`)
      return new Response(
        `<?xml version="1.0"?><urlset>${Object.keys(pages)
          .map((path) => `<url><loc>${origin}${path}</loc></url>`)
          .join('')}</urlset>`,
      );
    if (url === `${origin}/robots.txt`) return new Response(robots);
    const path = url.slice(origin.length) || '/';
    const page = url.startsWith(origin) ? pages[path] : undefined;
    if (!page) throw new Error(`the test reached ${url}, which the fake website does not have`);
    return new Response(
      page.html ?? `<html><head><link rel="canonical" href="${url}"></head><body>page</body></html>`,
      { status: page.status ?? 200, headers: page.headers ?? {} },
    );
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
