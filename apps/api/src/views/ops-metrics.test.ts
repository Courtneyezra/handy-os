/**
 * WP9 done-when: the ops console's metrics match the event log in a reconciliation test.
 *
 * Three leads of one business are played into the event record over one week: customers write in
 * through the real inbound path, and the desk's messages, Ben's calls, the quote's draft, approval
 * and send, the offers, the deposit and the exceptions are the events those paths write, dated where
 * the story puts them. The view's figures are then recounted here straight from the raw `events`
 * rows, read as the database's owner and by a second, plainer implementation, and must agree, week by
 * week. A second business plays the same kinds of event and none of it may count.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { raiseEscalation } from '@handy-os/desk';
import { receiveMessage } from '@handy-os/comms';
import {
  GATE_TAXONOMY,
  agentActor,
  ROLE_CAPABILITIES,
  type Role,
  partyActor,
  systemActor,
  type EventPayload,
  type EventType,
  type OpsMetricKey,
} from '@handy-os/contracts';
import { appendEvent, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addTestJob } from '@handy-os/orchestration/testing';
import { OFFICE_HOURS, workingMillisBetween } from '@handy-os/scheduling';
import { factsOf, metricsFor, opsMetrics } from './ops-metrics';
import { lastClosedWeek } from './london';

let t: TestDatabase;
let seeded: SeededBusinesses;
/** A Wednesday: the last closed week is Monday 5 to Sunday 11 October 2026. */
const NOW = new Date('2026-10-14T12:00:00Z');
const at = (iso: string) => new Date(iso);

async function customer(business: SeededBusiness, phone: string, when: string): Promise<string> {
  const received = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Could someone look at a dripping tap?',
      providerMessageId: randomUUID(),
    },
    { now: () => at(when) },
  );
  if (received.outcome !== 'recorded') throw new Error(received.outcome);
  return received.partyId;
}

function recorder(business: SeededBusiness) {
  return async <T extends EventType>(
    type: T,
    when: string,
    payload: EventPayload<T>,
    o: {
      actor?: `party:${string}` | `agent:${string}` | `system:${string}`;
      subjectId?: string;
      jobId?: string;
      partyId?: string;
    } = {},
  ): Promise<string> => {
    const subjectId = o.subjectId ?? randomUUID();
    await withBusiness(t.db, business, (scope) =>
      appendEvent(scope, {
        type,
        actor: o.actor ?? systemActor('test'),
        subjectId,
        payload,
        idempotencyKey: `ops-metrics:${type}:${randomUUID()}`,
        occurredAt: at(when),
        ...(o.jobId ? { jobId: o.jobId } : {}),
        ...(o.partyId ? { partyId: o.partyId } : {}),
      }),
    );
    return subjectId;
  };
}

/** One lead's story through to its quote: the desk's messages, Ben's call, the draft, approval and send. */
async function story(
  business: SeededBusiness,
  phone: string,
  s: {
    inbound: string;
    agentMessages: string[];
    benCall?: string;
    quote?: { drafted: string; approved: string; edited: boolean; sent: string };
    offers?: Array<{ made: string; response?: 'accepted' | 'declined' | 'timed_out'; answered?: string }>;
    paid?: string;
  },
) {
  const record = recorder(business);
  const partyId = await customer(business, phone, s.inbound);
  const jobId = await addTestJob(t.db, business, { customerPartyId: partyId, skills: ['general'] });
  const conversationId = randomUUID();
  const outbound = async (sender: string, when: string, withJob: boolean) => {
    const turnId = await record(
      'turn.recorded',
      when,
      { conversationId, direction: 'outbound', channel: 'whatsapp', sender, ...(withJob ? { jobId } : {}) },
      { partyId, ...(withJob ? { jobId } : {}) },
    );
    await record(
      'turn.sent',
      when,
      { channel: 'whatsapp', providerCodes: [] },
      { subjectId: turnId, partyId },
    );
  };
  for (const when of s.agentMessages) await outbound('agent.desk', when, false);
  if (s.benCall)
    await record(
      'bridge.opened',
      s.benCall,
      { direction: 'outbound', status: 'ringing_assignee' },
      { partyId },
    );
  if (s.quote) {
    await record(
      'agent.decided',
      s.quote.drafted,
      {
        decisionId: randomUUID(),
        agent: 'lead',
        action: 'gate.pass',
        tool: null,
        arguments: { category: 'plumbing_minor' },
        autonomy: 'auto',
        turnId: null,
      },
      { jobId },
    );
    const quoteId = randomUUID();
    const draft = await record(
      'quote.version_drafted',
      s.quote.drafted,
      { quoteId, versionNo: 1, totalPence: 9_000, depositPence: 2_000 },
      { actor: agentActor('quote'), jobId },
    );
    const approvedVersion = s.quote.edited ? randomUUID() : draft;
    if (s.quote.edited)
      await record(
        'quote.estimate_adjusted',
        s.quote.approved,
        {
          jobId,
          quoteVersionId: approvedVersion,
          lineKey: 'line-1',
          category: 'plumbing_minor',
          aiMinutes: 60,
          minutes: 90,
          stepMinutes: 15,
        },
        { actor: partyActor(business.parties.contractor), jobId },
      );
    await record(
      'quote.version_approved',
      s.quote.approved,
      {
        quoteId,
        versionNo: s.quote.edited ? 2 : 1,
        totalPence: s.quote.edited ? 11_000 : 9_000,
        depositPence: 2_000,
        envelope: 'inside',
      },
      { actor: partyActor(business.parties.contractor), subjectId: approvedVersion, jobId },
    );
    await outbound('system.quote', s.quote.sent, true);
  }
  for (const [rank, offer] of (s.offers ?? []).entries()) {
    const offerId = await record(
      'offer.made',
      offer.made,
      { jobId, contractorPartyId: business.parties.contractor, rank: rank + 1 },
      { jobId },
    );
    if (offer.response)
      await record(
        'offer.responded',
        offer.answered ?? offer.made,
        { response: offer.response },
        {
          subjectId: offerId,
          jobId,
        },
      );
  }
  if (s.paid)
    await record('checkout.paid', s.paid, { invoiceId: randomUUID(), paymentId: randomUUID() }, { jobId });
  return { partyId, jobId };
}

async function exception(
  business: SeededBusiness,
  kind: 'complaint' | 'outside_guardrails' | 'escalation',
  when: string,
  reason: string = kind,
) {
  await recorder(business)(
    'exception.raised',
    when,
    {
      jobId: business.jobId,
      kind,
      reason,
      urgency: 50,
      assignee: 'desk',
    },
    { jobId: business.jobId },
  );
}

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // Monday 09:00 London. Called in 10 working minutes; quoted as drafted 90 minutes in; paid.
  const firstStory = await story(seeded.first, '+447700900931', {
    inbound: '2026-10-05T08:00:00Z',
    agentMessages: ['2026-10-05T08:01:00Z', '2026-10-05T08:05:00Z'],
    benCall: '2026-10-05T08:10:00Z',
    quote: {
      drafted: '2026-10-05T08:40:00Z',
      approved: '2026-10-05T09:00:00Z',
      edited: false,
      sent: '2026-10-05T09:30:00Z',
    },
    offers: [{ made: '2026-10-05T08:45:00Z', response: 'accepted', answered: '2026-10-05T08:50:00Z' }],
    paid: '2026-10-07T12:00:00Z',
  });
  const record = recorder(seeded.first);
  for (const reopen of [false, true]) {
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.tenant,
      skills: ['general'],
    });
    for (const action of reopen ? ['gate.pass', 'gate.reopen'] : ['gate.pass'])
      await record(
        'agent.decided',
        '2026-10-08T12:00:00Z',
        {
          decisionId: randomUUID(),
          agent: 'lead',
          action,
          tool: null,
          arguments: { category: 'plumbing_minor' },
          autonomy: 'auto',
          turnId: null,
        },
        { jobId },
      );
  }

  for (const attempt of [
    { recorded: '2026-10-05T08:02:00Z', failed: false, sent: [] },
    { recorded: '2026-10-05T08:03:00Z', failed: true, sent: [] },
    {
      recorded: '2026-10-05T07:59:00Z',
      failed: true,
      sent: ['2026-10-05T08:06:00Z', '2026-10-05T08:07:00Z'],
    },
    { recorded: '2026-10-05T08:04:00Z', failed: false, sent: ['2026-10-05T10:00:00Z'] },
  ]) {
    const turnId = await record(
      'turn.recorded',
      attempt.recorded,
      {
        conversationId: randomUUID(),
        direction: 'outbound',
        channel: 'whatsapp',
        sender: 'agent.desk',
      },
      { partyId: firstStory.partyId },
    );
    if (attempt.failed)
      await record(
        'turn.send_failed',
        attempt.recorded,
        { channel: 'whatsapp', providerCodes: [] },
        { subjectId: turnId, partyId: firstStory.partyId },
      );
    for (const sent of attempt.sent)
      await record(
        'turn.sent',
        sent,
        { channel: 'whatsapp', providerCodes: [] },
        { subjectId: turnId, partyId: firstStory.partyId },
      );
  }
  // Tuesday 18:00 London, after hours. Called at 08:20 the next morning; the handyman edits the draft.
  await story(seeded.first, '+447700900932', {
    inbound: '2026-10-06T17:00:00Z',
    agentMessages: ['2026-10-06T17:01:00Z'],
    benCall: '2026-10-07T07:20:00Z',
    quote: {
      drafted: '2026-10-07T07:40:00Z',
      approved: '2026-10-07T08:30:00Z',
      edited: true,
      sent: '2026-10-07T09:00:00Z',
    },
    offers: [
      { made: '2026-10-07T07:45:00Z', response: 'timed_out', answered: '2026-10-07T08:15:00Z' },
      { made: '2026-10-07T08:16:00Z', response: 'accepted', answered: '2026-10-07T08:20:00Z' },
    ],
  });
  // Thursday 11:00 London. Nobody has called and no quote has gone; its offer is still open.
  await story(seeded.first, '+447700900933', {
    inbound: '2026-10-08T10:00:00Z',
    agentMessages: ['2026-10-08T10:02:00Z'],
    offers: [{ made: '2026-10-08T10:30:00Z' }],
  });
  await story(seeded.first, '+447700900935', {
    inbound: '2026-10-09T15:55:00Z',
    agentMessages: [],
  });
  await story(seeded.first, '+447700900936', {
    inbound: '2026-10-11T10:00:00Z',
    agentMessages: [],
  });
  // A lead the week before, so the trend has two weeks with something in them.
  await story(seeded.first, '+447700900934', {
    inbound: '2026-09-29T09:00:00Z',
    agentMessages: [],
    benCall: '2026-09-29T09:05:00Z',
  });
  for (const [index, role] of (['contractor', 'operator'] as const).entries()) {
    const partyId = await customer(seeded.first, `+447700900${950 + index}`, '2026-10-05T10:00:00Z');
    await recorder(seeded.first)('role.assigned', '2026-01-01T10:00:00Z', { partyId, role }, { partyId });
    await recorder(seeded.first)(
      'call.recorded',
      '2026-10-06T10:00:00Z',
      { direction: 'inbound', status: 'completed' },
      { partyId },
    );
  }
  await exception(seeded.first, 'outside_guardrails', '2026-10-07T08:30:00Z');
  await exception(seeded.first, 'complaint', '2026-10-09T10:00:00Z');
  await exception(seeded.first, 'escalation', '2026-10-09T11:00:00Z', 'complaint');
  await exception(seeded.first, 'escalation', '2026-10-09T12:00:00Z', 'urgent');
  for (const [index, primary] of (['safety', 'urgent', 'legal'] as const).entries())
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseEscalation(scope, {
        jobId: seeded.first.jobId,
        subjectId: randomUUID(),
        escalations: [primary, 'complaint'],
        by: systemActor('test'),
        at: new Date(`2026-10-09T${13 + index}:00:00Z`),
      }),
    );
  // The other business, the same week: none of it is the first business's.
  await story(seeded.second, '+447700900941', {
    inbound: '2026-10-06T08:00:00Z',
    agentMessages: ['2026-10-06T08:01:00Z', '2026-10-06T08:02:00Z', '2026-10-06T08:03:00Z'],
    benCall: '2026-10-06T10:00:00Z',
    quote: {
      drafted: '2026-10-06T10:10:00Z',
      approved: '2026-10-06T10:20:00Z',
      edited: true,
      sent: '2026-10-06T10:30:00Z',
    },
    offers: [{ made: '2026-10-06T10:12:00Z', response: 'declined' }],
  });
  await exception(seeded.second, 'outside_guardrails', '2026-10-06T11:00:00Z');
}, 180_000);
afterAll(() => t.close());

// ------------------------------------------------------------------ the independent recount

type Raw = {
  seq: number;
  type: string;
  actor: string;
  subject_id: string;
  job_id: string | null;
  party_id: string | null;
  payload: Record<string, unknown>;
  occurred_at: Date;
};

const minutesBetween = (a: Date, b: Date) => Math.floor(workingMillisBetween(a, b, OFFICE_HOURS) / 60_000);
const middle = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

/** The week's figures, recounted from every raw event of the business with no shared code. */
function recount(
  raw: Raw[],
  start: Date,
  end: Date,
  lineKeys: Map<string, string[]>,
): Record<OpsMetricKey, number | null> {
  const log = [...raw].sort((a, b) => +a.occurred_at - +b.occurred_at || a.seq - b.seq);
  const inWeek = (d: Date) => d >= start && d < end;
  const of = (type: string) => log.filter((e) => e.type === type);

  const customerAt = (party: string, at: Date) => {
    const assigned = new Map<string, Role>();
    for (const event of log.filter((e) => e.occurred_at <= at && e.payload.partyId === party)) {
      if (event.type === 'role.assigned') assigned.set(event.subject_id, event.payload.role as Role);
      if (event.type === 'role.revoked') assigned.delete(event.subject_id);
    }
    return ![...assigned.values()].some((role) =>
      ROLE_CAPABILITIES[role].some(
        (capability) => capability === 'desk.view_all' || capability === 'offers.respond',
      ),
    );
  };

  // Leads: an inbound turn or call after seven days with none from the same person.
  const inbound = log.filter(
    (e) =>
      (e.type === 'turn.recorded' || e.type === 'call.recorded') &&
      e.payload.direction === 'inbound' &&
      e.party_id &&
      customerAt(e.party_id, e.occurred_at),
  );
  const leads: Array<{ party: string; at: Date }> = [];
  for (const e of inbound) {
    const before = inbound.filter((o) => o.party_id === e.party_id && o.occurred_at < e.occurred_at).at(-1);
    if (!before || +e.occurred_at - +before.occurred_at >= 7 * 86_400_000)
      leads.push({ party: e.party_id!, at: e.occurred_at });
  }
  const leadOf = (party: string | null, when: Date) =>
    leads.filter((l) => l.party === party && l.at <= when).at(-1)?.at ?? null;

  // Quotes sent: the first turn.sent of each job's quote-link turn.
  const sentOf = new Map<string, { at: Date; party: string | null }>();
  for (const send of of('turn.sent')) {
    const rec = of('turn.recorded').find(
      (r) => r.subject_id === send.subject_id && r.payload.sender === 'system.quote',
    );
    const job = rec ? ((rec.payload.jobId as string) ?? rec.job_id) : null;
    if (job && !sentOf.has(job)) sentOf.set(job, { at: send.occurred_at, party: rec!.party_id });
  }
  const sentInWeek = [...sentOf].filter(([, s]) => inWeek(s.at));
  const toQuote: number[] = [];
  const messages: number[] = [];
  for (const [, s] of sentInWeek) {
    const lead = leadOf(s.party, s.at);
    if (!lead) continue;
    toQuote.push(minutesBetween(lead, s.at));
    const delivered = new Set<string>();
    const firstSends = new Set<string>();
    for (const send of of('turn.sent')) {
      if (firstSends.has(send.subject_id)) continue;
      firstSends.add(send.subject_id);
      const turn = of('turn.recorded').find((r) => r.subject_id === send.subject_id);
      if (
        turn?.payload.direction === 'outbound' &&
        turn.payload.sender === 'agent.desk' &&
        turn.party_id === s.party &&
        send.occurred_at >= lead &&
        send.occurred_at <= s.at
      )
        delivered.add(send.subject_id);
    }
    messages.push(delivered.size);
  }

  const calls: number[] = [];
  for (const lead of leads.filter((l) => inWeek(l.at))) {
    const next = leads.find((l) => l.party === lead.party && l.at > lead.at)?.at;
    const call = of('bridge.opened').find(
      (b) =>
        b.payload.direction === 'outbound' &&
        !b.job_id &&
        b.party_id === lead.party &&
        b.occurred_at >= lead.at &&
        (!next || b.occurred_at < next),
    );
    if (call) calls.push(minutesBetween(lead.at, call.occurred_at));
  }

  // Unedited: a person's first approval of an AI-drafted quote, on the drafted version, unchanged.
  const firsts = new Map<string, Raw>();
  for (const a of of('quote.version_approved')) {
    const quote = a.payload.quoteId as string;
    const aiDraft = of('quote.version_drafted').some(
      (d) => d.payload.quoteId === quote && !d.actor.startsWith('party:') && d.occurred_at <= a.occurred_at,
    );
    if (a.actor.startsWith('party:') && aiDraft && !firsts.has(quote)) firsts.set(quote, a);
  }
  const approvals = [...firsts.values()].filter((a) => inWeek(a.occurred_at));
  const unedited = approvals.filter(
    (a) =>
      of('quote.version_drafted').some(
        (d) => d.subject_id === a.subject_id && !d.actor.startsWith('party:'),
      ) &&
      a.payload.envelope === 'inside' &&
      !of('quote.estimate_adjusted').some((x) => x.payload.quoteVersionId === a.subject_id),
  );

  const firstOffers = new Map<string, Raw>();
  for (const o of of('offer.made'))
    if (!firstOffers.has(o.payload.jobId as string)) firstOffers.set(o.payload.jobId as string, o);
  const answered = [...firstOffers.values()]
    .filter((o) => inWeek(o.occurred_at))
    .map((o) => of('offer.responded').find((r) => r.subject_id === o.subject_id)?.payload.response)
    .filter((r) => r !== undefined);

  const booked = sentInWeek.filter(([job, s]) =>
    of('checkout.paid').some((p) => p.job_id === job && p.occurred_at >= s.at),
  );

  const sequential = [...raw].sort((a, b) => a.seq - b.seq);
  const passes = sequential.filter(
    (e) => e.type === 'agent.decided' && e.payload.action === 'gate.pass' && inWeek(e.occurred_at),
  );
  const precise = passes.filter((pass) => {
    const outcome = sequential.find(
      (e) =>
        e.seq > pass.seq &&
        (e.job_id ?? e.subject_id) === (pass.job_id ?? pass.subject_id) &&
        (e.type === 'quote.version_approved' ||
          (e.type === 'agent.decided' && ['gate.pass', 'gate.reopen'].includes(String(e.payload.action)))),
    );
    if (outcome?.type !== 'quote.version_approved') return false;
    const draft =
      sequential
        .filter(
          (e) => e.job_id === outcome.job_id && e.type === 'quote.version_drafted' && e.seq < outcome.seq,
        )
        .at(-1) ?? outcome;
    const draftKeys = [...(lineKeys.get(draft.subject_id) ?? [])].sort();
    const approvedKeys = [...(lineKeys.get(outcome.subject_id) ?? [])].sort();
    const sameLines =
      draftKeys.length === approvedKeys.length &&
      draftKeys.every((key, index) => key === approvedKeys[index]);
    const totalChange = Math.abs(Number(outcome.payload.totalPence) - Number(draft.payload.totalPence));
    return (
      sameLines &&
      totalChange / Math.max(Number(draft.payload.totalPence), 1) <= GATE_TAXONOMY.minorEditMaxTotalChange
    );
  }).length;

  return {
    time_to_quote_sent: middle(toQuote),
    callback_time: middle(calls),
    gate_precision: passes.length ? precise / passes.length : null,
    unedited_send_rate: approvals.length ? unedited.length / approvals.length : null,
    offer_acceptance: answered.length
      ? answered.filter((r) => r === 'accepted').length / answered.length
      : null,
    quote_to_booking: sentInWeek.length ? booked.length / sentInWeek.length : null,
    messages_per_case: messages.length ? messages.reduce((a, b) => a + b, 0) / messages.length : null,
    exceptions_per_week: of('exception.raised').filter(
      (x) =>
        inWeek(x.occurred_at) &&
        x.payload.kind !== 'complaint' &&
        !(
          x.payload.kind === 'escalation' &&
          (x.payload.reason === 'complaint' ||
            (x.payload.escalations as string[] | undefined)?.includes('complaint'))
        ),
    ).length,
  };
}

const london = (date: string) => {
  // Midnight in London on a date in British Summer Time or not: the view's own week boundaries.
  const utc = new Date(`${date}T00:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(utc);
  return new Date(utc.getTime() - Number(offset) * 3_600_000);
};

describe('the ops console metrics', () => {
  it.each(['turn.recorded', 'call.recorded'] as const)(
    'only counts eligible enquiries through %s at the time of arrival',
    (type) => {
      const inbound = (partyId: string, seq: number) => ({
        seq,
        type,
        actor: 'system:test',
        subjectId: randomUUID(),
        partyId,
        jobId: null,
        payload: { direction: 'inbound' },
        occurredAt: at('2026-10-05T10:00:00Z'),
      });
      const assignments = (
        ['owner', 'admin', 'operator', 'contractor', 'customer', 'landlord', 'tenant'] as const
      ).map((role, index) => ({
        seq: index + 1,
        type: 'role.assigned',
        actor: 'system:test',
        subjectId: randomUUID(),
        partyId: randomUUID(),
        jobId: null,
        payload: { role, partyId: '' },
        occurredAt: at('2026-01-01T10:00:00Z'),
      }));
      for (const event of assignments) event.payload.partyId = event.partyId;
      const revoked = assignments[3]!;
      const revokedParty = randomUUID();
      const unknown = randomUUID();
      const facts = factsOf([
        ...assignments,
        {
          ...revoked,
          subjectId: 'revoked-assignment',
          partyId: revokedParty,
          payload: { role: 'contractor', partyId: revokedParty },
        },
        {
          ...revoked,
          seq: 20,
          type: 'role.revoked',
          subjectId: 'revoked-assignment',
          partyId: revokedParty,
          payload: { role: 'contractor', partyId: revokedParty },
          occurredAt: at('2026-10-04T10:00:00Z'),
        },
        ...assignments.map((event, index) => inbound(event.partyId, 30 + index)),
        inbound(unknown, 40),
        inbound(revokedParty, 41),
      ]);
      expect([...facts.leads.keys()].sort()).toEqual(
        [...assignments.slice(4).map((event) => event.partyId), unknown, revokedParty].sort(),
      );
    },
  );

  it.each(['2026-10-09T15:55:00Z', '2026-10-11T10:00:00Z'])(
    'does not count an uncalled lead at %s as a callback',
    (start) => {
      const facts = factsOf([]);
      facts.leads.set(randomUUID(), [at(start)]);
      expect(
        metricsFor(facts, lastClosedWeek(NOW), {
          passes: 0,
          precise: 0,
          pending: 0,
          reopened: 0,
          sent: 0,
          precision: null,
        }).find((m) => m.key === 'callback_time'),
      ).toMatchObject({
        value: null,
        numerator: 0,
        denominator: 1,
        detail: '0% within 15 working minutes; median from 0 callbacks',
      });
    },
  );

  it('match the event log, week by week, and count nothing of the other business', async () => {
    const view = await withBusiness(t.db, seeded.first, (scope) => opsMetrics(scope, NOW));
    const raw = await t.admin<Raw>(
      `select seq, type, actor, subject_id, job_id, party_id, payload, occurred_at from events
         where business_id = $1 and occurred_at < $2`,
      [seeded.first.businessId, NOW],
    );
    const rows = raw.map((r) => ({ ...r, seq: Number(r.seq), occurred_at: new Date(r.occurred_at) }));
    const lines = await t.admin<{ quote_version_id: string; line_key: string }>(
      'select quote_version_id, line_key from quote_lines where business_id = $1',
      [seeded.first.businessId],
    );
    const lineKeys = new Map<string, string[]>();
    for (const line of lines)
      lineKeys.set(line.quote_version_id, [...(lineKeys.get(line.quote_version_id) ?? []), line.line_key]);
    expect(view.trend.at(-1)!.values.gate_precision).toBe(0.25);
    expect(view.trend.at(-2)!.values.gate_precision).toBeNull();
    expect(view.trend).toHaveLength(6);
    for (const week of view.trend) {
      // The week ends at midnight in London after its Sunday.
      const next = new Date(`${week.to}T12:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const end = london(next.toISOString().slice(0, 10));
      expect(week.values, `${week.from} to ${week.to}`).toEqual(
        recount(rows, london(week.from), end, lineKeys),
      );
    }
    expect(view.trend.at(-1)!.values).toEqual(Object.fromEntries(view.metrics.map((m) => [m.key, m.value])));
  });

  // Intent: HAO-1369 finding 5: the closed weeks of allocation sit side by side, each labelled with the strategy
  // standing at its end (none was ever saved here, so today's rules).
  it('labels every closed week of allocation with its strategy', async () => {
    const view = await withBusiness(t.db, seeded.first, (scope) => opsMetrics(scope, NOW));
    expect(view.allocationTrend?.map(({ from, to }) => ({ from, to }))).toEqual(
      view.trend.map(({ from, to }) => ({ from, to })),
    );
    for (const week of view.allocationTrend!) {
      expect(week.strategy).toBe('as_built');
      // Every week carries the same five measures with their jobs and its own recruiting gaps, not a bare count.
      expect(week.measures.map((m) => m.key)).toEqual(view.allocation!.measures.map((m) => m.key));
      expect(week.recruiting).toBeDefined();
    }
  });

  it('reads the closed week as the story says it went', async () => {
    const view = await withBusiness(t.db, seeded.first, (scope) => opsMetrics(scope, NOW));
    expect(view.week).toEqual({ from: '2026-10-05', to: '2026-10-11' });
    const byKey = Object.fromEntries(view.metrics.map((m) => [m.key, m]));
    // 90 working minutes on Monday; 120 from Tuesday's close to Wednesday 10:00.
    expect(byKey.time_to_quote_sent).toMatchObject({ value: 105, denominator: 2 });
    // 10 and 20 working minutes, and three leads never called; one in five on target.
    expect(byKey.callback_time).toMatchObject({ value: 15, numerator: 1, denominator: 5 });
    expect(byKey.callback_time!.detail).toBe('20% within 15 working minutes; median from 2 callbacks');
    expect(byKey.gate_precision).toMatchObject({
      available: true,
      value: 0.25,
      numerator: 1,
      denominator: 4,
    });
    expect(byKey.unedited_send_rate).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 });
    // The open offer is not counted until it is answered.
    expect(byKey.offer_acceptance).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 });
    expect(byKey.quote_to_booking).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 });
    expect(byKey.messages_per_case).toMatchObject({ value: 2, numerator: 4, denominator: 2 });
    // The complaint is not counted.
    expect(byKey.exceptions_per_week).toMatchObject({ value: 2 });
    expect(view.trend.at(-2)!.values.callback_time).toBe(5);
  });
});
