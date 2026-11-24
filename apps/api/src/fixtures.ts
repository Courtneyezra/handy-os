/**
 * Dashboard fixtures: jobs in every state the two dashboards show, on top of the synthetic seed.
 *
 * For tests only. Everyone and everything here is invented, like the
 * seed it builds on (`seedTestBusinesses`): no real customer, address, number or photo. Every row is
 * written the way a command writes one, inside `withBusiness` and with its event.
 *
 * What it adds to one seeded business, around its seeded handyman:
 *
 *   doors     offered to him, still open                    his list: offers
 *   (seed)    the dripping tap, his, being scoped           his list: to approve, once a draft waits
 *   grout     his, quoted                                   his list: quoted
 *   worktop   his, scheduled; the desk assigned it by hand  his list: booked
 *   fence     everyone offered it said no or went quiet     the desk: unassigned, offers ran out
 *   window    there was nobody to offer it to               the desk: unassigned, nobody to offer
 *   shelves   the other handyman's, quoted                  not on his list
 *   gutter    offered to him, and the offer ran out unanswered; the next offer is still open with
 *             the other handyman, so it is on nobody's exceptions and not on his list
 *
 * `seedFeedJobFixture` adds one more, apart from those: a three-part job in the Feed with everything
 * a handyman prices it from (each part's sizes, description, materials, inclusions and what is
 * still to check, and a caption on each picture).
 */
import { randomUUID } from 'node:crypto';
import {
  systemActor,
  type EventPayload,
  type EventType,
  type JobStage,
  type NewEvent,
  type OfferResponse,
} from '@handy-os/contracts';
import { appendEvent, schema as s, withBusiness, type Database, type BusinessScope } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { raiseUnassigned } from '@handy-os/desk';
import { assignRole } from '@handy-os/identity';
import { postJobToFeed } from '@handy-os/orchestration';
import { draftAgentQuote, loadCurrentQuoteVersions } from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';

const FIXTURES = systemActor('fixtures');
const MINUTE = 60_000;

export interface DashboardFixtures {
  /** A second handyman, so one handyman's list can be seen not to hold another's work. */
  otherHandyman: string;
  jobs: Record<'doors' | 'grout' | 'worktop' | 'fence' | 'window' | 'shelves' | 'gutter', string>;
  /** The offer still open to the seeded handyman. */
  openOfferId: string;
}

interface JobSpec {
  title: string;
  stage: JobStage;
  line1: string;
  postcode: string;
  summary: string;
  tasks: Array<[title: string, minutes: number]>;
  materials: Array<{ name: string; quantity: number; unit?: string }>;
  photos: number;
  /** How long ago the enquiry came in, and how long ago the offer chain ran out, in minutes. */
  createdAgo: number;
  escalatedAgo?: number;
}

/**
 * Add the dashboard fixtures to one seeded business. `now` is the moment they are relative to.
 * A browser fixture may prepare the door quote before its offer captures the current version.
 */
export async function seedDashboardFixtures(
  db: Database,
  seeded: SeededBusiness,
  now: Date = new Date(),
  prepareDoors?: (jobId: string) => Promise<void>,
): Promise<DashboardFixtures> {
  const { businessId, parties } = seeded;
  const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);

  const fixtures = await withBusiness(db, { businessId }, async (scope) => {
    const { tx } = scope;
    const record = <T extends EventType>(
      type: T,
      subjectId: string,
      payload: EventPayload<T>,
      about: Pick<NewEvent, 'jobId' | 'partyId'> & { key?: string } = {},
    ) => {
      const { key, ...rest } = about;
      return appendEvent(scope, {
        type,
        actor: FIXTURES,
        subjectId,
        payload,
        idempotencyKey: `fixtures:${type}:${subjectId}${key ? `:${key}` : ''}`,
        ...rest,
      });
    };

    const otherHandyman = randomUUID();
    await tx.insert(s.parties).values({
      id: otherHandyman,
      businessId,
      kind: 'person',
      displayName: 'Test Handyman Two',
      createdFrom: 'seed',
    });
    await record(
      'party.created',
      otherHandyman,
      { kind: 'person', createdFrom: 'seed' },
      { partyId: otherHandyman },
    );
    await assignRole(scope, { partyId: otherHandyman, role: 'contractor', by: FIXTURES });

    const job = async (spec: JobSpec): Promise<string> => {
      const propertyId = randomUUID();
      await tx.insert(s.properties).values({
        id: propertyId,
        businessId,
        address: { line1: spec.line1, town: 'Nottingham' },
        postcode: spec.postcode,
        dedupeKey: `${spec.line1}-${spec.postcode}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        accessNotes: 'Side gate is unlocked.',
        parkingNotes: 'On the street, outside.',
        ownerPartyId: parties.customer,
      });
      await record('property.created', propertyId, {});

      const objectiveId = randomUUID();
      await tx.insert(s.objectives).values({
        id: objectiveId,
        businessId,
        title: spec.title,
        requestedByPartyId: parties.customer,
        propertyId,
      });
      await record('objective.created', objectiveId, {}, { partyId: parties.customer });

      const jobId = randomUUID();
      await tx.insert(s.jobs).values({
        id: jobId,
        businessId,
        objectiveId,
        propertyId,
        customerPartyId: parties.customer,
        scope: { summary: spec.summary, materials: spec.materials },
        escalatedToOperatorAt: spec.escalatedAgo === undefined ? null : ago(spec.escalatedAgo),
        createdAt: ago(spec.createdAgo),
      });
      await record(
        'job.created',
        jobId,
        { objectiveId, stage: 'enquiry' },
        { jobId, partyId: parties.customer },
      );
      if (spec.stage !== 'enquiry') {
        await tx
          .update(s.jobs)
          .set({ stage: spec.stage })
          .where(and(eq(s.jobs.businessId, businessId), eq(s.jobs.id, jobId)));
        await record(
          'job.stage_changed',
          jobId,
          { from: 'enquiry', to: spec.stage },
          { jobId, key: spec.stage },
        );
      }

      for (const [title, estimatedMinutes] of spec.tasks) {
        const taskId = randomUUID();
        await tx
          .insert(s.tasks)
          .values({ id: taskId, businessId, jobId, title, capability: 'human', estimatedMinutes });
        await record('task.created', taskId, { jobId }, { jobId });
      }
      for (let n = 1; n <= spec.photos; n++) {
        const documentId = randomUUID();
        await tx.insert(s.documents).values({
          id: documentId,
          businessId,
          kind: 'customer_photo',
          storageKey: `fixtures/${businessId}/${jobId}/photo-${n}.jpg`,
          durability: 'local_only',
          retentionClass: 'job_record',
          jobId,
          partyId: parties.customer,
        });
        await record('document.recorded', documentId, { kind: 'customer_photo' }, { jobId });
      }
      return jobId;
    };

    const assign = async (
      jobId: string,
      contractorPartyId: string,
      offerId: string | null,
      assignedAgo: number,
    ) => {
      const assignmentId = randomUUID();
      await tx.insert(s.assignments).values({
        id: assignmentId,
        businessId,
        jobId,
        contractorPartyId,
        offerId,
        role: 'lead',
        assignedAt: ago(assignedAgo),
      });
      await record('assignment.made', assignmentId, { jobId, contractorPartyId, role: 'lead' }, { jobId });
    };

    const doors = await job({
      title: 'Hang three internal doors',
      stage: 'scoping',
      line1: '2 Example Road',
      postcode: 'NG2 1AA',
      summary: 'Three new internal doors to hang on the existing frames, upstairs.',
      tasks: [
        ['Hang three doors', 180],
        ['Fit handles and latches', 60],
      ],
      materials: [
        { name: 'Butt hinges, 75mm', quantity: 9 },
        { name: 'Door handle sets', quantity: 3 },
      ],
      photos: 2,
      createdAgo: 50,
    });

    const grout = await job({
      title: 'Re-grout the bathroom tiles',
      stage: 'quoted',
      line1: '3 Example Road',
      postcode: 'NG3 1AA',
      summary: 'Rake out and re-grout the tiles round the bath, then reseal the edge.',
      tasks: [
        ['Rake out the old grout', 90],
        ['Re-grout and seal', 120],
      ],
      materials: [
        { name: 'Grout, white', quantity: 2, unit: 'kg' },
        { name: 'Sanitary silicone', quantity: 1, unit: 'tube' },
      ],
      photos: 3,
      createdAgo: 26 * 60,
    });
    await assign(
      grout,
      parties.contractor,
      await seedOffer(scope, now, grout, parties.contractor, 1, {
        offeredAgo: 25 * 60,
        response: 'accepted',
      }),
      25 * 60 - 5,
    );

    const worktop = await job({
      title: 'Fit a new kitchen worktop',
      stage: 'scheduled',
      line1: '4 Example Road',
      postcode: 'NG4 1AA',
      summary: 'Remove the old worktop and fit a three-metre laminate one, with the sink cut out.',
      tasks: [['Remove and fit the worktop', 240]],
      materials: [{ name: 'Laminate worktop, 3m', quantity: 1 }],
      photos: 1,
      createdAgo: 3 * 24 * 60,
      // It went to the desk once, and the desk assigned it by hand: it needs nobody now.
      escalatedAgo: 2 * 24 * 60 + 30,
    });
    await seedOffer(scope, now, worktop, otherHandyman, 1, {
      offeredAgo: 2 * 24 * 60 + 60,
      response: 'declined',
    });
    await assign(worktop, parties.contractor, null, 2 * 24 * 60);

    const fence = await job({
      title: 'Repair the garden fence',
      stage: 'scoping',
      line1: '5 Example Road',
      postcode: 'NG5 1AA',
      summary: 'Two fence panels down after the wind, and one post is loose.',
      tasks: [
        ['Replace two fence panels', 120],
        ['Reset the loose post', 60],
      ],
      materials: [
        { name: 'Fence panels, 6ft', quantity: 2 },
        { name: 'Postcrete', quantity: 1, unit: 'bag' },
      ],
      photos: 2,
      createdAgo: 4 * 60,
      escalatedAgo: 90,
    });
    await seedOffer(scope, now, fence, parties.contractor, 1, { offeredAgo: 150, response: 'declined' });
    await seedOffer(scope, now, fence, otherHandyman, 2, { offeredAgo: 120, response: 'timed_out' });
    await raiseUnassigned(scope, {
      jobId: fence,
      reason: 'offers_ran_out',
      by: FIXTURES,
      at: ago(90),
    });

    const window = await job({
      title: 'Replace a cracked window pane',
      stage: 'scoping',
      line1: '6 Example Road',
      postcode: 'NG6 1AA',
      summary: 'One cracked pane in a timber sash window, ground floor.',
      tasks: [['Replace the pane', 90]],
      materials: [{ name: 'Glazing putty', quantity: 1, unit: 'tub' }],
      photos: 1,
      createdAgo: 5 * 60,
      escalatedAgo: 3 * 60,
    });
    await raiseUnassigned(scope, {
      jobId: window,
      reason: 'nobody_to_offer',
      by: FIXTURES,
      at: ago(3 * 60),
    });

    const shelves = await job({
      title: 'Put up shelves in the study',
      stage: 'quoted',
      line1: '7 Example Road',
      postcode: 'NG7 1AA',
      summary: 'Four floating shelves on a plasterboard wall.',
      tasks: [['Fit four shelves', 100]],
      materials: [{ name: 'Plasterboard fixings', quantity: 16 }],
      photos: 1,
      createdAgo: 30 * 60,
    });
    await assign(
      shelves,
      otherHandyman,
      await seedOffer(scope, now, shelves, otherHandyman, 1, { offeredAgo: 29 * 60, response: 'accepted' }),
      29 * 60 - 5,
    );

    const gutter = await job({
      title: 'Clear and refix the gutter',
      stage: 'scoping',
      line1: '8 Example Road',
      postcode: 'NG8 1AA',
      summary: 'Front gutter is blocked and has come away at one bracket.',
      tasks: [['Clear and refix the gutter', 75]],
      materials: [{ name: 'Gutter brackets', quantity: 2 }],
      photos: 0,
      createdAgo: 2 * 60,
    });
    await seedOffer(scope, now, gutter, parties.contractor, 1, { offeredAgo: 60, response: 'timed_out' });
    await seedOffer(scope, now, gutter, otherHandyman, 2, { offeredAgo: 20 });

    return { otherHandyman, jobs: { doors, grout, worktop, fence, window, shelves, gutter } };
  });
  await prepareDoors?.(fixtures.jobs.doors);
  const openOfferId = await withBusiness(db, seeded, (scope) =>
    seedOffer(scope, now, fixtures.jobs.doors, parties.contractor, 1, { offeredAgo: 10 }),
  );
  return { ...fixtures, openOfferId };
}

/** One offer in a job's chain: made `offeredAgo` minutes ago, with thirty minutes to answer unless said. */
async function seedOffer(
  scope: BusinessScope,
  now: Date,
  jobId: string,
  contractorPartyId: string,
  rank: number,
  timing: { offeredAgo: number; lastsMinutes?: number; response?: OfferResponse },
): Promise<string> {
  const { tx, businessId } = scope;
  const record = <T extends EventType>(
    type: T,
    subjectId: string,
    payload: EventPayload<T>,
    about: { jobId: string },
  ) =>
    appendEvent(scope, {
      type,
      subjectId,
      payload,
      actor: FIXTURES,
      idempotencyKey: `fixtures:${type}:${subjectId}`,
      ...about,
    });
  await priceTestJob({ tx, businessId }, jobId);
  const offerId = randomUUID();
  const offeredAt = new Date(now.getTime() - timing.offeredAgo * MINUTE);
  const expiresAt = new Date(offeredAt.getTime() + (timing.lastsMinutes ?? 30) * MINUTE);
  await tx.insert(s.offers).values({
    id: offerId,
    businessId,
    jobId,
    contractorPartyId,
    rank,
    reasons: { skills: ['general'], distanceMiles: rank + 1 },
    offeredAt,
    expiresAt,
  });
  const current = (await loadCurrentQuoteVersions(scope, [jobId])).get(jobId)!;
  await record(
    'offer.made',
    offerId,
    { jobId, contractorPartyId, rank, quoteVersionId: current.id },
    { jobId },
  );
  if (timing.response) {
    // A handyman answers inside the window; an offer that timed out is marked when the window shut.
    const respondedAt =
      timing.response === 'timed_out' ? expiresAt : new Date(offeredAt.getTime() + 5 * MINUTE);
    await tx
      .update(s.offers)
      .set({ response: timing.response, respondedAt })
      .where(and(eq(s.offers.businessId, businessId), eq(s.offers.id, offerId)));
    await record('offer.responded', offerId, { response: timing.response }, { jobId });
  }
  return offerId;
}

/** The Feed job fixture: the job, its post, and its three pictures in the order they were sent. */
export interface FeedJobFixture {
  jobId: string;
  postId: string;
  photos: { patio: string; door: string; hallway: string };
}

/** The question the quoter could not settle about the hallway floor, as the fixture's quote holds it. */
export const FEED_JOB_FLOOR_QUESTION = 'Are the hallway boards solid?';

/** A small thing still open about the decking, so every kind of part has something to check on arrival. */
export const FEED_JOB_PATIO_QUESTION = 'Do the patio tiles need cutting round the drain?';

/**
 * A job in the Feed with every field of its post filled: decking tiles, a door and a hallway floor,
 * the shape of a job a handyman had to price from a title alone. All of it is invented.
 *
 *   decking   sizes and a description in the scope; the customer supplies the tiles (said by her,
 *             stated by the scope, and on the quote at no charge); one small question still open
 *   door      sizes only, so the quote's steps describe it; he brings the hinges, the customer
 *             supplies the door; its line wrongly carries the floor's question, as one did in
 *             production, and the post puts it back on the floor
 *   floor     no materials on the quote; one question still open
 *
 * Its three pictures are described on the desk's record: the patio and the door get a caption and
 * a part, and the hallway's description names a street, so its caption is withheld.
 */
export async function seedFeedJobFixture(
  db: Database,
  seeded: SeededBusiness,
  now: Date = new Date(),
): Promise<FeedJobFixture> {
  const { businessId, parties } = seeded;
  const made = await withBusiness(db, { businessId }, async (scope) => {
    const { tx } = scope;
    const record = <T extends EventType>(
      type: T,
      subjectId: string,
      payload: EventPayload<T>,
      about: Pick<NewEvent, 'jobId' | 'partyId'> = {},
    ) =>
      appendEvent(scope, {
        type,
        actor: FIXTURES,
        subjectId,
        payload,
        idempotencyKey: `fixtures:feed-job:${type}:${subjectId}`,
        ...about,
      });

    const propertyId = randomUUID();
    await tx.insert(s.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '3 Fixture Yard', town: 'Nottingham' },
      postcode: 'NG7 1AA',
      dedupeKey: `3-fixture-yard-ng7-1aa-${propertyId}`,
      ownerPartyId: parties.customer,
    });
    await record('property.created', propertyId, {});
    const objectiveId = randomUUID();
    await tx.insert(s.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Decking tiles, a door and a hallway floor',
      requestedByPartyId: parties.customer,
      propertyId,
    });
    await record('objective.created', objectiveId, {}, { partyId: parties.customer });
    const jobId = randomUUID();
    await tx.insert(s.jobs).values({
      id: jobId,
      businessId,
      objectiveId,
      propertyId,
      customerPartyId: parties.customer,
      stage: 'scoping',
      scope: {
        summary: 'Lay decking tiles on the patio, hang an internal door and sand the hallway floor.',
        lines: [
          {
            lineId: 'decking',
            title: 'Lay decking tiles on the patio',
            detail: '330 x 242 cm, about 99 tiles. Clip-together tiles laid over the existing slabs.',
            category: 'flooring',
            assumptions: ['Customer supplies the tiles', 'Slabs are level and sound'],
            notIncluded: ['Levelling or replacing slabs'],
          },
          {
            lineId: 'door',
            title: 'Hang an internal door',
            detail: 'One door, 762 x 1981 mm',
            category: 'door_fitting',
            assumptions: ['Door supplied by the customer'],
            notIncluded: ['Painting the door'],
          },
          {
            lineId: 'floor',
            title: 'Sand the hallway floor',
            detail: 'Pine boards, about 6 m2. Sand back to bare wood and leave ready to seal.',
            category: 'flooring',
            assumptions: ['Hallway is cleared before the visit'],
            notIncluded: ['Sealing or varnishing'],
          },
        ],
      },
      createdAt: now,
    });
    await record(
      'job.created',
      jobId,
      { objectiveId, stage: 'scoping' },
      { jobId, partyId: parties.customer },
    );

    let sent = 0;
    const photo = async (name: string): Promise<string> => {
      const documentId = randomUUID();
      await tx.insert(s.documents).values({
        id: documentId,
        businessId,
        kind: 'customer_photo',
        storageKey: `fixtures/${businessId}/${jobId}/${name}.jpg`,
        durability: 'local_only',
        retentionClass: 'job_record',
        jobId,
        partyId: parties.customer,
        // In the order she sent them: the patio first, so page one opens on it.
        createdAt: new Date(now.getTime() + sent++),
      });
      await record('document.recorded', documentId, { kind: 'customer_photo' }, { jobId });
      return documentId;
    };
    const photos = { patio: '', door: '', hallway: '' };
    photos.patio = await photo('patio');
    photos.door = await photo('door');
    photos.hallway = await photo('hallway');

    // The desk's record of the conversation: what each picture shows, and what she said she supplies.
    const conversationId = randomUUID();
    await tx
      .insert(s.conversations)
      .values({ id: conversationId, businessId, partyId: parties.customer, jobId });
    await record('conversation.opened', conversationId, { partyId: parties.customer }, { jobId });
    const caseFileId = randomUUID();
    const turnId = randomUUID();
    const at = now.toISOString();
    const fact = (key: string, value: string, mediaId?: string) => ({
      id: randomUUID(),
      key,
      value,
      source: mediaId ? { kind: 'media_description', turnId, mediaId } : { kind: 'thread', turnId },
      at,
      by: 'scoping',
    });
    await tx.insert(s.caseFiles).values({
      id: caseFileId,
      businessId,
      conversationId,
      partyId: parties.customer,
      jobId,
      stage: 'scoping',
      openedAt: now,
      record: {
        id: caseFileId,
        openedAt: at,
        parties: [],
        turns: [],
        stage: 'scoping',
        stageHistory: [{ from: null, to: 'scoping', at, why: 'opened' }],
        facts: [
          fact('customer_supplies_tiles', 'yes'),
          fact(
            'media_image',
            'A bare concrete patio with a drain in one corner. Defects: one cracked slab. (confidence high)',
            photos.patio,
          ),
          fact('media_image', 'an unpainted internal door leaning against a wall', photos.door),
          fact(
            'media_image',
            'a hallway with pine boards and a parcel addressed to 14 Example Road on the mat',
            photos.hallway,
          ),
        ],
        ledger: [],
        held: [],
        releases: [],
        flags: [],
        intent: null,
        intentHistory: [],
        routes: [],
        amendments: [],
        scopingFrom: null,
        job: {
          type: 'decking tiles, a door and a hallway floor',
          location: 'NG7',
          quoteRef: null,
          bookingRef: null,
        },
        sends: [],
        sentRunIds: [],
        runs: [],
      },
    });
    await record('casefile.opened', caseFileId, { conversationId, partyId: parties.customer }, { jobId });
    return { jobId, photos };
  });

  await draftAgentQuote(
    db,
    { businessId },
    {
      jobId: made.jobId,
      pricedForPartyId: null,
      lines: [
        {
          lineKey: 'decking',
          description: 'Lay decking tiles on the patio',
          category: 'flooring',
          minutes: 180,
          materials: [],
          allowances: [{ name: 'Decking tiles', quantity: 99, unitCostPence: 0, customerSupplies: true }],
          confidence: 0.8,
          assumptions: ['Customer supplies the tiles', 'Slabs are level and sound'],
          notIncluded: ['Levelling or replacing slabs'],
          scopeSteps: [
            'Sweep and check the slabs',
            'Lay the tiles from the house wall out',
            'Cut the edge tiles to fit',
          ],
        },
        {
          lineKey: 'door',
          description: 'Hang an internal door',
          category: 'door_fitting',
          minutes: 120,
          materials: [],
          allowances: [
            { name: 'Door hinges 75mm', quantity: 3, unitCostPence: 250 },
            { name: 'Internal door', quantity: 1, unitCostPence: 0, customerSupplies: true },
          ],
          confidence: 0.8,
          assumptions: [
            'Door supplied by the customer',
            // On the wrong line, as production had it: the post gives it back to the floor.
            `Still to confirm: ${FEED_JOB_FLOOR_QUESTION} The handyman checks this on arrival.`,
          ],
          notIncluded: ['Painting the door'],
          scopeSteps: [
            'Hang the door on three hinges',
            'Fit the latch and handles',
            'Ease it to close cleanly',
          ],
        },
        {
          lineKey: 'floor',
          description: 'Sand the hallway floor',
          category: 'flooring',
          minutes: 240,
          materials: [],
          confidence: 0.6,
          assumptions: ['Hallway is cleared before the visit'],
          notIncluded: ['Sealing or varnishing'],
          scopeSteps: ['Punch down nails', 'Sand in three grades', 'Vacuum and wipe down'],
        },
      ],
      openQuestions: [
        { question: FEED_JOB_FLOOR_QUESTION, impact: 'medium', field: 'floor_type' },
        { question: 'Does the door frame need trimming?', impact: 'low', field: null },
        { question: FEED_JOB_PATIO_QUESTION, impact: 'low', field: null },
      ],
      explanation: 'Three jobs in one visit.',
      flexDays: {},
      attemptKey: `fixtures:feed-job:${made.jobId}`,
    },
    now,
  );

  const postId = await withBusiness(db, { businessId }, async (scope) => {
    await postJobToFeed(scope, made.jobId, now);
    const [post] = await scope.tx
      .select({ id: s.feedPosts.id })
      .from(s.feedPosts)
      .where(and(eq(s.feedPosts.businessId, businessId), eq(s.feedPosts.jobId, made.jobId)));
    if (!post) throw new Error('the Feed job fixture was not posted');
    return post.id;
  });
  return { ...made, postId };
}
