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
import { systemActor, type EventPayload, type EventType, type NewEvent } from '@handy-os/contracts';
import { eq } from 'drizzle-orm';
import { withBusiness, type Database } from './client';
import { appendEvent } from './events';
import * as s from './schema';

const SEED = systemActor('seed');

export interface SeededBusiness {
  businessId: string;
  slug: string;
  parties: {
    owner: string;
    admin: string;
    operator: string;
    contractor: string;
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
  conversationId: string;
  inboundTurnId: string;
  outboundTurnId: string;
  consentId: string;
  documentId: string;
  settingId: string;
  /** The business's own number, which it sends WhatsApp and SMS from and is rung on. */
  businessPhone: string;
  /** The business's own mailbox. */
  businessEmail: string;
  customerPhone: string;
  customerEmail: string;
  callId: string;
}

export interface SeededBusinesses {
  first: SeededBusiness;
  second: SeededBusiness;
}

interface Spec {
  slug: string;
  tradingName: string;
  isTest: boolean;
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

    const task = async (title: string) => {
      const id = randomUUID();
      await tx.insert(s.tasks).values({
        id,
        businessId,
        jobId,
        title,
        trade: 'plumbing',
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
      });
      await record(
        'turn.recorded',
        id,
        { conversationId, direction, channel: 'whatsapp' },
        { jobId, channel: 'whatsapp' },
      );
      return id;
    };
    const inboundTurnId = await turn('inbound', 'Hi, my kitchen tap is dripping. Can you take a look?');
    const outboundTurnId = await turn(
      'outbound',
      'Thanks for getting in touch. Is it dripping from the spout or the base?',
    );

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

    const settingId = randomUUID();
    await tx.insert(s.settings).values({
      id: settingId,
      businessId,
      key: 'matching.offer_timeout_minutes',
      value: 30,
      changedBy: SEED,
    });
    await record('setting.changed', settingId, { key: 'matching.offer_timeout_minutes' });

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

    return {
      businessPhone,
      businessEmail,
      customerPhone,
      customerEmail,
      callId,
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
      conversationId,
      inboundTurnId,
      outboundTurnId,
      consentId,
      documentId,
      settingId,
    };
  });
}

/**
 * Seed the two businesses: the first trading name, and a second that exists only so nothing is
 * single-business by accident. Every row is written the way a command writes one, with its event.
 */
export async function seedTestBusinesses(db: Database): Promise<SeededBusinesses> {
  const first = await seedBusiness(db, {
    slug: 'handy-services',
    tradingName: 'Handy Services',
    isTest: false,
    phoneBlock: 2,
  });
  const second = await seedBusiness(db, {
    slug: 'second-test-business',
    tradingName: 'Second Test Business',
    isTest: true,
    phoneBlock: 3,
  });
  return { first, second };
}
