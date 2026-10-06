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
  systemActor,
  type EventPayload,
  type EventType,
  type LedgerAccount,
  type LedgerEntryKind,
  type NewEvent,
  type PostingDirection,
  type PricedLine,
} from '@handy-os/contracts';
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
  invoiceId: string;
  payoutId: string;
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
      updatedBy: SEED,
    });
    await record(
      'contractor.profile_set',
      contractorProfileId,
      { partyId: parties.contractor },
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

    // The job's money as it stands once the job has run its course: invoiced, paid in two parts, and
    // the handyman's payout due. The business is not VAT registered, so no VAT is charged; the rate is
    // on each line all the same. A tap repair is outside the Construction Industry Scheme.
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
      vatPence: 0,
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
        vatPence: 0,
        dueOnAcceptancePence: 4100,
        cisInScope: false,
      },
      { jobId, partyId: parties.customer },
    );

    const payment = async (kind: 'deposit' | 'balance', amountPence: number, receivedAt: Date) => {
      const id = randomUUID();
      const ledgerEntryId = await entry('customer_payment', receivedAt, [
        ['provider_clearing', 'debit', amountPence],
        ['sales', 'credit', amountPence],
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
        vatPence: 0,
        vatDuePence: 0,
        vatScheme: 'not_registered',
        provider: 'fake',
        providerReference: `seed-${kind}-${jobId}`,
        ledgerEntryId,
        receivedAt,
      });
      await record(
        'payment.received',
        id,
        { invoiceId, kind, amountPence, taxPoint, vatDuePence: 0 },
        { jobId, partyId: parties.customer },
      );
    };
    await payment('deposit', 4100, new Date('2026-10-05T10:05:00Z'));
    await payment('balance', 6000, new Date('2026-10-07T16:00:00Z'));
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
        vatNumber: null,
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
      contractorProfileId,
      availabilityPatternId,
      availabilityExceptionId,
      blockedDateId,
      conversationId,
      inboundTurnId,
      outboundTurnId,
      consentId,
      documentId,
      settingId,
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
