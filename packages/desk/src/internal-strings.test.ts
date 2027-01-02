/**
 * The class behind the 24 Sep 2026 leak: an internal fact id reached a customer inside a price
 * sentence and every guard passed it. These tests hold the rule that closes the class, and they
 * are the deliverable as much as the rule is, because that fault was invisible to eleven guards
 * and would be invisible again.
 *
 * Two things are pinned here. What the set covers, kind by kind, so the coverage claim can be
 * READ rather than trusted. And what the two narrowings give up, named, so a gap is visible rather
 * than assumed away. The third, the ratchet over the composer's own brief, needs the composer and
 * so is held beside it in @handy-os/agents.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/internal-strings.test.ts`. The census rows
 * for records this package does not carry (the chase, system turns, the keep-an-eye flag, the
 * detail read-back, the bridge and the booked call) went with those records.
 */
import { describe, expect, it } from 'vitest';
import {
  holdItem,
  open,
  recordFact,
  recordRoute,
  recordRun,
  type CaseFile,
  type Fact,
  type FactSource,
  type Flag,
  type HeldItem,
  type HoldRelease,
  type IntentChange,
  type Job,
  type LedgerEntry,
  type MediaDescriptionRecord,
  type Missing,
  type ModelCallRecord,
  type Party,
  type RouteRecord,
  type RunRecord,
  type SendRecord,
  type StageChange,
  type Turn,
  type TurnAmendment,
  type TurnMedia,
  type TurnWait,
} from './case-file';
import type { HeldAsk } from './route-types';
import { BEN } from './guards';
import { missingFor } from './hold-reasons';
import {
  CASE_FILE,
  FACT,
  FACT_SOURCE,
  FLAG,
  HELD_ASK,
  HELD_ITEM,
  HOLD_RELEASE,
  INTENT_CHANGE,
  JOB,
  LEDGER_ENTRY,
  MEDIA_DESCRIPTION,
  MISSING,
  MODEL_CALL,
  PARTY,
  ROUTE_RECORD,
  RUN_FAILURE,
  RUN_RECORD,
  SEND_RECORD,
  STAGE_CHANGE,
  TURN,
  TURN_AMENDMENT,
  TURN_MEDIA,
  TURN_WAIT,
  carriedHandle,
  checkedHandles,
  internalHandles,
  isCheckedHandle,
  type Classified,
} from './internal-strings';

const AT = '2026-09-11T10:00:00.000Z';

/** A conversation carrying one of every kind of handle the desk mints, so the set can be read kind by kind. */
function loaded(): { file: CaseFile; turn: Turn } {
  const r = open({
    identity: {
      ok: true,
      personId: 'person_11111111-1111-4111-8111-111111111111',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: {
      at: AT,
      channel: 'whatsapp',
      kind: 'text',
      body: 'Leaking kitchen tap, how much?',
      media: [],
    },
  });
  if (!r.ok) throw new Error(r.reason);
  const file = r.value;
  const turn = file.turns[0]!;
  const put = (input: Parameters<typeof recordFact>[1]) => {
    const out = recordFact(file, input, {});
    if (!out.ok) throw new Error(out.reason);
    return out.value;
  };
  put({
    key: 'quote_line:tap',
    value: '£159.00',
    source: { kind: 'quote_line', quoteRef: 'a7f3k2m9', line: 'Repair leaking kitchen tap' },
    by: 'quoting',
    liveQuoteRefs: new Set(['a7f3k2m9']),
  });
  put({
    key: 'kb:kb-insured',
    value: 'We are fully insured.',
    source: { kind: 'knowledge_base', entryId: 'kb-insured' },
    by: 'service',
  });
  put({
    key: 'booked_date',
    value: 'Tuesday 15 September',
    source: { kind: 'diary', rowId: 'diaryrow_4402' },
    by: 'scheduling',
  });
  put({
    key: 'record:invoice_total',
    value: '£410.00',
    source: { kind: 'customer_record', customerId: 'cust_88812345', field: 'invoice_total' },
    by: 'service',
  });
  put({ key: 'media_declined', value: 'true', source: { kind: 'thread', turnId: turn.id }, by: 'scoping' });
  const held = holdItem(
    file,
    {
      approver: BEN,
      asked: 'can you do it cheaper for cash?',
      reason: 'money',
      missing: missingFor('money'),
      exception: 'money',
      turnId: turn.id,
    },
    {},
  );
  if (!held.ok) throw new Error(held.reason);
  const route = recordRoute(
    file,
    {
      turnId: turn.id,
      intent: 'quote_request',
      lanes: ['scoping'],
      exceptions: ['money'],
      nets: ['R2: price words after a quote'],
      reason: null,
    },
    {},
  );
  if (!route.ok) throw new Error(route.reason);
  const run = recordRun(
    file,
    {
      runId: '01M39CP2AW9BX2PTYT6S55G24G',
      turnId: turn.id,
      kind: 'turn',
      decision: 'send',
      calls: [],
      tools: ['quoting.draft_quote'],
    },
    {},
  );
  if (!run.ok) throw new Error(run.reason);
  file.job.quoteRef = 'a7f3k2m9';
  return { file, turn };
}

describe("the desk's own handles, by provenance and not by grammar", () => {
  it('covers every kind of handle the class names: an id, a run id, a row key, a thread id, a status token and a file path', () => {
    const { file, turn } = loaded();
    const handles = checkedHandles(file, {
      kbIds: ['kb-insured'],
      kbRowIds: ['kb-insured'],
      liveQuoteRefs: new Set(['a7f3k2m9']),
    });
    const has = (s: string) => handles.includes(s);
    // A fact id: the one that leaked on 24 Sep.
    expect(handles.some((h) => h.startsWith('fact_'))).toBe(true);
    // A thread id, a case id and a person id.
    expect(has(turn.id)).toBe(true);
    expect(has(file.id)).toBe(true);
    expect(has('person_11111111-1111-4111-8111-111111111111')).toBe(true);
    // A run id, which is a ULID and carries no underscore, so the `<prefix>_<uuid>` rule never saw it.
    expect(has('01M39CP2AW9BX2PTYT6S55G24G')).toBe(true);
    // Row keys: a knowledge row, a diary row, a CRM row, a quote's slug.
    expect(has('kb-insured')).toBe(true);
    expect(has('diaryrow_4402')).toBe(true);
    expect(has('cust_88812345')).toBe(true);
    expect(has('a7f3k2m9')).toBe(true);
    // Internal status tokens: a stage, a route intent, a hold reason, a fact key, a tool name.
    expect(has('first_contact')).toBe(true);
    expect(has('quote_request')).toBe(true);
    expect(has('media_declined')).toBe(true);
    expect(has('quote_line:tap')).toBe(true);
    expect(has('quoting.draft_quote')).toBe(true);
    // A held item's id, and the key form the desk phones people by.
    expect(handles.some((h) => h.startsWith('held_'))).toBe(true);
    expect(has('phone:+447700900942')).toBe(true);
  });

  it('never carries a value: what the customer wrote, what a fact says and what a person is called are not handles', () => {
    const { file } = loaded();
    const { all } = internalHandles(file);
    expect(all.has('£159.00')).toBe(false);
    expect(all.has('Tuesday 15 September')).toBe(false);
    expect(all.has('We are fully insured.')).toBe(false);
    expect(all.has('Sam')).toBe(false);
    // A held item's `asked` is the customer's own words and is never ours to refuse.
    expect(all.has('can you do it cheaper for cash?')).toBe(false);
    // What the customer sent that the desk cannot open is named as they would name it.
    const unopened = internalHandles({
      ...file,
      turns: file.turns.map((t) => ({ ...t, unopened: ['voice note', 'document'] })),
    }).all;
    expect(unopened.has('voice note')).toBe(false);
    expect(unopened.has('document')).toBe(false);
  });

  it('the two narrowings, and exactly what each gives up', () => {
    // A token someone CHOSE is checked only where it carries something that is not a letter,
    // because an authored token can be ordinary English and a rule that could refuse one is
    // the shape that hid a real price three times in the week to 24 Sep 2026.
    expect(isCheckedHandle('first_contact', 'authored')).toBe(true);
    expect(isCheckedHandle('kb-insured', 'authored')).toBe(true);
    expect(isCheckedHandle('no_source', 'authored')).toBe(true);
    expect(isCheckedHandle('location', 'authored')).toBe(false); // given up: an eight-letter key that is also a word
    expect(isCheckedHandle('customer', 'authored')).toBe(false);
    expect(isCheckedHandle('scheduling', 'authored')).toBe(false);
    expect(isCheckedHandle('money', 'authored')).toBe(false); // given up: a short token
    // A reference a MACHINE minted is checked whatever it spells, because nobody chose it: a
    // `nanoid(8)` quote slug is all letters about one time in five, and leaving those out
    // would have left a fifth of the quote slugs unguarded.
    expect(isCheckedHandle('AbCdEfGh', 'minted')).toBe(true);
    expect(isCheckedHandle('a7f3k2m9', 'minted')).toBe(true);
    expect(isCheckedHandle('q1', 'minted')).toBe(false); // given up: a short reference
    // A handle carried inside a link is the desk sending an address, not leaking a handle.
    const handles = ['a7f3k2m9'];
    expect(
      carriedHandle('Your quote is ready: https://handyservices.club/quote/a7f3k2m9', handles),
    ).toBeNull();
    expect(carriedHandle('Your quote is ready: handyservices.club/quote/a7f3k2m9', handles)).toBeNull();
    // Given up by nothing: a bare slug in prose is still plumbing and is still refused, and the
    // occurrence found is the one outside the link.
    expect(carriedHandle('Your reference is a7f3k2m9, quote away.', handles)).toEqual({
      handle: 'a7f3k2m9',
      at: 18,
    });
    expect(carriedHandle('See handyservices.club/quote/a7f3k2m9, ref a7f3k2m9.', handles)).toEqual({
      handle: 'a7f3k2m9',
      at: 43,
    });
  });

  it('finds a handle as a whole word only, and whatever case it was retyped in', () => {
    const handles = ['fact_959e9add-6c7c-4076-b868-aeaf2845813a', 'kb-insured'];
    expect(
      carriedHandle(
        'It is £159.00 for the tap, fact fact_959e9add-6c7c-4076-b868-aeaf2845813a says.',
        handles,
      )?.handle,
    ).toBe('fact_959e9add-6c7c-4076-b868-aeaf2845813a');
    expect(carriedHandle('See KB-INSURED for that.', handles)?.handle).toBe('kb-insured');
    // Not a fragment of a longer word: `kb-insured` is not found inside `kb-insuredxx`.
    expect(carriedHandle('Ask about kb-insuredxx instead.', handles)).toBeNull();
    expect(carriedHandle('It is £159.00 for the tap.', handles)).toBeNull();
  });
});

/**
 * The census: every field of every record the set is read off is classified in internal-strings.ts,
 * and the compiler refuses a field added without a row. This holds the other half: that the set IS
 * what the census says. One conversation carries a distinctive string in every classified field;
 * every `minted` and `authored` field's handles must be in the set and every `value` field's
 * strings must not, so a table the walk forgets, or a line the walk adds that the census does not
 * name, fails here by field name.
 */
describe('the census: the set is exactly what the provenance tables say', () => {
  const x = (name: string) => `x-${name}`;
  const call = (n: string): ModelCallRecord => ({
    role: 'router',
    model: x(`${n}.model`),
    effort: 'high',
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 1,
    cacheWriteTokens: 1,
    costPence: 1,
    durationMs: 1,
    audioSeconds: 1,
    caseId: x(`${n}.caseId`),
    turnId: x(`${n}.turnId`),
    runId: x(`${n}.runId`),
    route: 'gateway',
    cached: true,
    reportedModel: x(`${n}.reportedModel`),
  });
  const description: MediaDescriptionRecord = {
    kind: 'video',
    description: x('Description.description'),
    confidence: 'medium',
    model: x('Description.model'),
    at: x('Description.at'),
  };
  const media: TurnMedia = {
    id: x('Media.id'),
    kind: 'image',
    mime: x('Media.mime'),
    path: x('Media.path'),
    url: x('Media.url'),
    description,
    stored: 'local_only',
    restored: { from: x('Media.restored'), at: x('Media.restored.at'), by: 'person' },
  };
  const turn: Turn = {
    id: x('Turn.id'),
    at: x('Turn.at'),
    channel: 'whatsapp',
    direction: 'inbound',
    partyId: x('Turn.partyId'),
    kind: 'call_transcript',
    body: x('Turn.body'),
    media: [media],
    runId: x('Turn.runId'),
    approver: x('Turn.approver'),
    sentAs: 'handyman',
    burst: [x('Turn.burst')],
    answers: [x('Turn.answers')],
    requestIds: [x('Turn.requestIds')],
    nudgeFromTurnId: x('Turn.nudgeFromTurnId'),
    callId: x('Turn.callId'),
    deliveryId: x('Turn.deliveryId'),
    customerId: x('Turn.customerId'),
    handledBy: x('Turn.handledBy'),
    providerMessageId: x('Turn.providerMessageId'),
    twilioMessageSid: x('Turn.twilioMessageSid'),
    mediaFailed: 2,
    voicemail: true,
    voiceNotes: 1,
    unopened: ['voice note', x('Turn.unopened')],
  };
  const party: Party = {
    personId: x('Party.personId'),
    role: 'landlord',
    name: x('Party.name'),
    canonical: `phone:${x('Party.canonical')}`,
    channels: [
      {
        kind: 'email',
        address: x('Party.channels.address'),
        lastInboundAt: null,
        transport: 'meta',
        thread: {
          subject: x('Party.channels.subject'),
          messageId: x('Party.channels.messageId'),
          references: [],
        },
      },
    ],
    prefersText: true,
    alreadyRung: true,
    callOffered: true,
    control: {
      approver: x('Party.control.approver'),
      reason: x('Party.control.reason'),
      since: x('Party.control.since'),
    },
    companyName: x('Party.companyName'),
  };
  const sources: FactSource[] = [
    {
      kind: 'thread',
      turnId: x('thread.turnId'),
      sourceTurnIds: [x('thread.sourceTurnId')],
      carried: true,
      callConfirmed: true,
    },
    { kind: 'quote_line', quoteRef: x('quote_line.quoteRef'), line: x('quote_line.line') },
    { kind: 'knowledge_base', entryId: x('knowledge_base.entryId') },
    {
      kind: 'customer_record',
      customerId: x('customer_record.customerId'),
      field: x('customer_record.field'),
    },
    { kind: 'diary', rowId: x('diary.rowId') },
    {
      kind: 'media_description',
      turnId: x('media_description.turnId'),
      mediaId: x('media_description.mediaId'),
    },
    { kind: 'seed', note: x('seed.note') },
    {
      kind: 'person_context',
      personId: x('person_context.personId'),
      item: 'invoice',
      ref: x('person_context.ref'),
      viaKey: `email:${x('person_context.viaKey')}`,
      viaChannel: 'sms',
    },
  ];
  const facts: Fact[] = sources.map((source, i) => ({
    id: x(`Fact.id${i}`),
    key: x(`Fact.key${i}`),
    value: x(`Fact.value${i}`),
    source,
    at: x(`Fact.at${i}`),
    by: x(`Fact.by${i}`),
    confidence: 0.9,
  }));
  const missing: Missing = { kind: 'row', name: x('Missing.name') };
  const held: HeldItem = {
    optOutReview: {
      sourceTurnIds: [x('Held.review.sourceTurnId')],
      proposedKind: 'all_contact',
      confidence: 0.7,
      threshold: 0.9,
    },
    scopeReview: {
      jobId: x('Held.scopeReview.jobId'),
      sourceTurnId: x('Held.scopeReview.sourceTurnId'),
      versionIds: [x('Held.scopeReview.versionId')],
    },
    staffSuggestion: { holdId: x('Held.staffSuggestion.holdId') },
    requestId: x('Held.requestId'),
    id: x('Held.id'),
    asked: x('Held.asked'),
    reason: x('Held.reason'),
    approver: { kind: 'rules', id: x('Held.approver'), then: { kind: 'human', id: x('Held.approver.then') } },
    since: x('Held.since'),
    missing,
    exception: 'date_change',
    turnId: x('Held.turnId'),
    notes: [x('Held.notes')],
    failures: [x('Held.failures')],
    onTop: true,
    modelFailure: { status: 402, asksNothing: true },
    kept: { approver: { kind: 'human', id: x('Held.kept.approver') }, at: x('Held.kept.at') },
    proposal: {
      channel: 'whatsapp',
      body: x('Held.proposal.body'),
      template: { id: x('Held.proposal.template'), variables: {} },
      runId: x('Held.proposal.runId'),
      key: x('Held.proposal.key'),
      unansweredSince: x('Held.proposal.unansweredSince'),
      offer: 'now',
    },
  };
  const flag: Flag = {
    id: x('Flag.id'),
    at: x('Flag.at'),
    kind: 'refused_reply',
    itemId: x('Flag.itemId'),
    asked: x('Flag.asked'),
    reason: x('Flag.reason'),
    missing,
    turnId: x('Flag.turnId'),
  };
  const release: HoldRelease = {
    itemId: x('Release.itemId'),
    turnId: x('Release.turnId'),
    asksNothing: true,
    approver: { kind: 'human', id: x('Release.approver') },
    words: x('Release.words'),
    at: x('Release.at'),
    reason: x('Release.reason'),
    asked: x('Release.asked'),
    turnsBefore: 1,
    asksBefore: { media: 1 },
  };
  const change: IntentChange = {
    from: 'booking',
    to: 'paying',
    turnId: x('IntentChange.turnId'),
    at: x('IntentChange.at'),
  };
  const heldAsk: HeldAsk = { intent: 'aftercare', asked: x('HeldAsk.asked'), why: 'third_subject' };
  const route: RouteRecord = {
    turnId: x('Route.turnId'),
    messages: [x('Route.messages')],
    at: x('Route.at'),
    intent: 'complaint_refund_trust',
    lanes: [x('Route.lanes')],
    exceptions: [x('Route.exceptions')],
    nets: [x('Route.nets')],
    reason: x('Route.reason'),
    continuity: 'new_job',
    party: 'landlord',
    held: [heldAsk],
    asks: ['change_of_details'],
    priceNegotiation: true,
    unnamed: { intent: 'job_in_progress', lane: x('Route.unnamed.lane'), what: 'not_routed' },
    fallback: {
      error: x('Route.fallback.error'),
      failed: x('Route.fallback.failed'),
      pagedAt: null,
      named: [x('Route.fallback.named')],
    },
  };
  const run: RunRecord = {
    runId: x('Run.runId'),
    turnId: x('Run.turnId'),
    at: x('Run.at'),
    kind: 'background_draft',
    decision: 'hold',
    calls: [call('RunCall')],
    costPence: 1,
    unpricedCalls: 1,
    durationMs: 1,
    tools: [`${x('Run.tools')} refused`],
    summary: x('Run.summary'),
    failures: [
      {
        role: 'specialist',
        model: x('RunFailure.model'),
        error: x('RunFailure.error'),
        kind: 'output',
        lane: x('RunFailure.lane'),
        status: 500,
      },
    ],
  };
  const send: SendRecord = {
    runId: x('Send.runId'),
    approver: x('Send.approver'),
    partyId: x('Send.partyId'),
    channel: 'sms',
    windowState: 'shut',
    templateId: x('Send.templateId'),
    bubbles: [{ text: x('Send.bubbles'), gapMs: 1 }],
    factIds: [x('Send.factIds')],
    kbIds: [x('Send.kbIds')],
    calls: [call('SendCall')],
    at: x('Send.at'),
    mode: 'dry_run',
    partial: true,
    turnId: x('Send.turnId'),
    measure: { characters: 1, bubbles: 1, sentences: 1 },
  };
  const wait: TurnWait = {
    partyId: x('Wait.partyId'),
    channel: 'form',
    turnIds: [x('Wait.turnIds')],
    dueAt: x('Wait.dueAt'),
    holder: x('Wait.holder'),
    handedAt: x('Wait.handedAt'),
  };
  const job: Job = {
    type: x('Job.type'),
    location: x('Job.location'),
    quoteRef: x('Job.quoteRef'),
    bookingRef: x('Job.bookingRef'),
  };
  const stageChange: StageChange = {
    from: 'quoted',
    to: 'done',
    at: x('Stage.at'),
    why: x('Stage.why'),
    approver: x('Stage.approver'),
    words: x('Stage.words'),
    staleQuote: true,
    reopened: true,
  };
  const ledger: LedgerEntry = {
    subject: x('Ledger.subject'),
    askedAt: x('Ledger.askedAt'),
    answeredAt: x('Ledger.answeredAt'),
    thankedAt: x('Ledger.thankedAt'),
    askedTurnId: x('Ledger.askedTurnId'),
    answeredTurnId: x('Ledger.answeredTurnId'),
    thankedTurnId: x('Ledger.thankedTurnId'),
    askCount: 1,
  };
  const transcript: TurnAmendment = {
    id: x('Transcript.id'),
    turnId: x('Transcript.turnId'),
    at: x('Transcript.at'),
    kind: 'transcript',
    body: x('Transcript.body'),
    by: x('Transcript.by'),
  };
  const restoredAmendment: TurnAmendment = {
    id: x('Restored.id'),
    turnId: x('Restored.turnId'),
    at: x('Restored.at'),
    kind: 'media_restored',
    mediaId: x('Restored.mediaId'),
    url: x('Restored.url'),
    path: x('Restored.path'),
    restored: { from: x('Restored.restored'), at: x('Restored.restored.at'), by: 'message_id' },
    by: x('Restored.by'),
  };
  const file: CaseFile = {
    requests: [
      {
        id: x('Request.id'),
        turnId: x('Request.turnId'),
        sourceTurnIds: [x('Request.source')],
        supersededByTurnId: x('Request.superseded'),
        ordinal: 0,
        intent: 'quote_request',
        words: x('Request.words'),
        outcome: 'human',
        evidenceId: x('Request.evidence'),
      },
    ],
    homes: [
      {
        propertyId: x('CaseFile.homes.propertyId'),
        address: '14 Test Road, Beeston, NG9 2AB',
        postcode: 'NG9 2AB',
        repairs: [],
      },
    ],
    landlord: {
      homes: [
        {
          propertyId: x('CaseFile.landlord.propertyId'),
          address: '16 Test Road, Beeston, NG9 2AB',
          onPlan: false,
          tenants: ['Sam'],
          nextVisit: null,
          lastVisit: null,
          repairs: [],
          papers: [],
          missingPapers: [],
          wishes: [],
        },
      ],
      moreHomes: [],
      plan: {
        open: true,
        status: 'none',
        monthlyFeePence: 3000,
        homesOnPlan: 0,
        nextCharge: null,
        owedPence: null,
        spendingLimitPence: 25000,
        emergencyLimitPence: 40000,
        cardSaved: false,
        foundingHomesLeft: 0,
        endsOn: null,
      },
    },
    letHome: { propertyId: x('CaseFile.letHome.propertyId'), address: '18 Test Road, Beeston, NG9 2AB' },
    landlordAccount: true,
    tailoring: { version: 'standard', at: '2026-12-11T09:00:00.000Z' },
    letHomeElsewhere: true,
    landlordAsk: {
      change: {
        kind: 'paper',
        propertyId: x('CaseFile.landlordAsk.change.propertyId'),
        source: { documentId: x('CaseFile.landlordAsk.change.source') },
        paper: { kind: 'gas_safety', dueOn: '2027-09-30' },
      },
      line: 'Shall we file the gas safety record for 16 Test Road, running out on 30 September 2027?',
      turnId: x('CaseFile.landlordAsk.turnId'),
      at: '2026-12-11T09:00:00.000Z',
    },
    landlordDone: {
      turnId: x('CaseFile.landlordDone.turnId'),
      text: 'The gas safety record for 16 Test Road is filed.',
    },
    briefCompletedAt: x('CaseFile.briefCompletedAt'),
    scopeReviewTurnId: x('CaseFile.scopeReviewTurnId'),
    requoteAskedTurnId: x('CaseFile.requoteAskedTurnId'),
    requoteChange: { added: ['put up a bathroom mirror'] },
    contactRevision: x('CaseFile.contactRevision'),
    contactJobId: x('CaseFile.contactJobId'),
    id: x('CaseFile.id'),
    openedAt: x('CaseFile.openedAt'),
    parties: [party],
    turns: [turn],
    stage: 'scoping',
    stageHistory: [stageChange],
    facts,
    ledger: [ledger],
    held: [held],
    releases: [release],
    flags: [flag],
    intent: 'sales',
    intentHistory: [change],
    routes: [route],
    amendments: [transcript, restoredAmendment],
    scopingFrom: 3,
    job,
    sends: [send],
    sentRunIds: [x('CaseFile.sentRunIds')],
    refusedSends: [x('CaseFile.refusedSends')],
    runs: [run],
    waits: [wait],
    turnQuestions: [{ turnId: x('TurnQuestions.turnId'), questions: [x('TurnQuestions.question')] }],
    callAskedAt: '2026-12-07T19:00:00.000Z',
    callbackOwedAt: '2026-12-07T19:05:00.000Z',
    scopingCall: {
      trigger: 'explicit_request',
      at: '2026-12-07T19:06:00.000Z',
      turnId: 'turn-1',
      gap: { key: 'postcode', detail: 'a full postcode for the job' },
    },
    callOffer: {
      state: 'taken',
      offeredAt: x('CallOffer.offeredAt'),
      offeredTurnId: x('CallOffer.offeredTurnId'),
      nowOffered: true,
      slots: [
        {
          startsAt: x('CallOffer.slot.startsAt'),
          endsAt: x('CallOffer.slot.endsAt'),
          label: x('CallOffer.slot.label'),
        },
      ],
      nudgedAt: x('CallOffer.nudgedAt'),
      nudgeNotSent: null,
      takenAs: 'now',
      bridgeId: x('CallOffer.bridgeId'),
      slotStartsAt: null,
      history: [
        {
          at: x('CallOffer.history.at'),
          event: 'rung_now',
          detail: x('CallOffer.history.detail'),
          turnId: x('CallOffer.history.turnId'),
        },
      ],
    },
    gateReopen: {
      versionId: x('GateReopen.versionId'),
      fields: [
        {
          key: 'isolation_valve',
          label: 'Is there an isolation valve?',
          evidence: 'answer',
          minConfidence: 0.7,
        },
      ],
      atFact: 1,
      atMessage: 1,
      at: x('GateReopen.at'),
    },
    gateReopens: 1,
    benMarkedScoped: { by: x('BenScopedMark.by'), at: x('BenScopedMark.at') },
    context: {
      signals: [
        {
          id: x('Context.signal.id'),
          kind: 'says_lets_property',
          value: true,
          quote: x('Context.signal.quote'),
          source: { kind: 'thread', turnId: x('Context.signal.turnId') },
          confidence: 0.95,
          by: x('Context.signal.by'),
          at: x('Context.signal.at'),
        },
      ],
      reading: null,
      marks: [
        {
          id: x('Context.mark.id'),
          reading: 1,
          verdict: 'right',
          by: x('Context.mark.by'),
          at: x('Context.mark.at'),
        },
      ],
    },
  };

  /** Each table with the record it classifies, as it sits on the file above. */
  const table = (name: string, census: object, record: object) =>
    [name, census as Record<string, Classified<unknown>>, record] as const;
  const tables = [
    table('CaseFile', CASE_FILE, file),
    table('Party', PARTY, party),
    table('Turn', TURN, turn),
    table('TurnMedia', TURN_MEDIA, media),
    table('MediaDescription', MEDIA_DESCRIPTION, description),
    table('Fact', FACT, facts[0]!),
    ...sources.map((src) => table(`FactSource.${src.kind}`, FACT_SOURCE[src.kind], src)),
    table('LedgerEntry', LEDGER_ENTRY, ledger),
    table('StageChange', STAGE_CHANGE, stageChange),
    table('Missing', MISSING, missing),
    table('HeldItem', HELD_ITEM, held),
    table('Flag', FLAG, flag),
    table('HoldRelease', HOLD_RELEASE, release),
    table('IntentChange', INTENT_CHANGE, change),
    table('RouteRecord', ROUTE_RECORD, route),
    table('HeldAsk', HELD_ASK, heldAsk),
    table('TurnAmendment.transcript', TURN_AMENDMENT.transcript, transcript),
    table('TurnAmendment.media_restored', TURN_AMENDMENT.media_restored, restoredAmendment),
    table('ModelCallRecord', MODEL_CALL, run.calls[0]!),
    table('RunRecord', RUN_RECORD, run),
    table('RunFailure', RUN_FAILURE, run.failures![0]!),
    table('SendRecord', SEND_RECORD, send),
    table('TurnWait', TURN_WAIT, wait),
    table('Job', JOB, job),
  ];
  const stringsIn = (v: unknown): string[] =>
    typeof v === 'string'
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(stringsIn)
        : v && typeof v === 'object'
          ? Object.values(v).flatMap(stringsIn)
          : [];

  it('every classified field of every table is walked as its provenance says, and nothing else is', () => {
    const { all } = internalHandles(file);
    const rows = tables.reduce((n, [, census]) => n + Object.keys(census).length, 0);
    const wrong: string[] = [];
    let classified = 0;
    for (const [name, census, record] of tables) {
      for (const [field, row] of Object.entries(census)) {
        const v = (record as Record<string, unknown>)[field];
        if (v == null) {
          wrong.push(`${name}.${field}: not populated`);
          continue;
        }
        classified += 1;
        if (row.kind === 'minted' || row.kind === 'authored') {
          const handles = (row.read ? row.read(v) : stringsIn(v)).filter(
            (h): h is string => typeof h === 'string' && !!h.trim(),
          );
          if (!handles.length) wrong.push(`${name}.${field}: ${row.kind} but gave no handle`);
          for (const h of handles)
            if (!all.has(h)) wrong.push(`${name}.${field}: ${row.kind} "${h}" not in the set`);
        } else if (row.kind === 'value') {
          for (const s of stringsIn(v))
            if (all.has(s)) wrong.push(`${name}.${field}: value "${s}" is in the set`);
        }
      }
    }
    expect(wrong, `${classified} of ${rows} classified fields checked`).toEqual([]);
    expect(classified, `${classified} of ${rows} classified fields checked`).toBe(rows);
    expect(rows).toBeGreaterThan(150);
  });
});

it('keeps communication review provenance internal without treating confidence as a handle', () => {
  const { file } = loaded();
  const fact = file.facts.find((value) => value.source.kind === 'thread');
  if (!fact || fact.source.kind !== 'thread') throw new Error('Missing thread fact');
  fact.source.sourceTurnIds = ['burst-source-secret'];
  file.held[0]!.optOutReview = {
    sourceTurnIds: ['review-source-secret'],
    proposedKind: 'all_contact',
    confidence: 0.73,
    threshold: 0.9,
  };
  const handles = internalHandles(file);
  expect(handles.minted.has('burst-source-secret')).toBe(true);
  expect(handles.minted.has('review-source-secret')).toBe(true);
  expect(handles.authored.has('all_contact')).toBe(true);
  expect(handles.all.has('0.73')).toBe(false);
  expect(checkedHandles(file)).toContain('review-source-secret');
});
