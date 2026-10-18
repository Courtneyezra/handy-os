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
import { loadCurrentQuoteVersions } from '@handy-os/quoting';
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
