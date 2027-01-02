/**
 * The synthetic seed: two businesses, each with a row in every table.
 *
 * There are two on purpose (decision Q5 of 5 Oct 2026). With one business a missing `business_id`
 * filter still returns the right rows; with two it returns someone else's, and a test sees it.
 *
 * Everyone here is invented. Phone numbers are in Ofcom's drama range (07700 900xxx, which no
 * subscriber can hold) and email addresses are under `.invalid` (RFC 2606), so nothing in the seed
 * can reach a real person. The two businesses deliberately share a handyman's number: a contact
 * point is unique within a business, never across them.
 */
import { randomUUID } from 'node:crypto';
import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  KB_TOPIC_TABLE,
  KNOWLEDGE_BASE_SEED,
  refuseProductionHost,
  systemActor,
  type EventPayload,
  type EventType,
  type LedgerAccount,
  type LedgerEntryKind,
  type NewEvent,
  type PostingDirection,
  type PricedLine,
} from '@handy-os/contracts';
import { and, eq } from 'drizzle-orm';
import { withBusiness, type BusinessScope, type Database } from './client';
import { appendEvent } from './events';
import { writeSetting } from './settings';
import * as s from './schema';
import { FIXTURE_SKUS } from './sku-fixtures';

const SEED = systemActor('seed');

export interface SeededBusiness {
  businessId: string;
  slug: string;
  parties: {
    owner: string;
    admin: string;
    operator: string;
    contractor: string;
    /** A second handyman, VAT registered, with a self-billing agreement. */
    vatContractor: string;
    customer: string;
    landlordOrg: string;
    landlordAgent: string;
    tenant: string;
  };
  contractorPhone: string;
  /** The operator's linked login: the id the hosted provider knows them by. */
  operatorLogin: { id: string; provider: 'clerk'; subject: string };
  customerPhoneIdentifierId: string;
  propertyId: string;
  objectiveId: string;
  jobId: string;
  taskIds: [string, string];
  offerId: string;
  assignmentId: string;
  contractorProfileId: string;
  availabilityPatternId: string;
  availabilityExceptionId: string;
  blockedDateId: string;
  conversationId: string;
  caseFileId: string;
  inboundTurnId: string;
  outboundTurnId: string;
  consentId: string;
  documentId: string;
  settingId: string;
  /** The lead agent's seeded `chat_scoping` entry of `state_config`, at version 1. */
  stateConfigId: string;
  /** The business's own number, which it sends WhatsApp and SMS from and is rung on. */
  businessPhone: string;
  /** The business's own mailbox. */
  businessEmail: string;
  customerPhone: string;
  customerEmail: string;
  callId: string;
  /** A finished bridged call, so the seed does not hold the handyman's one open bridge. */
  bridgeCallId: string;
  invoiceId: string;
  payoutId: string;
  /** The fixture catalogue (sku-fixtures.ts), by code. */
  skuIds: Record<string, string>;
  /** The seeded job's quote: the engine's draft, two lines, one material on each. */
  quoteId: string;
  quoteVersionId: string;
  quoteLineIds: [string, string];
  /** The address the seeded quote is opened at. */
  quoteLinkId: string;
  quoteLinkToken: string;
  quotePriceLockId: string;
  /** The seeded job's place in the handyman's diary, and the book-and-pay that took its deposit. */
  bookingId: string;
  checkoutId: string;
  /** The seeded job's parts for one merchant, and the branch it names. */
  supplierOrderId: string;
  merchantBranchId: string;
}

export interface SeededBusinesses {
  first: SeededBusiness;
  second: SeededBusiness;
}

interface Spec {
  slug: string;
  tradingName: string;
  isTest: boolean;
  /** An invented VAT number, or null while the business is not registered. */
  vatNumber: string | null;
  /** The block of the drama range this business's own numbers come from. */
  phoneBlock: number;
}

/** The one number both businesses hold: the same handyman working for two trading names. */
const SHARED_CONTRACTOR_PHONE = '+447700900100';

async function seedBusiness(db: Database, spec: Spec): Promise<SeededBusiness> {
  const businessId = randomUUID();
  return withBusiness(db, { businessId }, async (scope) => {
    const { tx } = scope;
    const record = <T extends EventType>(
      type: T,
      subjectId: string,
      payload: EventPayload<T>,
      about: Pick<NewEvent, 'jobId' | 'partyId' | 'channel'> = {},
    ) =>
      appendEvent(scope, {
        type,
        actor: SEED,
        subjectId,
        payload,
        idempotencyKey: `seed:${type}:${subjectId}`,
        ...about,
      });
    const phone = (n: number) => `+4477009${String(spec.phoneBlock * 100 + n).padStart(5, '0')}`;

    await tx.insert(s.businesses).values({
      id: businessId,
      slug: spec.slug,
      tradingName: spec.tradingName,
      region: 'Nottingham',
      isTest: spec.isTest,
      vatRegistered: spec.vatNumber !== null,
      vatNumber: spec.vatNumber,
    });
    await record('business.created', businessId, { slug: spec.slug });

    const party = async (kind: 'person' | 'org', displayName: string) => {
      const id = randomUUID();
      await tx.insert(s.parties).values({ id, businessId, kind, displayName, createdFrom: 'seed' });
      await record('party.created', id, { kind, createdFrom: 'seed' }, { partyId: id });
      return id;
    };
    const parties = {
      owner: await party('person', 'Test Owner'),
      admin: await party('person', 'Test Admin'),
      operator: await party('person', 'Test Operator'),
      contractor: await party('person', 'Test Handyman'),
      vatContractor: await party('person', 'Test Joiner'),
      customer: await party('person', 'Test Customer'),
      landlordOrg: await party('org', 'Test Lettings Ltd'),
      landlordAgent: await party('person', 'Test Agent'),
      tenant: await party('person', 'Test Tenant'),
    };

    const identifier = async (partyId: string, kind: 'phone_e164' | 'email', value: string) => {
      const id = randomUUID();
      await tx
        .insert(s.partyIdentifiers)
        .values({ id, businessId, partyId, kind, value, source: 'seed', isPrimary: true });
      await record('party.identifier_added', id, { partyId, kind }, { partyId });
      return id;
    };
    await identifier(parties.contractor, 'phone_e164', SHARED_CONTRACTOR_PHONE);
    const customerPhone = phone(1);
    const customerEmail = `customer@${spec.slug}.example.invalid`;
    const customerPhoneIdentifierId = await identifier(parties.customer, 'phone_e164', customerPhone);
    await identifier(parties.customer, 'email', customerEmail);
    await identifier(parties.tenant, 'phone_e164', phone(2));

    const membershipId = randomUUID();
    await tx.insert(s.memberships).values({
      id: membershipId,
      businessId,
      partyId: parties.landlordAgent,
      orgPartyId: parties.landlordOrg,
      role: 'landlord_agent',
    });
    await record('party.membership_added', membershipId, {
      partyId: parties.landlordAgent,
      orgPartyId: parties.landlordOrg,
      role: 'landlord_agent',
    });

    const roles = [
      [parties.owner, 'owner'],
      [parties.admin, 'admin'],
      [parties.operator, 'operator'],
      [parties.contractor, 'contractor'],
      [parties.customer, 'customer'],
      [parties.landlordAgent, 'landlord'],
      [parties.tenant, 'tenant'],
    ] as const;
    for (const [partyId, role] of roles) {
      const id = randomUUID();
      await tx.insert(s.roleAssignments).values({ id, businessId, partyId, role, grantedBy: SEED });
      await record('role.assigned', id, { partyId, role }, { partyId });
    }

    // An invented login id, not one any provider issued. Both businesses hold the same one: the same
    // person signing in to two trading names is a party in each.
    const operatorLogin = { id: randomUUID(), provider: 'clerk', subject: 'user_seedoperator' } as const;
    await tx.insert(s.loginIdentities).values({
      id: operatorLogin.id,
      businessId,
      partyId: parties.operator,
      provider: operatorLogin.provider,
      subject: operatorLogin.subject,
      invitedBy: SEED,
      linkedAt: new Date('2026-10-05T09:00:00Z'),
    });
    await record(
      'login.linked',
      operatorLogin.id,
      { partyId: parties.operator, provider: operatorLogin.provider },
      { partyId: parties.operator },
    );

    const propertyId = randomUUID();
    await tx.insert(s.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '1 Test Street', town: 'Nottingham' },
      postcode: 'NG1 1AA',
      dedupeKey: '1-test-street-ng11aa',
      ownerPartyId: parties.landlordOrg,
      managingPartyId: parties.landlordAgent,
    });
    await record('property.created', propertyId, {});

    const landlordId = randomUUID();
    await tx
      .insert(s.landlords)
      .values({ id: landlordId, businessId, partyId: parties.landlordAgent, kind: 'manager', addedBy: SEED });
    await record(
      'landlord.added',
      landlordId,
      { partyId: parties.landlordAgent, kind: 'manager' },
      { partyId: parties.landlordAgent },
    );
    const noteId = randomUUID();
    await tx.insert(s.landlordNotes).values({
      id: noteId,
      businessId,
      landlordId,
      body: 'Rang to say hello.',
      spoke: true,
      notedBy: SEED,
    });
    await record('landlord.noted', noteId, { landlordId, spoke: true });
    const officeNoteId = randomUUID();
    await tx.insert(s.notes).values({
      id: officeNoteId,
      businessId,
      partyId: parties.landlordOrg,
      body: 'Prefers a text before a visit.',
      notedBy: SEED,
    });
    await record('note.added', officeNoteId, {}, { partyId: parties.landlordOrg });
    const tenancyId = randomUUID();
    await tx.insert(s.tenancies).values({
      id: tenancyId,
      businessId,
      landlordId,
      propertyId,
      tenantPartyId: parties.tenant,
      givenName: 'Test Tenant',
      addedBy: SEED,
    });
    await record(
      'tenancy.started',
      tenancyId,
      { landlordId, propertyId, tenantPartyId: parties.tenant },
      { partyId: parties.tenant },
    );
    const visitId = randomUUID();
    const dueOn = '2026-10-07';
    await tx
      .insert(s.homeVisits)
      .values({ id: visitId, businessId, landlordId, propertyId, status: 'planned', dueOn });
    await record('home_visit.planned', visitId, { landlordId, propertyId, dueOn });
    const wishId = randomUUID();
    await tx.insert(s.homeIssues).values({
      id: wishId,
      businessId,
      landlordId,
      propertyId,
      tenantPartyId: parties.tenant,
      kind: 'wish',
      status: 'wished',
      title: 'Sticking bedroom window',
      createdBy: SEED,
    });
    await record('home_issue.recorded', wishId, { propertyId, kind: 'wish', jobId: null });
    const checkId = randomUUID();
    await tx
      .insert(s.homeVisitChecks)
      .values({ id: checkId, businessId, visitId, position: 0, kind: 'room', name: 'Kitchen' });
    await record('home_visit_check.added', checkId, { visitId, kind: 'room' });
    const certificateId = randomUUID();
    await tx.insert(s.documents).values({
      id: certificateId,
      businessId,
      kind: 'certificate',
      storageKey: `seed/${certificateId}.pdf`,
      durability: 'local_only',
      retentionClass: 'job_record',
    });
    await record('document.recorded', certificateId, { kind: 'certificate' });
    const paperId = randomUUID();
    await tx.insert(s.homePapers).values({
      id: paperId,
      businessId,
      landlordId,
      propertyId,
      kind: 'gas_safety',
      dueOn: '2027-03-03',
      documentId: certificateId,
      addedBy: SEED,
    });
    await record('home_paper.added', paperId, { propertyId, kind: 'gas_safety' });
    const placeId = randomUUID();
    await tx.insert(s.homePlaces).values({
      id: placeId,
      businessId,
      landlordId,
      propertyId,
      kind: 'stopcock',
      location: 'Under the kitchen sink, behind the bleach',
      updatedBy: SEED,
    });
    await record('home_place.set', placeId, { propertyId, kind: 'stopcock' });
    const itemId = randomUUID();
    await tx.insert(s.homeItems).values({
      id: itemId,
      businessId,
      landlordId,
      propertyId,
      item: 'Boiler',
      make: 'Worcester',
      model: 'Greenstar 30i',
      year: 2019,
      addedBy: SEED,
    });
    await record('home_item.added', itemId, { propertyId });
    const planId = randomUUID();
    await tx.insert(s.landlordPlans).values({
      id: planId,
      businessId,
      landlordId,
      agreementVersion: 1,
      agreedAt: new Date('2026-10-07T09:00:00Z'),
      agreedBy: SEED,
      spendingLimitPence: 15_000,
      emergencyLimitPence: 25_000,
    });
    await record('landlord_plan.started', planId, { landlordId, agreementVersion: 1 });
    const recapId = randomUUID();
    await tx.insert(s.landlordRecaps).values({
      id: recapId,
      businessId,
      landlordId,
      planId,
      fromAt: new Date('2026-01-01T00:00:00Z'),
      untilAt: new Date('2026-10-01T00:00:00Z'),
      expiresAt: new Date('2027-10-01T00:00:00Z'),
      tokenHash: '0'.repeat(64),
      snapshot: [{ propertyId, repairs: 0, sorted: 0, visits: 0, spentPence: 0 }],
    });
    await record('landlord_recap.issued', recapId, { planId });
    const planHomeId = randomUUID();
    await tx.insert(s.landlordPlanHomes).values({
      id: planHomeId,
      businessId,
      planId,
      propertyId,
      addedAt: new Date('2026-10-07T09:00:00Z'),
      joinedPence: 3000,
      joinedRoomFeePence: 0,
    });
    await record('landlord_plan_home.added', planHomeId, { planId, propertyId });
    const chargeId = randomUUID();
    await tx.insert(s.landlordCharges).values({
      id: chargeId,
      businessId,
      planId,
      periodNumber: 0,
      periodStart: '2026-10-07',
      pence: 3000,
      homes: [propertyId],
      homePence: [3000],
      tryOn: '2026-10-07',
    });
    await record('landlord_charge.raised', chargeId, {
      planId,
      periodStart: '2026-10-07',
      pence: 3000,
      homes: 1,
    });
    const spamTagId = randomUUID();
    await tx.insert(s.spamTags).values({
      id: spamTagId,
      businessId,
      partyId: parties.customer,
      address: `seller-${businessId}@example.invalid`,
      taggedBy: 'agent:spam_tag',
      confidence: 97,
      status: 'untagged',
      taggedAt: new Date('2026-10-07T09:00:00Z'),
    });
    await record('spam_tag.added', spamTagId, { partyId: parties.customer, status: 'untagged' });
    const scoreDayId = randomUUID();
    await tx.insert(s.deskScoreDays).values({
      id: scoreDayId,
      businessId,
      day: '2026-10-06',
      counts: { chats: 1, replies_sent: 2 },
    });
    await record('desk_score.recorded', scoreDayId, { day: '2026-10-06' });

    const objectiveId = randomUUID();
    await tx.insert(s.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Fix the dripping kitchen tap',
      requestedByPartyId: parties.customer,
      propertyId,
    });
    await record('objective.created', objectiveId, {}, { partyId: parties.customer });

    const jobId = randomUUID();
    await tx
      .insert(s.jobs)
      .values({ id: jobId, businessId, objectiveId, propertyId, customerPartyId: parties.customer });
    await record(
      'job.created',
      jobId,
      { objectiveId, stage: 'enquiry' },
      { jobId, partyId: parties.customer },
    );
    await tx.update(s.jobs).set({ stage: 'scoping' }).where(eq(s.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: SEED,
      subjectId: jobId,
      payload: { from: 'enquiry', to: 'scoping' },
      idempotencyKey: `seed:job.stage_changed:${jobId}:scoping`,
      jobId,
    });

    const visitJobId = randomUUID();
    await tx
      .insert(s.jobs)
      .values({ id: visitJobId, businessId, objectiveId, propertyId, customerPartyId: parties.customer });
    await record(
      'job.created',
      visitJobId,
      { objectiveId, stage: 'enquiry' },
      { jobId: visitJobId, partyId: parties.customer },
    );
    const nightId = randomUUID();
    await tx.insert(s.nightVisits).values({
      id: nightId,
      businessId,
      jobId,
      visitJobId,
      propertyId,
      planId,
      status: 'off',
      chain: [],
      minutes: 60,
      pricePence: 9_000,
      reportedAt: new Date('2026-10-08T23:10:00Z'),
    });
    await record('night_visit.opened', nightId, { jobId, visitJobId, planId, pricePence: 9_000 }, { jobId });

    const task = async (title: string) => {
      const id = randomUUID();
      await tx.insert(s.tasks).values({
        id,
        businessId,
        jobId,
        title,
        trade: 'plumbing',
        requiredSkills: ['plumbing'],
        capability: 'human',
        estimatedMinutes: 45,
      });
      await record('task.created', id, { jobId }, { jobId });
      return id;
    };
    const taskIds: [string, string] = [
      await task('Replace the tap cartridge'),
      await task('Reseal round the sink'),
    ];
    const dependencyId = randomUUID();
    await tx
      .insert(s.taskDependencies)
      .values({ id: dependencyId, businessId, taskId: taskIds[1], dependsOnTaskId: taskIds[0] });
    await record(
      'task.dependency_added',
      dependencyId,
      { taskId: taskIds[1], dependsOnTaskId: taskIds[0] },
      { jobId },
    );

    // What the seeded handyman does, where and when: plumbing within ten miles of the middle of
    // Nottingham, Mondays, with one day off typed in and the business shut on one date.
    const contractorProfileId = randomUUID();
    await tx.insert(s.contractorProfiles).values({
      id: contractorProfileId,
      businessId,
      partyId: parties.contractor,
      skills: ['plumbing'],
      baseLatitude: 52.9548,
      baseLongitude: -1.1581,
      radiusMiles: 10,
      approvedAt: new Date('2026-10-01T09:00:00Z'),
      insuredUntil: '2027-10-01',
      updatedBy: SEED,
    });
    await record(
      'contractor.profile_set',
      contractorProfileId,
      { partyId: parties.contractor },
      { partyId: parties.contractor },
    );
    const gasPhotoId = randomUUID();
    await tx.insert(s.documents).values({
      id: gasPhotoId,
      businessId,
      kind: 'gas_safe_card',
      storageKey: `seed/${gasPhotoId}.jpg`,
      durability: 'local_only',
      retentionClass: 'job_record',
      partyId: parties.vatContractor,
    });
    await record('document.recorded', gasPhotoId, { kind: 'gas_safe_card' });
    const gasCardId = randomUUID();
    await tx.insert(s.gasCards).values({
      id: gasCardId,
      businessId,
      partyId: parties.vatContractor,
      licenceNumber: '0000000',
      frontDocumentId: gasPhotoId,
      backDocumentId: gasPhotoId,
      status: 'sent',
      sentAt: new Date('2026-10-01T09:00:00Z'),
    });
    await record(
      'gas_card.sent',
      gasCardId,
      { partyId: parties.vatContractor },
      { partyId: parties.vatContractor },
    );

    // Invented pay rates, separate from the customer card, so synthetic offers meet the contribution floor.
    const rateCardId = randomUUID();
    await tx.insert(s.contractorRateCards).values({
      id: rateCardId,
      businessId,
      partyId: parties.contractor,
      hourlyPence: 1000,
      minimumChargePence: 6000,
      materialsMarkupBps: 1500,
      updatedBy: SEED,
    });
    await record(
      'contractor.rate_card_set',
      rateCardId,
      { partyId: parties.contractor, hourlyPence: 1000, minimumChargePence: 6000, materialsMarkupBps: 1500 },
      { partyId: parties.contractor },
    );

    const availabilityPatternId = randomUUID();
    await tx.insert(s.availabilityPatterns).values({
      id: availabilityPatternId,
      businessId,
      partyId: parties.contractor,
      dayOfWeek: 1,
      startTime: '09:00',
      endTime: '18:00',
      isActive: true,
      confirmedBy: SEED,
      confirmedAt: new Date('2026-10-05T09:00:00Z'),
    });
    await record(
      'availability.pattern_set',
      availabilityPatternId,
      { partyId: parties.contractor, dayOfWeek: 1, isActive: true },
      { partyId: parties.contractor },
    );

    const availabilityExceptionId = randomUUID();
    await tx.insert(s.availabilityExceptions).values({
      id: availabilityExceptionId,
      businessId,
      partyId: parties.contractor,
      day: '2026-10-19',
      isAvailable: false,
      setBy: SEED,
    });
    await record(
      'availability.exception_set',
      availabilityExceptionId,
      { partyId: parties.contractor, day: '2026-10-19', isAvailable: false },
      { partyId: parties.contractor },
    );

    const onCallNightId = randomUUID();
    await tx.insert(s.onCallNights).values({
      id: onCallNightId,
      businessId,
      partyId: parties.contractor,
      night: '2026-09-01',
      setBy: SEED,
    });
    await record(
      'availability.on_call_set',
      onCallNightId,
      { partyId: parties.contractor, night: '2026-09-01' },
      { partyId: parties.contractor },
    );

    const blockedDateId = randomUUID();
    await tx.insert(s.blockedDates).values({
      id: blockedDateId,
      businessId,
      day: '2026-12-24',
      reason: 'Closed for Christmas Eve',
      blockedBy: SEED,
    });
    await record('availability.date_blocked', blockedDateId, { day: '2026-12-24' });

    const conversationId = randomUUID();
    await tx
      .insert(s.conversations)
      .values({ id: conversationId, businessId, partyId: parties.customer, jobId });
    await record(
      'conversation.opened',
      conversationId,
      { partyId: parties.customer },
      { jobId, partyId: parties.customer },
    );
    const chatMarkId = randomUUID();
    await tx.insert(s.deskChatMarks).values({
      id: chatMarkId,
      businessId,
      month: '2026-09',
      conversationId,
    });
    await record('desk_marks.drawn', chatMarkId, { month: '2026-09' });

    const turn = async (direction: 'inbound' | 'outbound', body: string) => {
      const id = randomUUID();
      await tx.insert(s.turns).values({
        id,
        businessId,
        conversationId,
        direction,
        channel: 'whatsapp',
        partyIdentifierId: customerPhoneIdentifierId,
        status: direction === 'outbound' ? 'sent' : 'received',
        body,
        approver: direction === 'outbound' ? `party:${parties.operator}` : null,
        retentionClass: 'conversation',
        jobId,
      });
      await record(
        'turn.recorded',
        id,
        { conversationId, direction, channel: 'whatsapp', jobId },
        { jobId, channel: 'whatsapp' },
      );
      return id;
    };
    const inboundTurnId = await turn('inbound', 'Hi, my kitchen tap is dripping. Can you take a look?');
    const outboundTurnId = await turn(
      'outbound',
      'Thanks for getting in touch. Is it dripping from the spout or the base?',
    );

    // The seeded turn is history the desk has been through, so it is not left on the desk's queue.
    await tx
      .update(s.eventOutbox)
      .set({ status: 'delivered', deliveredAt: new Date() })
      .where(eq(s.eventOutbox.businessId, businessId));

    // The desk's record of that conversation, as it stands once the job is done: closed, so the
    // customer's next message opens a new one.
    const caseFileId = randomUUID();
    const openedAt = '2026-10-05T08:55:00.000Z';
    await tx.insert(s.caseFiles).values({
      id: caseFileId,
      businessId,
      conversationId,
      partyId: parties.customer,
      jobId,
      stage: 'done',
      isOpen: false,
      openedAt: new Date(openedAt),
      record: {
        id: caseFileId,
        openedAt,
        parties: [
          {
            personId: parties.customer,
            role: 'known_customer',
            name: 'Test Customer',
            canonical: `phone:${customerPhone}`,
            channels: [{ kind: 'whatsapp', address: customerPhone, lastInboundAt: openedAt }],
            prefersText: false,
            alreadyRung: false,
            callOffered: false,
          },
        ],
        turns: [
          {
            id: inboundTurnId,
            at: openedAt,
            channel: 'whatsapp',
            direction: 'inbound',
            partyId: parties.customer,
            kind: 'text',
            body: 'Hi, my kitchen tap is dripping. Can you take a look?',
            media: [],
            runId: null,
            approver: null,
          },
        ],
        stage: 'done',
        stageHistory: [
          { from: null, to: 'first_contact', at: openedAt, why: 'opened' },
          { from: 'first_contact', to: 'done', at: '2026-10-05T16:00:00.000Z', why: 'the job is done' },
        ],
        facts: [],
        ledger: [],
        held: [],
        releases: [],
        flags: [],
        intent: null,
        intentHistory: [],
        routes: [],
        amendments: [],
        scopingFrom: null,
        job: { type: 'dripping kitchen tap', location: 'NG1 1AA', quoteRef: null, bookingRef: null },
        sends: [],
        sentRunIds: [],
        runs: [],
      },
    });
    await record(
      'casefile.opened',
      caseFileId,
      { conversationId, partyId: parties.customer },
      { jobId, partyId: parties.customer },
    );

    // One agent decision on that case. The event carries ids only; its one-line rationale is words,
    // so it sits in its own row, which erasure can empty.
    const decisionId = randomUUID();
    await record(
      'agent.decided',
      caseFileId,
      {
        decisionId,
        agent: 'lead',
        action: 'send_message',
        tool: 'send_message',
        arguments: { channel: 'whatsapp' },
        autonomy: 'auto',
        turnId: null,
      },
      { jobId },
    );
    await tx.insert(s.decisionRationales).values({
      id: decisionId,
      businessId,
      caseFileId,
      rationale: 'The job and the location are known; one question remains.',
    });
    await record('agent.rationale_recorded', decisionId, { caseFileId });

    const consentId = randomUUID();
    await tx.insert(s.consents).values({
      id: consentId,
      businessId,
      partyIdentifierId: customerPhoneIdentifierId,
      kind: 'opt_out',
      scope: 'marketing',
      channel: 'whatsapp',
      recordedFromTurnId: inboundTurnId,
    });
    await record(
      'consent.recorded',
      consentId,
      { kind: 'opt_out', scope: 'marketing' },
      { partyId: parties.customer },
    );

    const documentId = randomUUID();
    await tx.insert(s.documents).values({
      id: documentId,
      businessId,
      kind: 'customer_photo',
      storageKey: `seed/${businessId}/dripping-tap.jpg`,
      durability: 'local_only',
      retentionClass: 'job_record',
      jobId,
      partyId: parties.customer,
    });
    await record('document.recorded', documentId, { kind: 'customer_photo' }, { jobId });

    // A receipt Ben already checked, so the open queue stays empty of the seed. Both the raise and
    // the resolve are events: the guard refuses a row change that has none.
    const exceptionId = randomUUID();
    await tx.insert(s.exceptions).values({
      id: exceptionId,
      businessId,
      jobId,
      kind: 'receipt_to_check',
      reason: 'receipt',
      urgency: 10,
      context: { documentId },
      publicKey: `receipt_to_check:${documentId}`,
      raisedAt: new Date('2026-10-05T12:00:00Z'),
      raisedBy: SEED,
      assignee: 'desk',
    });
    await record(
      'exception.raised',
      exceptionId,
      { jobId, kind: 'receipt_to_check', reason: 'receipt', urgency: 10, assignee: 'desk' },
      { jobId },
    );
    await tx
      .update(s.exceptions)
      .set({
        resolvedAt: new Date('2026-10-05T12:05:00Z'),
        resolvedBy: SEED,
        resolution: 'checked',
      })
      .where(and(eq(s.exceptions.businessId, businessId), eq(s.exceptions.id, exceptionId)));
    await record('exception.resolved', exceptionId, { resolution: 'checked' }, { jobId });

    // The commitment that card was, closed with it, so no open commitment stands in the seed either.
    const commitmentId = randomUUID();
    await tx.insert(s.commitments).values({
      id: commitmentId,
      businessId,
      kind: 'card',
      sourceKey: `card:${exceptionId}`,
      jobId,
      accountableRole: 'operator',
      holder: 'rules',
      originalDueAt: new Date('2026-10-06T12:00:00Z'),
      dueAt: new Date('2026-10-06T12:00:00Z'),
      dueBasis: 'review_target',
      nextActionId: 'check_payment',
      closingEvidence: `card:${exceptionId}:resolved:checked`,
      state: 'closed',
      openedBy: SEED,
      openedAt: new Date('2026-10-05T12:00:00Z'),
      closedAt: new Date('2026-10-05T12:05:00Z'),
    });
    await record(
      'commitment.opened',
      commitmentId,
      {
        kind: 'card',
        sourceKey: `card:${exceptionId}`,
        holder: 'rules',
        dueAt: '2026-10-06T12:00:00.000Z',
        dueBasis: 'review_target',
      },
      { jobId },
    );
    await record(
      'commitment.closed',
      commitmentId,
      { evidence: `card:${exceptionId}:resolved:checked` },
      { jobId },
    );

    // A message the provider confirmed, under the key it was recorded with before it was asked.
    const effectId = randomUUID();
    await tx.insert(s.effectIntents).values({
      id: effectId,
      businessId,
      effectKey: `message:seed:${effectId}:whatsapp:0`,
      kind: 'message',
      operation: 'agent.desk',
      subjectRef: `turn:${effectId}`,
      provider: 'whatsapp',
      state: 'confirmed',
      submissions: 1,
      providerReference: 'SM_seed',
      localReceipt: 'reply:SM_seed',
    });
    await record(
      'effect_intent.recorded',
      effectId,
      { kind: 'message', operation: 'agent.desk', amountPence: null },
      { jobId },
    );

    // A scoped grant the operator held on the seed's job, for a window that has ended, so no live right stands in the seed.
    const grantId = randomUUID();
    await tx.insert(s.accessGrants).values({
      id: grantId,
      businessId,
      holderPartyId: parties.operator,
      subjects: [jobId],
      operations: ['seed_operation'],
      validFrom: new Date('2026-10-05T12:00:00Z'),
      validUntil: new Date('2026-10-06T12:00:00Z'),
      scope: 'seed: a grant whose window has ended',
      grantedBy: SEED,
    });
    await record(
      'grant.issued',
      grantId,
      {
        holderPartyId: parties.operator,
        subjects: [jobId],
        operations: ['seed_operation'],
        version: 1,
        validFrom: '2026-10-05T12:00:00.000Z',
        validUntil: '2026-10-06T12:00:00.000Z',
      },
      { partyId: parties.operator },
    );

    // An erasure carried out for someone who wrote once and asked to be forgotten. Their party row
    // stays (nothing is deleted) with the name gone; the request is the record that it was done.
    const erasedPartyId = randomUUID();
    await tx.insert(s.parties).values({
      id: erasedPartyId,
      businessId,
      kind: 'person',
      displayName: 'Erased person',
      createdFrom: 'whatsapp',
      erasedAt: new Date('2026-10-06T09:00:00Z'),
    });
    await record('party.created', erasedPartyId, { kind: 'person', createdFrom: 'whatsapp' });
    const erasureRequestId = randomUUID();
    await tx.insert(s.erasureRequests).values({
      id: erasureRequestId,
      businessId,
      partyId: erasedPartyId,
      requestedBy: SEED,
      verifiedBy: 'same_number',
      requestedAt: new Date('2026-10-06T09:00:00Z'),
      completedAt: new Date('2026-10-06T09:00:00Z'),
      summary: { redacted: { parties: 1 }, kept: {} },
    });
    await record(
      'erasure.requested',
      erasureRequestId,
      { partyId: erasedPartyId, verifiedBy: 'same_number' },
      { partyId: erasedPartyId },
    );
    await record(
      'erasure.completed',
      erasureRequestId,
      { redacted: { parties: 1 }, kept: {} },
      { partyId: erasedPartyId },
    );

    await writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value: APPROVED_TEMPLATES, by: SEED });
    // Off here, so a seeded business never places a customer by chance: the shipped default is on at one in two.
    await writeSetting(scope, {
      key: 'desk.tailoring',
      value: { enabled: false, standardPercent: 50, since: null },
      by: SEED,
    });
    // Off here, so a seeded business sends Handy's price the moment it is made, as the signed journeys
    // play it; the shipped default waits 3 to 8 minutes, and a test of the wait sets its own.
    await writeSetting(scope, {
      key: 'quoting.send_wait',
      value: { minMinutes: 0, maxMinutes: 0 },
      by: SEED,
    });
    const { settingId } = await writeSetting(scope, {
      key: 'matching.offer_timeout_minutes',
      value: 30,
      by: SEED,
    });
    // A founder setting change that waited for Ben's co-sign and was declined, so the table is seeded
    // like every other and nothing waits in a test's queue.
    const settingProposalId = randomUUID();
    await tx.insert(s.settingProposals).values({
      id: settingProposalId,
      businessId,
      settingId: 'deposit',
      signer: 'ben',
      edit: { labourPercent: 40, payInFullPercent: 3 },
      base: { labourPercent: 30, payInFullPercent: 3 },
      preview: { changes: [{ label: 'Deposit on labour', before: '30%', after: '40%' }], notes: [] },
      proposedBy: SEED,
      status: 'declined',
      decidedBy: SEED,
      decidedAt: new Date('2026-10-01T09:00:00Z'),
    });
    await record('setting.proposed', settingProposalId, { settingId: 'deposit', signer: 'ben' });
    await record('setting.proposal_decided', settingProposalId, { settingId: 'deposit', status: 'declined' });

    // The lead agent's entry for scoping in chat, so the table is seeded like every other. The
    // repository's own entries are synced over it by version (@handy-os/desk, `syncStateConfig`).
    const stateConfigId = randomUUID();
    await tx.insert(s.stateConfig).values({
      id: stateConfigId,
      businessId,
      state: 'chat_scoping',
      version: 1,
      instructions: 'Scope the job in chat: what needs doing, where, and how soon. Offer a call when stuck.',
      tools: ['update_brief', 'offer_call', 'business_facts', 'send_message', 'transition'],
      toolBudget: 6,
      questionBudget: 4,
      nudges: [{ afterMinutes: 120, workingHoursOnly: true }],
      changedBy: SEED,
    });
    await record('state_config.set', stateConfigId, { state: 'chat_scoping', version: 1 });

    // The knowledge base's repository seed, so Ben's page shows its drafts on a dev database and the
    // bench. The same rows @handy-os/desk `loadKnowledgeBaseSeed` writes: a draft each, approved only
    // where a ruling or dated captain decision signed the words; a loader run over the seeded business adds nothing.
    for (const item of KNOWLEDGE_BASE_SEED.entries) {
      const entryId = randomUUID();
      const versionId = randomUUID();
      await tx.insert(s.knowledgeBaseEntries).values({
        id: entryId,
        businessId,
        key: item.key,
        topic: item.topic,
        question: item.question,
        status: item.approvedBy ? 'approved' : 'draft',
        source: item.source,
        factCheck: item.factCheck ?? 'not_needed',
        factCheckNote: item.factCheckNote ?? null,
        createdBy: SEED,
        changedBy: SEED,
      });
      await record('knowledge_base_entry.created', entryId, {
        topic: item.topic,
        status: item.approvedBy ? 'approved' : 'draft',
        factCheck: item.factCheck ?? 'not_needed',
      });
      await tx.insert(s.knowledgeBaseVersions).values({
        id: versionId,
        businessId,
        entryId,
        version: 1,
        question: item.question,
        words: item.words,
        status: item.approvedBy ? 'approved' : 'draft',
        writtenBy: SEED,
        ...(item.approvedBy ? { approvedBy: SEED, approvedAt: new Date() } : {}),
      });
      await record(
        item.approvedBy ? 'knowledge_base_version.approved' : 'knowledge_base_version.drafted',
        versionId,
        item.approvedBy
          ? { entryId, version: 1, signs: KB_TOPIC_TABLE[item.topic].signs }
          : { entryId, version: 1 },
      );
    }

    // The handyman Feed: one job Handy staged and timed, with the seeded handyman's guess, his
    // reaction and a comment, so every Feed table is seeded like every other.
    const feedPostId = randomUUID();
    await tx.insert(s.feedPosts).values({
      id: feedPostId,
      businessId,
      kind: 'staged',
      title: 'Fit a TV bracket to a plasterboard wall',
      body: 'Filmed start to finish by Handy. Bracket supplied, cables left on show.',
      parts: [{ title: 'Fit a TV bracket to a plasterboard wall' }],
      actualMinutes: 70,
      postedBy: SEED,
    });
    await record('feed_post.posted', feedPostId, { kind: 'staged', jobId: null, parts: 1, media: 0 });
    const feedGuessId = randomUUID();
    await tx.insert(s.feedGuesses).values({
      id: feedGuessId,
      businessId,
      postId: feedPostId,
      part: 0,
      partyId: parties.contractor,
      minutes: 90,
    });
    await record('feed_guess.set', feedGuessId, { postId: feedPostId, part: 0, minutes: 90 });
    const feedReactionId = randomUUID();
    await tx.insert(s.feedReactions).values({
      id: feedReactionId,
      businessId,
      postId: feedPostId,
      partyId: parties.contractor,
      kind: 'bullseye',
    });
    await record('feed_reaction.set', feedReactionId, { postId: feedPostId, kind: 'bullseye' });
    const feedCommentId = randomUUID();
    await tx.insert(s.feedComments).values({
      id: feedCommentId,
      businessId,
      postId: feedPostId,
      partyId: parties.contractor,
      body: 'Use the long fixings on old plasterboard.',
    });
    await record('feed_comment.posted', feedCommentId, { postId: feedPostId });

    // One stored drive, between two sectors, so the table is seeded like every other. Not a door.
    const travelTimeId = randomUUID();
    await tx.insert(s.travelTimes).values({
      id: travelTimeId,
      businessId,
      fromKey: 'NG1 1',
      toKey: 'NG2 1',
      minutes: 12,
      metres: 4_500,
      source: 'osrm',
    });
    await record('travel.recorded', travelTimeId, {
      fromKey: 'NG1 1',
      toKey: 'NG2 1',
      minutes: 12,
      source: 'osrm',
    });

    // The business's own addresses: one number for WhatsApp, SMS and calls, and one mailbox.
    const businessPhone = phone(90);
    const businessEmail = `hello@${spec.slug}.example.invalid`;
    for (const channel of ['whatsapp', 'sms', 'call', 'email'] as const) {
      const id = randomUUID();
      await tx.insert(s.senderIdentities).values({
        id,
        businessId,
        channel,
        address: channel === 'email' ? businessEmail : businessPhone,
        label: spec.tradingName,
      });
      await record('sender.registered', id, { channel });
    }

    const callId = randomUUID();
    await tx.insert(s.calls).values({
      id: callId,
      businessId,
      providerCallId: `CAseed${businessId.replaceAll('-', '').slice(0, 26)}`,
      direction: 'inbound',
      status: 'no_answer',
      partyId: parties.customer,
      conversationId,
    });
    await record(
      'call.recorded',
      callId,
      { direction: 'inbound', status: 'no_answer' },
      { partyId: parties.customer, channel: 'call' },
    );

    // Finished, so it does not occupy the one open bridge a handyman may have.
    const bridgeCallId = randomUUID();
    await tx.insert(s.bridgeCalls).values({
      id: bridgeCallId,
      businessId,
      jobId,
      conversationId,
      customerPartyId: parties.customer,
      contractorPartyId: parties.contractor,
      direction: 'outbound',
      status: 'completed',
      parentCallSid: `CAbridge${businessId.replaceAll('-', '').slice(0, 24)}`,
      whisper: `${spec.tradingName} call. Test Customer, Fix the dripping kitchen tap. Connecting you now.`,
      assigneeTried: true,
      durationSeconds: 0,
      endedAt: new Date('2026-10-05T12:00:00Z'),
    });
    await record(
      'bridge.opened',
      bridgeCallId,
      { direction: 'outbound', status: 'completed' },
      { jobId, partyId: parties.customer, channel: 'call' },
    );

    // A pool number the job's customer and handyman reached each other through; the job has ended
    // and its grace run out, so the session is closed and the number is free to be given again.
    const maskedSessionId = randomUUID();
    await tx.insert(s.maskedSessions).values({
      id: maskedSessionId,
      businessId,
      jobId,
      poolNumber: phone(91),
      customerPartyId: parties.customer,
      contractorPartyId: parties.contractor,
      state: 'closed',
      openedAt: new Date('2026-10-01T09:00:00Z'),
      expiresAt: new Date('2026-10-05T12:00:00Z'),
      closedAt: new Date('2026-10-05T12:00:00Z'),
      closedReason: 'expired',
    });
    await record(
      'masking.session_opened',
      maskedSessionId,
      { jobId, customerPartyId: parties.customer, contractorPartyId: parties.contractor },
      { jobId },
    );
    await record('masking.session_closed', maskedSessionId, { reason: 'expired' }, { jobId });

    // The job's money as it stands once the job has run its course: invoiced, paid in two parts, and
    // the handyman's payout due. A registered business accounts on the standard basis (no scheme is
    // set), so the VAT inside each line is a sixth of it; an unregistered one charges none, though the
    // rate is on each line all the same. A tap repair is outside the Construction Industry Scheme.
    const vatRegistered = spec.vatNumber !== null;
    const entry = async (
      kind: LedgerEntryKind,
      occurredAt: Date,
      postings: Array<[LedgerAccount, PostingDirection, number, string?]>,
    ) => {
      const id = randomUUID();
      await tx.insert(s.ledgerEntries).values({
        id,
        businessId,
        kind,
        jobId,
        occurredAt,
        taxPoint: kind === 'customer_payment' ? occurredAt.toISOString().slice(0, 10) : null,
        recordedBy: SEED,
      });
      await record('ledger.entry_posted', id, { kind, postings: postings.length }, { jobId });
      for (const [account, direction, amountPence, partyId] of postings) {
        const postingId = randomUUID();
        await tx.insert(s.ledgerPostings).values({
          id: postingId,
          businessId,
          entryId: id,
          account,
          direction,
          amountPence,
          jobId,
          partyId: partyId ?? null,
        });
        await record(
          'ledger.posting_recorded',
          postingId,
          { entryId: id, account, direction, amountPence },
          { jobId },
        );
      }
      return id;
    };

    const lines: PricedLine[] = [
      {
        category: 'system_small_addition',
        kind: 'labour',
        grossPence: 8600,
        vatRate: 'standard',
        vatRateBps: 2000,
      },
      {
        category: 'system_small_addition',
        kind: 'materials',
        grossPence: 1500,
        vatRate: 'standard',
        vatRateBps: 2000,
      },
    ];
    const invoiceId = randomUUID();
    await tx.insert(s.invoices).values({
      id: invoiceId,
      businessId,
      jobId,
      customerPartyId: parties.customer,
      number: 1,
      lines,
      paymentOption: 'deposit_then_balance',
      totalGrossPence: 10100,
      vatPence: vatRegistered ? 1683 : 0,
      // All of the materials and 30% of the labour, to the pound.
      dueOnAcceptancePence: 4100,
      cisInScope: false,
      issuedAt: new Date('2026-10-05T10:00:00Z'),
    });
    await record(
      'invoice.issued',
      invoiceId,
      {
        jobId,
        paymentOption: 'deposit_then_balance',
        totalGrossPence: 10100,
        vatPence: vatRegistered ? 1683 : 0,
        dueOnAcceptancePence: 4100,
        cisInScope: false,
      },
      { jobId, partyId: parties.customer },
    );

    const payment = async (
      kind: 'deposit' | 'balance',
      amountPence: number,
      vatPence: number,
      receivedAt: Date,
    ) => {
      const id = randomUUID();
      const ledgerEntryId = await entry('customer_payment', receivedAt, [
        ['provider_clearing', 'debit', amountPence],
        ...(vatPence > 0
          ? [['vat_control', 'credit', vatPence] satisfies [LedgerAccount, PostingDirection, number]]
          : []),
        ['sales', 'credit', amountPence - vatPence],
      ]);
      const taxPoint = receivedAt.toISOString().slice(0, 10);
      await tx.insert(s.payments).values({
        id,
        businessId,
        invoiceId,
        jobId,
        kind,
        amountPence,
        taxPoint,
        vatPence,
        vatDuePence: vatPence,
        vatScheme: vatRegistered ? 'standard' : 'not_registered',
        provider: 'fake',
        providerReference: `seed-${kind}-${jobId}`,
        ledgerEntryId,
        receivedAt,
      });
      await record(
        'payment.received',
        id,
        { invoiceId, kind, amountPence, taxPoint, vatDuePence: vatPence },
        { jobId, partyId: parties.customer },
      );
    };
    await payment('deposit', 4100, vatRegistered ? 683 : 0, new Date('2026-10-05T10:05:00Z'));
    await payment('balance', 6000, vatRegistered ? 1000 : 0, new Date('2026-10-07T16:00:00Z'));
    await tx.update(s.invoices).set({ status: 'paid' }).where(eq(s.invoices.id, invoiceId));
    await record('invoice.paid', invoiceId, {}, { jobId, partyId: parties.customer });

    const taxProfile = async (
      partyId: string,
      values: Partial<typeof s.contractorTaxProfiles.$inferInsert>,
    ) => {
      const id = randomUUID();
      const row = {
        id,
        businessId,
        partyId,
        legalName: 'Test Handyman',
        address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        updatedBy: SEED,
        ...values,
      };
      await tx.insert(s.contractorTaxProfiles).values(row);
      await record(
        'contractor.tax_profile_set',
        id,
        {
          partyId,
          cisStatus: row.cisStatus ?? 'unverified',
          vatRegistered: row.vatRegistered ?? false,
        },
        { partyId },
      );
    };
    // Invented references: no taxpayer holds a reference of all zeros.
    await taxProfile(parties.contractor, {
      utr: '0000000000',
      cisStatus: 'registered_net',
      cisVerificationReference: 'V0000000000',
      cisVerifiedAt: new Date('2026-10-01T09:00:00Z'),
    });
    await taxProfile(parties.vatContractor, {
      legalName: 'Test Joiner',
      utr: '0000000001',
      cisStatus: 'registered_gross',
      cisVerificationReference: 'V0000000001',
      cisVerifiedAt: new Date('2026-10-01T09:00:00Z'),
      vatRegistered: true,
      vatNumber: 'GB000000000',
    });

    for (const partyId of [parties.contractor, parties.vatContractor]) {
      const id = randomUUID();
      await tx.insert(s.contractorAgreements).values({
        id,
        businessId,
        partyId,
        version: 1,
        clauses: ['statements', 'self_billing', 'substitute_or_helper'],
        acceptedAt: new Date('2026-10-01T09:00:00Z'),
        reviewDueOn: '2027-10-01',
      });
      await record(
        'contractor.agreement_accepted',
        id,
        { partyId, version: 1, clauses: ['statements', 'self_billing', 'substitute_or_helper'] },
        { partyId },
      );
    }

    const selfBillingAgreementId = randomUUID();
    await tx.insert(s.selfBillingAgreements).values({
      id: selfBillingAgreementId,
      businessId,
      partyId: parties.vatContractor,
      startsOn: '2026-10-01',
      reviewDueOn: '2027-10-01',
      agreedAt: new Date('2026-10-01T09:00:00Z'),
    });
    await record(
      'contractor.self_billing_agreed',
      selfBillingAgreementId,
      { partyId: parties.vatContractor, startsOn: '2026-10-01', reviewDueOn: '2027-10-01' },
      { partyId: parties.vatContractor },
    );

    const signedOffAt = new Date('2026-10-07T16:05:00Z');
    const payoutId = randomUUID();
    const dueEntryId = await entry('contractor_payout_due', signedOffAt, [
      ['subcontract_labour', 'debit', 5000],
      ['contractor_payable', 'credit', 5000, parties.contractor],
    ]);
    await tx.insert(s.payouts).values({
      id: payoutId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      statementNumber: 1,
      labourPence: 5000,
      materialsPence: 0,
      cisInScope: false,
      cisStatus: 'registered_net',
      cisDeductionBps: 2000,
      cisDeductionPence: 0,
      selfBilled: false,
      vatPence: 0,
      reverseCharge: false,
      reverseChargeVatPence: 0,
      netPence: 5000,
      vatRateBps: 2000,
      issuer: {
        tradingName: spec.tradingName,
        legalEntity: null,
        vatNumber: spec.vatNumber,
        cisEmployerReference: null,
      },
      subcontractor: {
        partyId: parties.contractor,
        legalName: 'Test Handyman',
        address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        utr: '0000000000',
        vatNumber: null,
        cisVerificationReference: 'V0000000000',
      },
      signedOffAt,
      dueEntryId,
    });
    await record(
      'payout.approved',
      payoutId,
      {
        jobId,
        contractorPartyId: parties.contractor,
        labourPence: 5000,
        materialsPence: 0,
        cisDeductionPence: 0,
        vatPence: 0,
        netPence: 5000,
      },
      { jobId, partyId: parties.contractor },
    );

    // HMRC's answers when each handyman was verified: the record no payout is approved without.
    // Invented numbers again; a verification number ending in letters is one HMRC could not match.
    const verification = async (
      partyId: string,
      utr: string,
      cisStatus: 'unverified' | 'registered_net' | 'registered_gross',
      verificationReference: string,
    ) => {
      const id = randomUUID();
      const rateBps = cisStatus === 'unverified' ? 3000 : cisStatus === 'registered_net' ? 2000 : 0;
      await tx.insert(s.cisVerifications).values({
        id,
        businessId,
        partyId,
        utr,
        cisStatus,
        rateBps,
        verificationReference,
        verifiedOn: '2026-10-01',
        source: 'hmrc_online',
        recordedBy: SEED,
      });
      await record(
        'contractor.cis_verified',
        id,
        { partyId, cisStatus, rateBps, verifiedOn: '2026-10-01', source: 'hmrc_online' },
        { partyId },
      );
    };
    await verification(parties.contractor, '0000000000', 'registered_net', 'V0000000000');
    await verification(parties.vatContractor, '0000000001', 'registered_gross', 'V0000000001');

    // The handyman as the bank knows him: a counterparty reference, never an account number.
    const recipientId = randomUUID();
    await tx.insert(s.payoutRecipients).values({
      id: recipientId,
      businessId,
      partyId: parties.contractor,
      provider: 'revolut',
      recipientReference: `cp_${spec.slug}_handyman`,
      setBy: SEED,
    });
    await record(
      'contractor.payout_recipient_set',
      recipientId,
      { partyId: parties.contractor, provider: 'revolut' },
      { partyId: parties.contractor },
    );

    // Last week's run: nothing was due, so nothing was sent, and the ledger agreed.
    const payoutRunId = randomUUID();
    await tx.insert(s.payoutRuns).values({
      id: payoutRunId,
      businessId,
      provider: 'revolut',
      weekEndingOn: '2026-10-04',
      startedAt: new Date('2026-10-02T06:00:00Z'),
      finishedAt: new Date('2026-10-02T06:00:01Z'),
      status: 'reconciled',
      startedBy: SEED,
    });
    await record('payout.run_started', payoutRunId, {
      provider: 'revolut',
      weekEndingOn: '2026-10-04',
      payouts: 0,
    });
    await record('payout.run_completed', payoutRunId, {
      status: 'reconciled',
      payoutsSent: 0,
      payoutsFailed: 0,
      sentPence: 0,
      postedPence: 0,
    });

    // The statement for the tax month that ended on 5 October, issued with nothing on it.
    const cisStatementId = randomUUID();
    const issuer = {
      tradingName: spec.tradingName,
      legalEntity: null,
      vatNumber: spec.vatNumber,
      cisEmployerReference: '000/XX00000',
    };
    await tx.insert(s.cisStatements).values({
      id: cisStatementId,
      version: 1,
      businessId,
      partyId: parties.contractor,
      taxMonthStartsOn: '2026-09-06',
      taxMonthEndsOn: '2026-10-05',
      dueOn: '2026-10-19',
      issuedAt: new Date('2026-10-09T06:00:00Z'),
      grossPence: 0,
      materialsPence: 0,
      deductedPence: 0,
      payablePence: 0,
      payments: 0,
      document: {
        document: 'cis_payment_deduction_statement',
        issuer,
        subcontractor: {
          partyId: parties.contractor,
          legalName: 'Test Handyman',
          address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
          utr: '0000000000',
          vatNumber: null,
          cisVerificationReference: 'V0000000000',
        },
        taxMonth: { startsOn: '2026-09-06', endsOn: '2026-10-05' },
        grossPence: 0,
        materialsPence: 0,
        liableToDeductionPence: 0,
        deductedPence: 0,
        payablePence: 0,
        deductionRatesBps: [],
        verificationReference: null,
        payments: [],
      },
      text: 'Payment and deduction statement: no payments under the scheme this month.',
    });
    await record(
      'cis.statement_issued',
      cisStatementId,
      {
        partyId: parties.contractor,
        version: 1,
        taxMonthStartsOn: '2026-09-06',
        dueOn: '2026-10-19',
        grossPence: 0,
        deductedPence: 0,
        payments: 0,
      },
      { partyId: parties.contractor },
    );

    const skuIds: Record<string, string> = {};
    for (const sku of FIXTURE_SKUS) {
      const id = randomUUID();
      await tx.insert(s.skus).values({ id, businessId, ...sku });
      await record('sku.added', id, { code: sku.code, kind: sku.kind, category: sku.category });
      skuIds[sku.code] = id;
    }
    // A Screwfix import run that found nothing new: the fixture catalogue is typed, not imported.
    const materialImportId = randomUUID();
    await tx.insert(s.materialImports).values({
      id: materialImportId,
      businessId,
      supplier: 'screwfix',
      source: 'apify',
      outcome: 'completed',
      startedAt: new Date('2026-10-05T03:00:00Z'),
      finishedAt: new Date('2026-10-05T03:04:00Z'),
      startedBy: SEED,
    });
    await record('material_import.recorded', materialImportId, {
      supplier: 'screwfix',
      source: 'apify',
      outcome: 'completed',
      added: 0,
      priced: 0,
      skipped: 0,
    });
    const sku = (code: string) => {
      const id = skuIds[code];
      if (!id) throw new Error(`the fixture catalogue has no ${code}`);
      return id;
    };

    // The seeded job's quote, as the engine would have drafted it: the tap from the catalogue, the
    // reseal priced by time inside its guardrails, 8% off the labour for two jobs in one visit.
    const quoteId = randomUUID();
    await tx.insert(s.quotes).values({ id: quoteId, businessId, jobId });
    await record('quote.opened', quoteId, { jobId }, { jobId });
    const quoteVersionId = randomUUID();
    await tx.insert(s.quoteVersions).values({
      id: quoteVersionId,
      businessId,
      quoteId,
      versionNo: 1,
      status: 'draft',
      scopeVersion: 1,
      createdBy: SEED,
      engineTotalPence: 15_700,
      labourPence: 15_000,
      batchDiscountPercent: 8,
      discountPence: 1_200,
      materialsPence: 1_900,
      totalPence: 15_700,
      depositPence: 6_000,
    });
    await record(
      'quote.version_drafted',
      quoteVersionId,
      { quoteId, versionNo: 1, totalPence: 15_700, depositPence: 6_000 },
      { jobId },
    );
    const vatRateBps = vatRegistered ? 2000 : 0;
    const quoteLine = async (
      position: number,
      line: Omit<typeof s.quoteLines.$inferInsert, 'businessId' | 'quoteVersionId' | 'position' | 'lineKey'>,
      material: { code: string; unitCostPence: number },
    ) => {
      const id = randomUUID();
      await tx.insert(s.quoteLines).values({
        ...line,
        id,
        businessId,
        quoteVersionId,
        position,
        lineKey: `line_${position + 1}`,
      });
      await record(
        'quote.line_priced',
        id,
        {
          quoteVersionId,
          position,
          category: line.category,
          minutes: line.minutes,
          labourPence: line.labourPence,
          materialsPence: line.materialsPence ?? 0,
          floorPence: line.floorPence ?? null,
          ceilingPence: line.ceilingPence ?? null,
          vatRateBps: line.vatRateBps,
        },
        { jobId },
      );
      const materialId = randomUUID();
      await tx.insert(s.quoteLineMaterials).values({
        id: materialId,
        businessId,
        quoteLineId: id,
        skuId: sku(material.code),
        quantity: 1,
        unitCostPence: material.unitCostPence,
      });
      await record(
        'quote.line_material_priced',
        materialId,
        {
          source: 'price_list',
          quoteLineId: id,
          skuId: sku(material.code),
          quantity: 1,
          unitCostPence: material.unitCostPence,
        },
        { jobId },
      );
      // A part the price list does not hold, which the customer supplies: on the line, charged at nothing.
      const allowanceId = randomUUID();
      await tx.insert(s.quoteLineMaterials).values({
        id: allowanceId,
        businessId,
        quoteLineId: id,
        source: 'allowance',
        name: 'Fixings to suit the wall',
        customerSupplies: true,
        quantity: 1,
        unitCostPence: 0,
      });
      await record(
        'quote.line_material_priced',
        allowanceId,
        { source: 'allowance', quoteLineId: id, quantity: 1, unitCostPence: 0, customerSupplies: true },
        { jobId },
      );
      return id;
    };
    const quoteLineIds: [string, string] = [
      await quoteLine(
        0,
        {
          description: 'Replace the tap cartridge',
          category: 'plumbing_minor',
          priceBasis: 'catalogue',
          skuId: sku('TAP-CARTRIDGE-01'),
          minutes: 45,
          aiMinutes: 45,
          timeSource: 'catalogue',
          referencePence: 6_000,
          suggestedPence: 8_500,
          labourPence: 8_500,
          materialsCostPence: 899,
          materialsPence: 1_100,
          // Its share of the £12 batch discount: the lines add up to the total.
          adjustmentPence: -700,
          vatRateBps,
        },
        { code: 'MAT-TAP-CART-35', unitCostPence: 899 },
      ),
      await quoteLine(
        1,
        {
          description: 'Reseal round the sink',
          category: 'silicone_sealant',
          priceBasis: 'model',
          minutes: 45,
          aiMinutes: 45,
          minutesLow: 35,
          minutesHigh: 60,
          timeSource: 'model',
          confidence: 'medium',
          referencePence: 5_500,
          suggestedPence: 6_500,
          aiLabourPence: 6_500,
          labourPence: 6_500,
          floorPence: 5_500,
          ceilingPence: 16_500,
          materialsCostPence: 649,
          materialsPence: 800,
          adjustmentPence: -500,
          vatRateBps,
        },
        { code: 'MAT-SILICONE-WHT', unitCostPence: 649 },
      ),
    ];

    // The quote's link, opened once; and the book-and-pay that took the job's deposit and its date.
    const quoteLinkId = randomUUID();
    const quoteLinkToken = `seed${businessId.replaceAll('-', '')}`;
    await tx
      .insert(s.quoteLinks)
      .values({ id: quoteLinkId, businessId, quoteId, token: quoteLinkToken, createdBy: SEED });
    await record('quote.link_created', quoteLinkId, { quoteId }, { jobId });

    const quotePriceLockId = randomUUID();
    const priceOpenedAt = new Date('2026-10-05T09:50:00Z');
    const lockedUntil = new Date('2026-10-07T09:50:00Z');
    await tx
      .insert(s.quotePriceLocks)
      .values({ id: quotePriceLockId, businessId, quoteVersionId, openedAt: priceOpenedAt, lockedUntil });
    await record(
      'quote.price_locked',
      quotePriceLockId,
      { quoteVersionId, lockedUntil: lockedUntil.toISOString() },
      { jobId },
    );

    const bookingId = randomUUID();
    const offeredAt = new Date('2026-10-05T09:00:00Z');
    const offerId = randomUUID();
    await tx.insert(s.offers).values({
      id: offerId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      rank: 1,
      reasons: { skills: ['plumbing'], distanceMiles: 3 },
      offeredAt,
      // Thirty minutes to answer: the captain's decision Q1 of 5 Oct 2026.
      expiresAt: new Date(offeredAt.getTime() + 30 * 60_000),
    });
    await record('offer.made', offerId, { jobId, contractorPartyId: parties.contractor, rank: 1 }, { jobId });
    await tx
      .update(s.offers)
      .set({ response: 'accepted', respondedAt: new Date(offeredAt.getTime() + 5 * 60_000) })
      .where(eq(s.offers.id, offerId));
    await record(
      'offer.responded',
      offerId,
      { response: 'accepted' },
      { jobId, partyId: parties.contractor },
    );

    const assignmentId = randomUUID();
    await tx.insert(s.assignments).values({
      id: assignmentId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      offerId,
      role: 'lead',
    });
    await record(
      'assignment.made',
      assignmentId,
      { jobId, contractorPartyId: parties.contractor, role: 'lead' },
      { jobId },
    );
    const agreedPayId = randomUUID();
    await tx.insert(s.agreedPay).values({
      id: agreedPayId,
      businessId,
      assignmentId,
      jobId,
      contractorPartyId: parties.contractor,
      quoteVersionId,
      labourPence: 6_600,
      routeBandPence: 0,
      giftPence: 0,
      basis: 'assigned',
      revision: 1,
      payRule: 'tiers',
      payRuleVersion: 1,
      agreedAt: new Date('2026-10-05T09:00:00Z'),
    });
    await record(
      'pay.agreed',
      agreedPayId,
      {
        jobId,
        assignmentId,
        contractorPartyId: parties.contractor,
        quoteVersionId,
        basis: 'assigned',
        payRule: 'tiers',
        labourPence: 6_600,
        routeBandPence: 0,
        giftPence: 0,
        changePence: 6_600,
      },
      { jobId },
    );

    const heldAt = new Date('2026-10-05T10:00:00Z');
    const paidAt = new Date('2026-10-05T10:05:00Z');
    await tx.insert(s.bookings).values({
      id: bookingId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      status: 'held',
      slot: 'am',
      days: ['2026-10-07'],
      firstDay: '2026-10-07',
      lastDay: '2026-10-07',
      minutes: 90,
      heldBy: SEED,
      heldAt,
      holdExpiresAt: new Date(heldAt.getTime() + 20 * 60_000),
    });
    await record(
      'booking.held',
      bookingId,
      {
        contractorPartyId: parties.contractor,
        day: '2026-10-07',
        slot: 'am',
        days: 1,
        holdExpiresAt: new Date(heldAt.getTime() + 20 * 60_000).toISOString(),
      },
      { jobId },
    );
    await tx
      .update(s.bookings)
      .set({ status: 'confirmed', confirmedAt: paidAt })
      .where(eq(s.bookings.id, bookingId));
    await record(
      'booking.confirmed',
      bookingId,
      { contractorPartyId: parties.contractor, day: '2026-10-07', slot: 'am', days: 1 },
      { jobId },
    );

    // The job's parts, listed for the lead and day that hold it: one Screwfix branch, one line.
    const branchId = randomUUID();
    await tx.insert(s.merchantBranches).values({
      id: branchId,
      businessId,
      merchant: 'screwfix',
      name: 'Test Trade Counter',
      postcode: 'NG1 1AA',
      latitude: 52.9548,
      longitude: -1.1581,
      opensAt: '07:00',
    });
    await record('merchant_branch.added', branchId, { merchant: 'screwfix' });
    const supplierOrderId = randomUUID();
    await tx.insert(s.supplierOrders).values({
      id: supplierOrderId,
      businessId,
      jobId,
      assignmentId,
      quoteVersionId,
      merchant: 'screwfix',
      branchId,
      day: '2026-10-07',
    });
    await record(
      'supplier_order.prepared',
      supplierOrderId,
      { merchant: 'screwfix', quoteVersionId, branchId, lines: 1, costPence: 899, allowancePence: 899 },
      { jobId },
    );
    const supplierOrderLineId = randomUUID();
    await tx.insert(s.supplierOrderLines).values({
      id: supplierOrderLineId,
      businessId,
      orderId: supplierOrderId,
      skuId: sku('MAT-TAP-CART-35'),
      name: 'Tap cartridge 35mm',
      supplierItemNumber: '0000001',
      quantity: 1,
      unitCostPence: 899,
      allowancePence: 899,
    });
    await record(
      'supplier_order.line_added',
      supplierOrderLineId,
      { orderId: supplierOrderId, quantity: 1, unitCostPence: 899 },
      { jobId },
    );

    const [depositPayment] = await tx
      .select({ id: s.payments.id })
      .from(s.payments)
      .where(eq(s.payments.providerReference, `seed-deposit-${jobId}`));
    if (!depositPayment) throw new Error('the seed has no deposit payment');
    const checkoutId = randomUUID();
    await tx.insert(s.checkouts).values({
      id: checkoutId,
      businessId,
      jobId,
      quoteVersionId,
      bookingId,
      paymentOption: 'deposit_then_balance',
      lines,
      terms: { depositMaterialsBps: 10_000, depositLabourBps: 3000, payInFullDiscountBps: 300 },
      amountPence: 4100,
      expiresAt: lockedUntil,
      status: 'paid',
      provider: 'fake',
      providerReference: `seed-deposit-${jobId}`,
      payUrl: `https://pay.example.invalid/seed-deposit-${jobId}`,
      invoiceId,
      paymentId: depositPayment.id,
      paidAt,
      createdAt: heldAt,
    });
    await record(
      'checkout.opened',
      checkoutId,
      { quoteVersionId, bookingId, paymentOption: 'deposit_then_balance', amountPence: 4100 },
      { jobId },
    );

    // Customer picks: the seeded job as a claim of a paid job, held by the seeded handyman, and an
    // earlier offer of his on it that lapsed with its held day freed, so both tables have a row.
    const claimId = randomUUID();
    await tx.insert(s.jobClaims).values({
      id: claimId,
      businessId,
      jobId,
      status: 'claimed',
      day: '2026-10-07',
      slot: 'am',
      minutes: 90,
      checkoutId,
      openedAt: paidAt,
      contractorPartyId: parties.contractor,
      claimedAt: paidAt,
      bookingId,
    });
    await record('job_claim.opened', claimId, { jobId, urgent: false, status: 'open' }, { jobId });
    await record(
      'job_claim.changed',
      claimId,
      { status: 'claimed', contractorPartyId: parties.contractor, bookingId, barsUntil: null },
      { jobId },
    );
    // The seeded handyman was alerted to that paid job when it went up to claim.
    const picksAlertId = randomUUID();
    await tx.insert(s.picksAlerts).values({
      id: picksAlertId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      kind: 'claimable',
      subjectId: claimId,
      day: '2026-10-05',
      createdAt: paidAt,
    });
    await record(
      'picks_alert.chosen',
      picksAlertId,
      { jobId, contractorPartyId: parties.contractor, kind: 'claimable', subjectId: claimId },
      { jobId },
    );
    // A text intake first failed on and then took in from the queue: its content is gone.
    const receiptId = randomUUID();
    await tx.insert(s.inboundReceipts).values({
      id: receiptId,
      businessId,
      channel: 'sms',
      providerMessageId: `SM${receiptId.replaceAll('-', '')}`,
      recipient: businessPhone,
      status: 'recorded',
      failure: 'DatabaseError',
      receivedAt: paidAt,
      settledAt: paidAt,
      redactedAt: paidAt,
    });
    await record('inbound_receipt.kept', receiptId, { channel: 'sms' });
    await record('inbound_receipt.settled', receiptId, { status: 'recorded' });
    // Mail kept from a staff address, read.
    const emailLogId = randomUUID();
    await tx.insert(s.emailLog).values({
      id: emailLogId,
      businessId,
      providerEmailId: `seed-email-${emailLogId}`,
      fromAddress: 'someone@example.invalid',
      toAddresses: ['maintenance@handyservices.app'],
      subject: 'Seed email',
      bodyText: 'Seed words.',
      receivedAt: paidAt,
      source: 'webhook',
      readAt: paidAt,
    });
    await record('email_log.kept', emailLogId, { source: 'webhook', unverified: false });
    await record('email_log.read', emailLogId, {});
    // One answer, from the VAT-registered handyman, who holds no profile: the seeded handyman
    // with his ticks stays unanswered, so tests that quote to him still match him on those.
    const abilityId = randomUUID();
    await tx.insert(s.handymanAbilities).values({
      id: abilityId,
      businessId,
      partyId: parties.vatContractor,
      subcategory: 'hang_pictures',
      answer: 'yes',
      answeredBy: 'handyman',
    });
    await record(
      'handyman.ability_answered',
      abilityId,
      { partyId: parties.vatContractor, subcategory: 'hang_pictures', answer: 'yes', by: 'handyman' },
      { partyId: parties.vatContractor },
    );
    // A team day's partner part, counted against the partner while the lead's booking stands.
    const jobPartId = randomUUID();
    await tx.insert(s.jobParts).values({
      id: jobPartId,
      businessId,
      jobId,
      bookingId,
      leadPartyId: parties.contractor,
      partnerPartyId: parties.vatContractor,
      day: '2026-10-07',
      slot: 'am',
      minutes: 60,
      lineIds: [randomUUID()],
    });
    await record(
      'job.part_placed',
      jobPartId,
      {
        leadPartyId: parties.contractor,
        partnerPartyId: parties.vatContractor,
        day: '2026-10-07',
        slot: 'am',
        minutes: 60,
        lines: 1,
      },
      { partyId: parties.vatContractor },
    );
    const growthDraftId = randomUUID();
    const growthDraftAt = new Date('2026-10-05T07:00:00Z');
    await tx.insert(s.growthDrafts).values({
      id: growthDraftId,
      businessId,
      kind: 'offer',
      fields: {
        name: 'Spring tidy-up',
        pageWords: 'A small job on us when you book a bigger one this spring.',
        whatsappWords: 'Hi, I would like the spring tidy-up offer',
        startDay: '2026-10-12',
        endDay: '2026-10-25',
      },
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_offer',
            label: 'Paid jobs from last autumn offer',
            value: 1,
            jobIds: [jobId],
          },
        ],
      },
      createdAt: growthDraftAt,
      lapsesAt: new Date(growthDraftAt.getTime() + 14 * 86_400_000),
    });
    await record('growth_draft.saved', growthDraftId, { kind: 'offer' });
    // A page the founder approved and then took down, so the table has a row and nothing is served.
    const pageDraftId = randomUUID();
    const pageRecordId = randomUUID();
    const pageFields = {
      pageKind: 'trade_city',
      trade: 'guttering',
      city: 'Nottingham',
      suburb: null,
      title: 'Gutter clearing in Nottingham',
      metaDescription: 'Gutters cleared and checked by a vetted local handyman, with {guarantee}.',
      intro: 'Blocked gutters spill water down your walls, so we clear and check them.',
      benefits: ['Cleared by hand', 'Photos before and after', 'Covered by {guarantee}'],
      sections: [
        { heading: 'What a visit covers', body: 'We clear the run, flush the outlets and check the joints.' },
      ],
      faq: [
        { q: 'Do you bring ladders?', a: 'Yes, and we use them safely.' },
        { q: 'Do you clear the downpipes?', a: 'Yes, we flush each one.' },
        { q: 'Who does the work?', a: 'A vetted handyman from {brand}.' },
      ],
    };
    await tx.insert(s.growthDrafts).values({
      id: pageDraftId,
      businessId,
      kind: 'page',
      fields: pageFields,
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_page',
            label: 'Paid jobs from the gutter page',
            value: 1,
            jobIds: [jobId],
          },
        ],
      },
      state: 'approved',
      decidedBy: `party:${parties.owner}`,
      decidedAt: growthDraftAt,
      createdAt: growthDraftAt,
      lapsesAt: new Date(growthDraftAt.getTime() + 14 * 86_400_000),
    });
    await record('growth_draft.saved', pageDraftId, { kind: 'page' });
    await tx.insert(s.pageRecords).values({
      id: pageRecordId,
      businessId,
      growthDraftId: pageDraftId,
      path: '/nottingham/gutter-cleaning',
      fields: pageFields,
      state: 'unpublished',
      publishedBy: `party:${parties.owner}`,
      unpublishedBy: `party:${parties.owner}`,
      unpublishedAt: growthDraftAt,
      createdAt: growthDraftAt,
    });
    await record('page_record.published', pageRecordId, { growthDraftId: pageDraftId, state: 'published' });
    await record('page_record.unpublished', pageRecordId, { reason: 'unpublished' });
    const searchReadId = randomUUID();
    await tx.insert(s.searchConsoleReads).values({
      id: searchReadId,
      businessId,
      runOn: '2026-10-05',
      windowStart: '2026-09-04',
      windowEnd: '2026-10-01',
      state: 'read',
      figures: [{ page: 'home', query: 'handyman near me', clicks: 4, impressions: 120, position: 8.3 }],
      createdAt: growthDraftAt,
    });
    await record('search_console.read', searchReadId, { state: 'read', rows: 1 });
    const mapsRunId = randomUUID();
    await tx.insert(s.mapsRankRuns).values({
      id: mapsRunId,
      businessId,
      runOn: '2026-10-05',
      state: 'read',
      searches: 150,
      rivals: [
        {
          search: 'handyman near me',
          top: [
            { placeId: 'ChIJ-seed-first-place', name: 'Example Home Repairs', rating: 4.9, reviewCount: 212 },
            { placeId: 'ChIJ-seed-second-place', name: 'Sample Odd Jobs Co', rating: 4.7, reviewCount: 96 },
            {
              placeId: 'ChIJ-seed-third-place',
              name: 'Demo Handyman Services',
              rating: 4.5,
              reviewCount: 41,
            },
          ],
          own: { rank: 6, rating: 4.8, reviewCount: 27 },
        },
      ],
      createdAt: growthDraftAt,
    });
    await record('maps_rank.run', mapsRunId, { state: 'read', searches: 150, points: 1 });
    const mapsPointId = randomUUID();
    await tx.insert(s.mapsRankPoints).values({
      id: mapsPointId,
      businessId,
      runId: mapsRunId,
      search: 'handyman near me',
      gridRow: 2,
      gridCol: 2,
      rank: 6,
      resultCount: 20,
      firstPlaceId: 'ChIJ-seed-first-place',
      createdAt: growthDraftAt,
    });
    await record('maps_rank.point', mapsPointId, { rank: 6 });
    const indexedPageId = randomUUID();
    await tx.insert(s.pageIndexingReads).values({
      id: indexedPageId,
      businessId,
      runOn: '2026-10-05',
      host: 'site',
      path: '/',
      inGoogle: true,
      coverageState: 'Submitted and indexed',
      createdAt: growthDraftAt,
    });
    await record('page_indexing.inspected', indexedPageId, { host: 'site', inGoogle: true });
    const indexedWeekId = randomUUID();
    await tx.insert(s.pageIndexingWeeks).values({
      id: indexedWeekId,
      businessId,
      runOn: '2026-10-05',
      news: { listed: 1, inGoogle: 1, pages: [] },
      shownAt: growthDraftAt,
      createdAt: growthDraftAt,
    });
    await record('page_indexing.kept', indexedWeekId, { listed: 1, inGoogle: 1 });
    const tregCallId = randomUUID();
    await tx.insert(s.tregCalls).values({
      id: tregCallId,
      businessId,
      job: 'growth.maps_rank',
      runOn: '2026-10-05',
      tool: 'dataforseo.serp.google.maps',
      idempotencyKey: 'growth.maps_rank:2026-10-05:task_post:0',
      outcome: 'ok',
      status: 200,
      chargeMicro: 90_000,
      callId: 'call-seed-0001',
      createdAt: growthDraftAt,
    });
    await record('treg.call', tregCallId, {
      tool: 'dataforseo.serp.google.maps',
      outcome: 'ok',
      chargeMicro: 90_000,
    });
    const googleReviewId = randomUUID();
    await tx.insert(s.googleReviews).values({
      id: googleReviewId,
      businessId,
      reviewKey: 'seed-review-0001',
      stars: 2,
      reviewedOn: '2026-10-03',
      reviewerName: 'Sam Example',
      words: 'The job ran late and nobody rang to say so.',
      state: 'declined',
      reply: 'Hi Sam, thank you for telling us about this, and we are sorry it did not go as it should have.',
      closedAt: growthDraftAt,
      createdAt: growthDraftAt,
    });
    await record('google_review.kept', googleReviewId, { state: 'with_seat', stars: 2 });
    await record('google_review.moved', googleReviewId, { state: 'declined' });
    const offerHoldId = randomUUID();
    const pickOfferedAt = new Date('2026-10-03T10:00:00Z');
    await tx.insert(s.bookings).values({
      id: offerHoldId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      status: 'released',
      slot: 'am',
      days: ['2026-10-06'],
      firstDay: '2026-10-06',
      lastDay: '2026-10-06',
      minutes: 90,
      heldBy: SEED,
      heldAt: pickOfferedAt,
      holdExpiresAt: new Date(pickOfferedAt.getTime() + 24 * 3_600_000),
      offerHold: true,
      releasedAt: new Date(pickOfferedAt.getTime() + 24 * 3_600_000),
      releasedReason: 'offer_lapsed',
    });
    await record(
      'booking.held',
      offerHoldId,
      {
        contractorPartyId: parties.contractor,
        day: '2026-10-06',
        slot: 'am',
        days: 1,
        holdExpiresAt: new Date(pickOfferedAt.getTime() + 24 * 3_600_000).toISOString(),
      },
      { jobId },
    );
    await record('booking.released', offerHoldId, { reason: 'offer_lapsed' }, { jobId });
    const jobOfferId = randomUUID();
    await tx.insert(s.jobOffers).values({
      id: jobOfferId,
      businessId,
      jobId,
      contractorPartyId: parties.contractor,
      quoteVersionId,
      bookingId: offerHoldId,
      pricePence: 15_000,
      payPence: 9_000,
      handyPricePence: 15_700,
      day: '2026-10-06',
      slot: 'am',
      extra: 'Bleed the radiators',
      status: 'lapsed',
      outcome: 'lapsed',
      madeAt: pickOfferedAt,
      expiresAt: new Date(pickOfferedAt.getTime() + 24 * 3_600_000),
      closedAt: new Date(pickOfferedAt.getTime() + 24 * 3_600_000),
    });
    await record(
      'job_offer.made',
      jobOfferId,
      { jobId, contractorPartyId: parties.contractor, quoteVersionId, bookingId: offerHoldId },
      { jobId },
    );
    await record('job_offer.closed', jobOfferId, { outcome: 'lapsed', wonByOfferId: null }, { jobId });

    // An earlier time offered on that claim which the customer let lapse, its hold freed.
    const gapOfferId = randomUUID();
    const gapExpiresAt = new Date(pickOfferedAt.getTime() + 2 * 3_600_000);
    await tx.insert(s.gapOffers).values({
      id: gapOfferId,
      businessId,
      jobId,
      claimId,
      contractorPartyId: parties.contractor,
      holdBookingId: offerHoldId,
      day: '2026-10-06',
      slot: 'am',
      askedDay: '2026-10-03',
      askedAt: pickOfferedAt,
      expiresAt: gapExpiresAt,
      status: 'lapsed',
      closedAt: gapExpiresAt,
    });
    await record(
      'gap_offer.asked',
      gapOfferId,
      {
        jobId,
        claimId,
        contractorPartyId: parties.contractor,
        day: '2026-10-06',
        slot: 'am',
        expiresAt: gapExpiresAt.toISOString(),
      },
      { jobId },
    );
    await record('gap_offer.closed', gapOfferId, { jobId, status: 'lapsed' }, { jobId });

    // A finished sign-off and a declined extra, so both tables have a row. The seed job stays in
    // scoping: these rows are not its live progress.
    const completionId = randomUUID();
    await tx.insert(s.jobCompletions).values({
      id: completionId,
      businessId,
      jobId,
      verdict: 'happy',
      nothingToReport: true,
      completedBy: SEED,
      completedAt: paidAt,
    });
    await record('job.completed', completionId, { jobId, signOff: 'happy' }, { jobId });

    const extraWorkId = randomUUID();
    await tx.insert(s.extraWork).values({
      id: extraWorkId,
      businessId,
      jobId,
      quoteVersionId,
      status: 'declined',
      lineKey: 'seed-extra',
      minutes: 15,
      bookedMinutes: 90,
    });
    await record('extra.work_declined', extraWorkId, { quoteVersionId }, { jobId });

    const siteQuoteId = randomUUID();
    await tx.insert(s.siteQuotes).values({
      id: siteQuoteId,
      businessId,
      jobId,
      fromJobId: jobId,
      byPartyId: parties.contractor,
      description: 'Seed site note',
    });
    await record('site_quote.briefed', siteQuoteId, { jobId }, { jobId });

    // A calibration row, not a change to the standing quote: the reseal line stays at 45 minutes.
    const adjustmentId = randomUUID();
    await tx.insert(s.estimateAdjustments).values({
      id: adjustmentId,
      businessId,
      jobId,
      quoteVersionId,
      lineKey: 'line_2',
      category: 'silicone_sealant',
      aiMinutes: 45,
      minutes: 60,
      stepMinutes: 15,
    });
    await record(
      'quote.estimate_adjusted',
      adjustmentId,
      {
        jobId,
        quoteVersionId,
        lineKey: 'line_2',
        category: 'silicone_sealant',
        aiMinutes: 45,
        minutes: 60,
        stepMinutes: 15,
      },
      { jobId },
    );

    return {
      skuIds,
      supplierOrderId,
      merchantBranchId: branchId,
      quoteLinkId,
      quoteLinkToken,
      quotePriceLockId,
      bookingId,
      checkoutId,
      quoteId,
      quoteVersionId,
      quoteLineIds,
      businessPhone,
      businessEmail,
      customerPhone,
      customerEmail,
      callId,
      bridgeCallId,
      businessId,
      slug: spec.slug,
      parties,
      contractorPhone: SHARED_CONTRACTOR_PHONE,
      operatorLogin,
      customerPhoneIdentifierId,
      propertyId,
      objectiveId,
      jobId,
      taskIds,
      offerId,
      assignmentId,
      contractorProfileId,
      availabilityPatternId,
      availabilityExceptionId,
      blockedDateId,
      conversationId,
      caseFileId,
      inboundTurnId,
      outboundTurnId,
      consentId,
      documentId,
      settingId,
      stateConfigId,
      invoiceId,
      payoutId,
    };
  });
}

/**
 * Seed the two businesses: the first trading name, and a second that exists only so nothing is
 * single-business by accident. Every row is written the way a command writes one, with its event.
 */
export async function seedTestBusinesses(db: Database): Promise<SeededBusinesses> {
  refuseProductionHost('the test seed');
  const first = await seedBusiness(db, {
    slug: 'handy-services',
    tradingName: 'Handy Services',
    isTest: false,
    // The working assumption: registered from 1 Oct 2026, so its quote lines carry the standard rate.
    // An invented number: no business holds one of all zeros and a nine.
    vatNumber: 'GB000000009',
    phoneBlock: 2,
  });
  const second = await seedBusiness(db, {
    slug: 'second-test-business',
    tradingName: 'Second Test Business',
    isTest: true,
    vatNumber: null,
    phoneBlock: 3,
  });
  return { first, second };
}

/**
 * Puts one material on a line of a seeded quote and records it as the engine does. For tests that need
 * a quote's parts to differ from the seed's: the price writer's own code cannot be reached from the
 * packages that read parts.
 */
export async function addSeedQuoteMaterial(
  scope: BusinessScope,
  input: {
    quoteLineId: string;
    jobId: string;
    skuId?: string;
    name?: string;
    quantity: number;
    unitCostPence: number;
    customerSupplies?: boolean;
  },
): Promise<void> {
  const id = randomUUID();
  const priced = input.skuId !== undefined;
  await scope.tx.insert(s.quoteLineMaterials).values({
    id,
    businessId: scope.businessId,
    quoteLineId: input.quoteLineId,
    source: priced ? 'price_list' : 'allowance',
    skuId: input.skuId ?? null,
    name: priced ? null : (input.name ?? 'Part'),
    customerSupplies: priced ? (input.customerSupplies ?? false) : false,
    quantity: input.quantity,
    unitCostPence: input.unitCostPence,
  });
  await appendEvent(scope, {
    type: 'quote.line_material_priced',
    actor: 'system:test-seed',
    subjectId: id,
    payload: {
      source: priced ? 'price_list' : 'allowance',
      quoteLineId: input.quoteLineId,
      ...(priced ? { skuId: input.skuId } : {}),
      quantity: input.quantity,
      unitCostPence: input.unitCostPence,
      ...(priced && input.customerSupplies ? { customerSupplies: true } : {}),
    } as never,
    idempotencyKey: `test-seed:material:${id}`,
    jobId: input.jobId,
  });
}
