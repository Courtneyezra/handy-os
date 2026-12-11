/**
 * A customer with a history, for the erasure and retention tests and the journey door. Everyone here
 * is invented: the number is in Ofcom's drama range, the email address is under `.invalid`, and the
 * photo is four bytes. Nothing here is for production.
 */
import { randomUUID } from 'node:crypto';
import {
  refuseProductionHost,
  systemActor,
  type EventPayload,
  type EventType,
  type JobStage,
  type NewEvent,
} from '@handy-os/contracts';
import { appendEvent, schema as s, withBusiness, type Database } from '@handy-os/db';

const SEEDER = systemActor('compliance_test');

/** Where the history's files are kept. The memory object store (@handy-os/money) is one. */
export interface FileKeeper {
  put(storageKey: string, bytes: Uint8Array, contentType: string): Promise<void>;
}

export interface CustomerHistoryInput {
  name: string;
  /** E.164, in the drama range. */
  phone: string;
  email: string;
  street: string;
  postcode: string;
  /** When it all happened. */
  at: Date;
  jobStage?: JobStage;
  files: FileKeeper;
  /** The customer's first message, the reply, and what they said on the call. Invented defaults otherwise. */
  said?: string;
  reply?: string;
  transcript?: string;
}

export interface CustomerHistory {
  partyId: string;
  identifierIds: string[];
  propertyId: string;
  jobId: string;
  conversationId: string;
  caseFileId: string;
  /** Inbound and outbound messages, then the call's turn with its transcript. */
  turnIds: string[];
  callTurnId: string;
  bridgeCallId: string;
  exceptionId: string;
  /** An agent decision on the case, whose rationale names them. */
  decisionId: string;
  documents: {
    photo: { id: string; storageKey: string };
    recording: { id: string; storageKey: string };
    transcript: { id: string; storageKey: string };
    invoicePdf: { id: string; storageKey: string };
  };
  /** The words written into the history: none of them may survive erasure. */
  words: string[];
}

/**
 * Record a customer with messages, a call with its recording and transcript, a photo, a property, a
 * job, and an agent decision on their case.
 */
export async function seedCustomerHistory(
  db: Database,
  businessId: string,
  input: CustomerHistoryInput,
): Promise<CustomerHistory> {
  refuseProductionHost('the compliance test history');
  const at = input.at;
  const firstName = input.name.split(' ')[0]!;
  const question = `Can you come before ${firstName}'s sister moves in on Friday?`;
  const said =
    input.said ??
    `Hi, it's ${input.name}. Leaking tap at ${input.street}, ${input.postcode}. ${question} Call me on ${input.phone} or ${input.email}.`;
  const reply = input.reply ?? `Thanks ${firstName}, could you send a photo of the tap?`;
  const transcript = input.transcript ?? `${firstName} here, the tap at ${input.street} drips all night.`;
  const callSummary = `${firstName} rang about the dripping tap at ${input.street}.`;
  const whisper = `Call for ${input.name}, ${input.postcode}.`;
  const note = `Spoke to ${firstName}, sorted.`;
  const rationale = `${firstName} described the tap at ${input.street}; one question remains.`;

  const ids = {
    partyId: randomUUID(),
    phoneId: randomUUID(),
    emailId: randomUUID(),
    propertyId: randomUUID(),
    objectiveId: randomUUID(),
    jobId: randomUUID(),
    conversationId: randomUUID(),
    caseFileId: randomUUID(),
    inboundId: randomUUID(),
    outboundId: randomUUID(),
    callTurnId: randomUUID(),
    callId: randomUUID(),
    bridgeCallId: randomUUID(),
    exceptionId: randomUUID(),
    decisionId: randomUUID(),
  };
  const doc = (kind: string) => ({
    id: randomUUID(),
    storageKey: `${businessId}/history/${randomUUID()}/${kind}`,
  });
  const documents = {
    photo: doc('photo.jpg'),
    recording: doc('call.wav'),
    transcript: doc('transcript.txt'),
    invoicePdf: doc('invoice.pdf'),
  };
  await input.files.put(documents.photo.storageKey, Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg');
  await input.files.put(
    documents.recording.storageKey,
    Uint8Array.from([0x52, 0x49, 0x46, 0x46]),
    'audio/wav',
  );
  await input.files.put(documents.transcript.storageKey, new TextEncoder().encode(transcript), 'text/plain');
  await input.files.put(
    documents.invoicePdf.storageKey,
    new TextEncoder().encode('%PDF-1.7'),
    'application/pdf',
  );

  await withBusiness(db, { businessId }, async (scope) => {
    const { tx } = scope;
    const record = <T extends EventType>(
      type: T,
      subjectId: string,
      payload: EventPayload<T>,
      about: Pick<NewEvent, 'jobId' | 'partyId'> = {},
    ) =>
      appendEvent(scope, {
        type,
        actor: SEEDER,
        subjectId,
        payload,
        idempotencyKey: `compliance-test:${type}:${subjectId}`,
        occurredAt: at,
        ...about,
      });

    await tx.insert(s.parties).values({
      id: ids.partyId,
      businessId,
      kind: 'person',
      displayName: input.name,
      createdFrom: 'whatsapp',
      createdAt: at,
    });
    await record('party.created', ids.partyId, { kind: 'person', createdFrom: 'whatsapp' });
    for (const [id, kind, value] of [
      [ids.phoneId, 'phone_e164', input.phone],
      [ids.emailId, 'email', input.email],
    ] as const) {
      await tx.insert(s.partyIdentifiers).values({
        id,
        businessId,
        partyId: ids.partyId,
        kind,
        value,
        source: 'test',
        isPrimary: kind === 'phone_e164',
      });
      await record('party.identifier_added', id, { partyId: ids.partyId, kind });
    }

    await tx.insert(s.properties).values({
      id: ids.propertyId,
      businessId,
      address: { line1: input.street, town: 'Long Eaton' },
      postcode: input.postcode,
      dedupeKey: `${input.street}|${input.postcode}`.toLowerCase(),
      accessNotes: `Key with ${firstName}'s neighbour`,
      ownerPartyId: ids.partyId,
    });
    await record('property.created', ids.propertyId, {});
    await tx.insert(s.objectives).values({
      id: ids.objectiveId,
      businessId,
      title: 'Leaking tap',
      requestedByPartyId: ids.partyId,
      propertyId: ids.propertyId,
    });
    await record('objective.created', ids.objectiveId, {});
    const stage = input.jobStage ?? 'done';
    await tx.insert(s.jobs).values({
      id: ids.jobId,
      businessId,
      objectiveId: ids.objectiveId,
      propertyId: ids.propertyId,
      customerPartyId: ids.partyId,
      stage,
    });
    await record('job.created', ids.jobId, { objectiveId: ids.objectiveId, stage }, { jobId: ids.jobId });

    await tx.insert(s.conversations).values({
      id: ids.conversationId,
      businessId,
      partyId: ids.partyId,
      jobId: ids.jobId,
    });
    await record('conversation.opened', ids.conversationId, { partyId: ids.partyId });
    for (const turn of [
      { id: ids.inboundId, direction: 'inbound', channel: 'whatsapp', body: said, minutes: 0 },
      { id: ids.outboundId, direction: 'outbound', channel: 'whatsapp', body: reply, minutes: 1 },
      { id: ids.callTurnId, direction: 'inbound', channel: 'call', body: transcript, minutes: 30 },
    ] as const) {
      await tx.insert(s.turns).values({
        id: turn.id,
        businessId,
        conversationId: ids.conversationId,
        direction: turn.direction,
        channel: turn.channel,
        partyIdentifierId: ids.phoneId,
        status: turn.direction === 'inbound' ? 'received' : 'sent',
        body: turn.body,
        callSummary: turn.id === ids.callTurnId ? callSummary : null,
        media: turn.id === ids.inboundId ? [documents.photo.id] : [],
        routerQuestions: turn.id === ids.inboundId && said.includes(question) ? [question] : [],
        approver: turn.direction === 'outbound' ? SEEDER : null,
        retentionClass: 'conversation',
        jobId: ids.jobId,
        occurredAt: new Date(at.getTime() + turn.minutes * 60_000),
      });
      await record(
        'turn.recorded',
        turn.id,
        {
          conversationId: ids.conversationId,
          direction: turn.direction,
          channel: turn.channel,
          jobId: ids.jobId,
        },
        { jobId: ids.jobId, partyId: ids.partyId },
      );
    }

    const kinds = [
      [documents.photo, 'customer_photo', 'job_record'],
      [documents.recording, 'call_recording', 'call_recording'],
      [documents.transcript, 'voice_note_transcript', 'conversation'],
      [documents.invoicePdf, 'invoice_pdf', 'financial_record'],
    ] as const;
    for (const [file, kind, retentionClass] of kinds) {
      await tx.insert(s.documents).values({
        id: file.id,
        businessId,
        kind,
        storageKey: file.storageKey,
        durability: 'stored',
        retentionClass,
        jobId: ids.jobId,
        partyId: ids.partyId,
        createdAt: at,
      });
      await record('document.recorded', file.id, { kind }, { jobId: ids.jobId });
    }

    await tx.insert(s.calls).values({
      id: ids.callId,
      businessId,
      providerCallId: `CAtest${ids.callId.replaceAll('-', '').slice(0, 26)}`,
      direction: 'outbound',
      status: 'completed',
      partyId: ids.partyId,
      conversationId: ids.conversationId,
      turnId: ids.callTurnId,
      recordingDocumentId: documents.recording.id,
      occurredAt: at,
    });
    await record('call.recorded', ids.callId, { direction: 'outbound', status: 'completed' });
    await tx.insert(s.bridgeCalls).values({
      id: ids.bridgeCallId,
      businessId,
      jobId: ids.jobId,
      conversationId: ids.conversationId,
      customerPartyId: ids.partyId,
      direction: 'outbound',
      status: 'completed',
      whisper,
      recording: 'transcribed',
      recordingDocumentId: documents.recording.id,
      transcriptDocumentId: documents.transcript.id,
      callId: ids.callId,
      turnId: ids.callTurnId,
      occurredAt: at,
    });
    await record('bridge.opened', ids.bridgeCallId, { direction: 'outbound', status: 'completed' });

    await tx.insert(s.caseFiles).values({
      id: ids.caseFileId,
      businessId,
      conversationId: ids.conversationId,
      partyId: ids.partyId,
      jobId: ids.jobId,
      stage: 'booked',
      isOpen: false,
      record: {
        id: `case_${ids.caseFileId}`,
        openedAt: at.toISOString(),
        stage: 'booked',
        parties: [
          { personId: ids.partyId, name: input.name, channels: [{ kind: 'whatsapp', address: input.phone }] },
        ],
        turns: [
          { id: 'turn_1', direction: 'inbound', text: said, at: at.toISOString() },
          { id: ids.callTurnId, channel: 'call', body: transcript, at: at.toISOString() },
        ],
        facts: [
          { key: 'location', value: input.postcode, source: { kind: 'thread', turnId: 'turn_1' } },
          {
            key: 'job_type',
            value: 'Fix the dripping kitchen tap',
            source: { kind: 'thread', turnId: 'turn_1' },
          },
        ],
      },
      openedAt: at,
      updatedAt: at,
    });
    await record('casefile.opened', ids.caseFileId, {
      conversationId: ids.conversationId,
      partyId: ids.partyId,
    });

    // What @handy-os/desk's recordAgentDecision writes: the event with ids only, the words in a row.
    await record('agent.decided', ids.caseFileId, {
      decisionId: ids.decisionId,
      agent: 'lead',
      action: 'send_message',
      tool: 'send_message',
      arguments: { channel: 'whatsapp' },
      autonomy: 'auto',
      turnId: ids.outboundId,
    });
    await tx.insert(s.decisionRationales).values({
      id: ids.decisionId,
      businessId,
      caseFileId: ids.caseFileId,
      rationale,
    });
    await record('agent.rationale_recorded', ids.decisionId, { caseFileId: ids.caseFileId });

    await tx.insert(s.exceptions).values({
      id: ids.exceptionId,
      businessId,
      jobId: ids.jobId,
      kind: 'complaint',
      reason: 'complaint',
      urgency: 50,
      context: { jobId: ids.jobId },
      publicKey: `complaint:${ids.exceptionId}`,
      raisedAt: at,
      raisedBy: SEEDER,
      resolvedAt: at,
      resolvedBy: SEEDER,
      resolution: 'cleared',
      resolutionNote: note,
    });
    await record(
      'exception.raised',
      ids.exceptionId,
      { jobId: ids.jobId, kind: 'complaint', reason: 'complaint', urgency: 50, assignee: 'desk' },
      { jobId: ids.jobId },
    );

    const tagId = randomUUID();
    await tx.insert(s.spamTags).values({
      id: tagId,
      businessId,
      partyId: ids.partyId,
      address: input.phone,
      turnId: ids.inboundId,
      taggedBy: SEEDER,
      status: 'checked',
      taggedAt: at,
      checkedBy: SEEDER,
      checkedAt: at,
    });
    await record('spam_tag.added', tagId, { partyId: ids.partyId, status: 'checked' });
  });

  return {
    partyId: ids.partyId,
    identifierIds: [ids.phoneId, ids.emailId],
    propertyId: ids.propertyId,
    jobId: ids.jobId,
    conversationId: ids.conversationId,
    caseFileId: ids.caseFileId,
    turnIds: [ids.inboundId, ids.outboundId, ids.callTurnId],
    callTurnId: ids.callTurnId,
    bridgeCallId: ids.bridgeCallId,
    exceptionId: ids.exceptionId,
    decisionId: ids.decisionId,
    documents,
    words: [
      input.name,
      firstName,
      input.phone,
      input.email,
      input.street,
      input.postcode,
      said,
      question,
      transcript,
      callSummary,
      whisper,
      note,
      rationale,
    ],
  };
}
