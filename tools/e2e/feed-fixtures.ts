/**
 * Invented posts for the Feed, so the desk's list has something on it: finished jobs of one part and
 * of several, one with few times yet, one the signed-in handyman did himself, a tip from Handy and a
 * job Handy staged. None is booked for a handyman or up for grabs, so none is on his screen.
 *
 * Nobody here is real. The photos are the free-licence journey media
 * (packages/evals/journeys/media/README.md), drawn tiles (./portrait) and the drawn test-pattern
 * video (./media/README.md): never a customer's.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { systemActor, type FeedReaction } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import type { memoryObjectStore } from '@handy-os/money';
import {
  addFeedComment,
  postForHandy,
  prepareWorkExample,
  setFeedGuess,
  setFeedReaction,
  takeDownFeedPost,
} from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { syntheticTiles } from './portrait';

type MemoryStore = ReturnType<typeof memoryObjectStore>;

const BY = systemActor('e2e-feed-fixtures');
const JOURNEY_MEDIA = '../../packages/evals/journeys/media/';

interface File {
  bytes: Uint8Array;
  contentType: string;
  media: 'photo' | 'video';
}

export interface FeedFixtures {
  /** Post ids by what they are, for the journeys. */
  posts: { tap: string; bathroom: string; door: string; own: string; tip: string; staged: string };
}

async function person(scope: BusinessScope, displayName: string): Promise<string> {
  const partyId = randomUUID();
  await scope.tx
    .insert(schema.parties)
    .values({ id: partyId, businessId: scope.businessId, kind: 'person', displayName, createdFrom: 'seed' });
  await appendEvent(scope, {
    type: 'party.created',
    actor: BY,
    subjectId: partyId,
    payload: { kind: 'person', createdFrom: 'seed' },
    idempotencyKey: `e2e-feed:party.created:${partyId}`,
    partyId,
  });
  return partyId;
}

/** A finished job and its post, as `postJobToFeed` writes one: title, parts, district, her media. */
async function jobPost(
  scope: BusinessScope,
  photos: MemoryStore,
  input: {
    title: string;
    parts: string[];
    /** Handy's estimate for each part, when the job was quoted. */
    estimates?: number[];
    postcode: string;
    customer: string;
    doneBy: string | null;
    /** Null while the job is live: quoted, not yet finished. */
    actualMinutes: number | null;
    postedAt: Date;
    files: File[];
  },
): Promise<string> {
  const { tx, businessId } = scope;
  const propertyId = randomUUID();
  await tx
    .insert(schema.properties)
    .values({ id: propertyId, businessId, postcode: input.postcode, dedupeKey: `e2e-feed:${propertyId}` });
  await appendEvent(scope, {
    type: 'property.created',
    actor: BY,
    subjectId: propertyId,
    payload: {},
    idempotencyKey: `e2e-feed:property.created:${propertyId}`,
  });
  const objectiveId = randomUUID();
  await tx.insert(schema.objectives).values({
    id: objectiveId,
    businessId,
    title: input.title,
    requestedByPartyId: input.customer,
    propertyId,
  });
  await appendEvent(scope, {
    type: 'objective.created',
    actor: BY,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `e2e-feed:objective.created:${objectiveId}`,
  });
  const jobId = randomUUID();
  await tx.insert(schema.jobs).values({
    id: jobId,
    businessId,
    objectiveId,
    propertyId,
    customerPartyId: input.customer,
    stage: 'scoping',
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: BY,
    subjectId: jobId,
    payload: { objectiveId, stage: 'scoping' },
    idempotencyKey: `e2e-feed:job.created:${jobId}`,
    jobId,
  });
  const media = [];
  for (const [index, file] of input.files.entries()) {
    const documentId = randomUUID();
    const storageKey = `synthetic-feed/${jobId}/${index}`;
    await photos.put(storageKey, file.bytes, file.contentType);
    const kind = file.media === 'video' ? ('customer_video' as const) : ('customer_photo' as const);
    await tx.insert(schema.documents).values({
      id: documentId,
      businessId,
      jobId,
      kind,
      storageKey,
      durability: 'local_only',
      retentionClass: 'job_record',
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      subjectId: documentId,
      jobId,
      actor: BY,
      payload: { kind },
      idempotencyKey: `e2e-feed:document:${documentId}`,
    });
    media.push({ documentId, media: file.media });
  }
  const postId = randomUUID();
  await tx.insert(schema.feedPosts).values({
    id: postId,
    businessId,
    kind: 'job',
    jobId,
    customerPartyId: input.customer,
    doneByPartyId: input.doneBy,
    title: input.title,
    district: input.postcode.split(' ')[0]!,
    parts: input.parts.map((title, index) => ({
      title,
      ...(input.estimates?.[index] ? { estimateMinutes: input.estimates[index] } : {}),
    })),
    media,
    actualMinutes: input.actualMinutes,
    postedBy: systemActor('feed'),
    postedAt: input.postedAt,
  });
  await appendEvent(scope, {
    type: 'feed_post.posted',
    actor: systemActor('feed'),
    subjectId: postId,
    payload: { kind: 'job', jobId, parts: input.parts.length, media: media.length },
    idempotencyKey: `feed_post.posted:job:${jobId}`,
    jobId,
  });
  return postId;
}

/** A file uploaded as Ben uploads one for a post of Handy's: prepared and received, not in the gallery. */
async function uploaded(scope: BusinessScope, photos: MemoryStore, file: File): Promise<string> {
  const asked = await prepareWorkExample(
    scope,
    {
      contentType: file.contentType,
      byteLength: file.bytes.byteLength,
      sha256: createHash('sha256').update(file.bytes).digest('hex'),
      by: BY,
    },
    photos,
  );
  await photos.receive(asked.url.split('/').at(-1)!, file.bytes, file.contentType);
  return asked.documentId;
}

export async function seedFeedFixtures(
  db: Database,
  business: SeededBusiness,
  input: {
    photos: MemoryStore;
    now: Date;
    /** The signed-in preview handyman: one post is a job he did. */
    self: string;
    /** A handyman with a photo, so one face on the tape is a picture. */
    withPhoto: string;
  },
): Promise<FeedFixtures> {
  const { photos } = input;
  const read = async (name: string, contentType: string): Promise<File> => ({
    bytes: await readFile(new URL(JOURNEY_MEDIA + name, import.meta.url)),
    contentType,
    media: 'photo',
  });
  const tap = await read('dripping-tap.jpg', 'image/jpeg');
  const grout = await read('mould-on-grout.jpg', 'image/jpeg');
  const hole = await read('hole-in-wall.png', 'image/png');
  const tiles = (a: [number, number, number], b: [number, number, number], every = 32): File => ({
    bytes: syntheticTiles(a, b, every),
    contentType: 'image/png',
    media: 'photo',
  });
  const video: File = {
    bytes: await readFile(new URL('./media/synthetic-pattern.mp4', import.meta.url)),
    contentType: 'video/mp4',
    media: 'video',
  };
  const ago = (minutes: number) => new Date(input.now.getTime() - minutes * 60_000);

  return withBusiness(db, business, async (scope) => {
    // The database seed's own post has no file behind its media: the preview's Feed starts clean.
    const seeded = await scope.tx
      .select({ id: schema.feedPosts.id })
      .from(schema.feedPosts)
      .where(and(eq(schema.feedPosts.businessId, scope.businessId), eq(schema.feedPosts.status, 'live')));
    for (const post of seeded) await takeDownFeedPost(scope, { postId: post.id, by: BY, now: input.now });
    const customer = await person(scope, 'Feed Customer');
    const named: string[] = [];
    for (const name of ['Tariq', 'Callum', 'Dean', 'Craig', 'Mo', 'Joel', 'Kofi'])
      named.push(await person(scope, `${name} Example`));
    const [tariq, callum, dean, craig, mo, joel, kofi] = named;
    const alex = input.withPhoto;
    // More handymen, so the dots on a tape gather into a peak.
    const crowd: string[] = [];
    for (const name of ['Ade', 'Ben', 'Carl', 'Dom', 'Eli', 'Finn', 'Gaz', 'Hal', 'Ian', 'Jay', 'Kit', 'Lee'])
      crowd.push(await person(scope, `${name} Example`));
    /** Each of the crowd's times for a post, one row of minutes per part. */
    const crowdTimes = (...parts: number[][]): [string, ...number[]][] =>
      crowd.map((partyId, index) => [partyId, ...parts.map((minutes) => minutes[index % minutes.length]!)]);
    const play = (partyId: string) => ({ partyId, plays: true });
    let tick = 0;
    const at = () => new Date(input.now.getTime() - 30 * 60_000 + tick++ * 1000);
    const time = async (postId: string, guesses: [string, ...number[]][]) => {
      for (const [partyId, ...parts] of guesses)
        for (const [part, minutes] of parts.entries())
          await setFeedGuess(scope, { postId, partyId, part, minutes });
    };
    const say = async (postId: string, comments: [string, string][]) => {
      for (const [partyId, body] of comments)
        await addFeedComment(scope, { postId, reader: play(partyId), body, now: at() });
    };
    const reactAll = async (postId: string, reactions: [string, FeedReaction][]) => {
      for (const [partyId, kind] of reactions)
        await setFeedReaction(scope, { postId, reader: play(partyId), kind, now: at() });
    };

    // One part, well timed by the others.
    const tapPost = await jobPost(scope, photos, {
      title: 'Fix a dripping kitchen mixer tap',
      parts: ['Fix a dripping kitchen mixer tap'],
      estimates: [60],
      postcode: 'NG5 1AA',
      customer,
      doneBy: tariq!,
      actualMinutes: 50,
      postedAt: ago(5),
      files: [tap, tiles([226, 232, 240], [14, 116, 144])],
    });
    await time(tapPost, [
      [callum!, 45],
      [dean!, 60],
      [craig!, 120],
      [alex, 45],
      [mo!, 30],
      ...crowdTimes([45, 60, 45, 60, 75, 45, 60, 90, 45, 60, 30, 75]),
    ]);
    await say(tapPost, [
      [craig!, 'I allowed for the isolation valve being seized. It was not.'],
      [callum!, 'Cartridge swap. Take both sizes and you are done inside the hour.'],
    ]);
    await reactAll(tapPost, [
      [callum!, 'bullseye'],
      [dean!, 'bullseye'],
      [mo!, 'laugh'],
      [alex, 'cowboy'],
    ]);

    // Several parts: he times each in turn, and the real time is the whole job's.
    const bathroom = await jobPost(scope, photos, {
      title: 'Bathroom odd jobs',
      parts: [
        'Rake out and regrout the tiled shower wall, treating the mould first',
        'Re-seal the bath',
        'Hang a bathroom cabinet',
      ],
      estimates: [150, 45, 60],
      postcode: 'NG9 1AA',
      customer,
      doneBy: callum!,
      actualMinutes: 255,
      postedAt: ago(60),
      files: [grout, tiles([71, 85, 105], [203, 213, 225]), video],
    });
    await time(bathroom, [
      [tariq!, 120, 45, 45],
      [dean!, 180, 60, 60],
      [craig!, 240, 60, 90],
      [alex, 150, 45, 30],
      ...crowdTimes(
        [120, 150, 120, 180, 150, 120, 90, 150, 120, 180, 150, 240],
        [45, 60, 45, 45, 60, 30, 45, 60, 45, 75, 45, 60],
        [45, 45, 60, 45, 30, 60, 45, 60, 45, 45, 75, 60],
      ),
    ]);
    await say(bathroom, [
      [dean!, 'The grout is the one to watch. Raking out the old takes longer than putting the new in.'],
      [tariq!, 'Fair. I was way short on the wall.'],
    ]);
    await reactAll(bathroom, [
      [tariq!, 'laugh'],
      [dean!, 'bullseye'],
    ]);

    const tip = await postForHandy(
      scope,
      {
        request: {
          kind: 'tip',
          title: 'Old door frames: check before you quote',
          body: 'On an original frame the hinge recesses need filling and recutting when the swing is reversed. Allow an extra half hour.',
          media: [],
        },
        by: BY,
        now: ago(90),
      },
      { store: photos },
    );
    await say(tip, [
      [craig!, 'Wish I had known this last month.'],
      [dean!, 'Same goes for old sash window frames.'],
    ]);
    await reactAll(tip, [
      [craig!, 'bullseye'],
      [dean!, 'bullseye'],
      [tariq!, 'bullseye'],
    ]);

    const staged = await postForHandy(
      scope,
      {
        request: {
          kind: 'staged',
          title: 'Patch a fist-sized hole in plasterboard',
          body: 'Timed on camera, start to finish, clearing up included.',
          actualMinutes: 75,
          media: [await uploaded(scope, photos, hole), await uploaded(scope, photos, video)],
        },
        by: BY,
        now: ago(150),
      },
      { store: photos },
    );
    await time(staged, [
      [tariq!, 60],
      [callum!, 60],
      [dean!, 75],
      [craig!, 90],
      [mo!, 45],
      [joel!, 60],
      [kofi!, 75],
      [alex, 120],
      ...crowdTimes([60, 75, 60, 45, 75, 60, 90, 60, 75, 60, 105, 75]),
    ]);
    await say(staged, [[callum!, 'Two coats of filler with drying between. That is where the time goes.']]);
    await reactAll(staged, [
      [dean!, 'bullseye'],
      [kofi!, 'bullseye'],
      [alex, 'laugh'],
    ]);

    // A live job, quoted and not yet done: one time so far, nobody has said anything.
    const door = await jobPost(scope, photos, {
      title: 'Rehang a sticking bedroom door',
      parts: ['Rehang a sticking bedroom door'],
      estimates: [90],
      postcode: 'NG3 1AA',
      customer,
      doneBy: null,
      actualMinutes: null,
      postedAt: ago(120),
      files: [video, tiles([254, 243, 199], [120, 53, 15], 24)],
    });
    await time(door, [[callum!, 60]]);

    // A job the signed-in handyman did himself: nothing for him to time.
    const own = await jobPost(scope, photos, {
      title: 'Put up three floating shelves',
      parts: ['Put up three floating shelves'],
      postcode: 'NG7 1AA',
      customer,
      doneBy: input.self,
      actualMinutes: 85,
      postedAt: ago(240),
      files: [tiles([30, 41, 59], [100, 116, 139], 20)],
    });
    await time(own, [
      [tariq!, 60],
      [craig!, 90],
      [dean!, 75],
    ]);
    await say(own, [[craig!, 'Solid wall or stud? Makes all the difference on these.']]);

    return { posts: { tap: tapPost, bathroom, door, own, tip, staged } };
  });
}
